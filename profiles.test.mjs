import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  analyzeCommandArgs,
  analyzeSourceText,
  checkSharedUnionInvariant,
  evaluateCoverage,
  normalizeFfprobeCodec,
  normalizeFfprobeFormat,
  parseFilterChain,
  runAnalysis,
} from './analyze-profiles.mjs';
import {
  COMPONENT_CATEGORIES,
  DEFAULT_PROFILE,
  INPUT_CODEC_FAMILIES,
  LEAF_PROFILES,
  PROFILES,
  PROFILE_NAMES,
  SUPPORTED_INPUT_CODEC_WILDCARDS,
  getConfigureFlags,
  getProfile,
  matchesComponent,
  resolveInputCodecs,
  resolveProfile,
  unionComponents,
} from './profiles.mjs';

const REPO_ROOT = path.dirname(fileURLToPath(import.meta.url));
const BUILD_SH = path.join(REPO_ROOT, 'build.sh');
const ANALYZE_MJS = path.join(REPO_ROOT, 'analyze-profiles.mjs');

test('shared profile is strictly derived from union(mastering, voice-clone)', () => {
  assert.equal(DEFAULT_PROFILE, 'shared');
  assert.deepEqual(PROFILE_NAMES, ['shared', 'mastering', 'voice-clone']);

  const union = unionComponents(
    LEAF_PROFILES.mastering.components,
    LEAF_PROFILES['voice-clone'].components,
  );
  for (const cat of COMPONENT_CATEGORIES) {
    assert.deepEqual(PROFILES.shared.components[cat], union[cat], `mismatch in ${cat}`);
  }
  assert.deepEqual(checkSharedUnionInvariant(), { ok: true, diffs: [] });
});

test('mastering profile preserves WAV/AIFF + legacy codecs and mastering DSP chain', () => {
  const { components } = getProfile('mastering');
  assert.deepEqual(components.demuxers, ['wav', 'aiff']);
  assert.deepEqual(components.muxers, ['wav', 'null']);
  assert.deepEqual(components.encoders, ['pcm_s16le', 'pcm_s24le', 'pcm_s32le', 'pcm_f32le']);

  for (const filter of ['highpass', 'equalizer', 'acompressor', 'loudnorm', 'volume', 'alimiter']) {
    assert.ok(components.filters.includes(filter), `missing mastering filter ${filter}`);
  }
  assert.ok(!components.filters.includes('atrim'));

  // Legacy WAV/AIFF codecs preserved.
  for (const codec of ['pcm_s24le', 'pcm_f64le', 'pcm_alaw', 'adpcm_ima_wav', 'adpcm_ms', 'adpcm_ima_qt', 'wmav2', 'mace3', 'mace6']) {
    assert.ok(matchesComponent(components.decoders, codec), `missing mastering codec ${codec}`);
  }
  // Non-WAV/AIFF voice-only codecs omitted.
  for (const codec of ['opus', 'alac', 'truehd', 'evrc', 'ilbc', 'nellymoser']) {
    assert.ok(!matchesComponent(components.decoders, codec), `unexpected mastering codec ${codec}`);
  }
});

test('voice-clone profile preserves broad inputs + legacy codecs and omits mastering DSP', () => {
  const { components } = getProfile('voice-clone');
  assert.deepEqual(components.demuxers, [
    'wav', 'w64', 'aiff', 'caf', 'matroska', 'mov', 'mp3', 'ogg', 'flac', 'aac',
  ]);
  assert.deepEqual(components.muxers, ['wav']);
  assert.deepEqual(components.encoders, ['pcm_s16le']);
  assert.ok(components.filters.includes('atrim'));

  for (const filter of ['highpass', 'equalizer', 'acompressor', 'loudnorm', 'volume', 'alimiter']) {
    assert.ok(!components.filters.includes(filter), `unexpected voice-clone filter ${filter}`);
  }
  for (const codec of ['opus', 'vorbis', 'flac', 'aac', 'alac', 'mp3', 'amrnb', 'wmav2', 'mace3', 'mace6', 'pcm_s24be', 'adpcm_ima_qt']) {
    assert.ok(matchesComponent(components.decoders, codec), `missing voice-clone codec ${codec}`);
  }
});

test('build.sh preserves default shared profile and supports --profile / FFMPEG_PROFILE / --print-flags', () => {
  const defaultFlags = execFileSync('bash', [BUILD_SH, '--print-flags'], { encoding: 'utf8' })
    .trim()
    .split('\n');
  const explicitSharedFlags = execFileSync(
    'bash',
    [BUILD_SH, '--print-flags', '--profile', 'shared'],
    { encoding: 'utf8' },
  )
    .trim()
    .split('\n');
  assert.deepEqual(defaultFlags, explicitSharedFlags);

  // Verify wildcard decoder flags are preserved verbatim without glob expansion.
  assert.ok(defaultFlags.includes('--enable-decoder=pcm_*'));
  assert.ok(defaultFlags.includes('--enable-decoder=adpcm_*'));

  // Verify --profile= and FFMPEG_PROFILE env var equivalence, and CLI precedence.
  const masteringCli = execFileSync('bash', [BUILD_SH, '--profile=mastering', '--print-flags'], {
    encoding: 'utf8',
  });
  const masteringEnv = execFileSync('bash', [BUILD_SH, '--print-flags'], {
    encoding: 'utf8',
    env: { ...process.env, FFMPEG_PROFILE: 'mastering' },
  });
  assert.equal(masteringCli, masteringEnv);
  assert.ok(masteringCli.includes('--enable-filter=loudnorm'));
  assert.ok(!masteringCli.includes('--enable-demuxer=mov'));

  const voiceOverride = execFileSync(
    'bash',
    [BUILD_SH, '--profile', 'voice-clone', '--print-flags'],
    {
      encoding: 'utf8',
      env: { ...process.env, FFMPEG_PROFILE: 'mastering' },
    },
  );
  assert.ok(voiceOverride.includes('--enable-demuxer=mov'));
  assert.ok(!voiceOverride.includes('--enable-filter=loudnorm'));
  assert.ok(!voiceOverride.includes('--enable-muxer=null'));

  // All flags from profiles.mjs appear in build.sh --print-flags.
  for (const name of PROFILE_NAMES) {
    const printed = new Set(
      execFileSync('bash', [BUILD_SH, '--print-flags', '--profile', name], { encoding: 'utf8' })
        .trim()
        .split('\n'),
    );
    for (const flag of getConfigureFlags(name)) {
      assert.ok(printed.has(flag), `${name} missing flag ${flag}`);
    }
  }

  // Invalid profile fails cleanly.
  assert.throws(
    () => execFileSync('bash', [BUILD_SH, '--print-flags', '--profile', 'nonexistent'], { stdio: 'pipe' }),
  );
});

test('analyze-profiles parses commands, nested TS invocations, and ffprobe mappings accurately', () => {
  assert.deepEqual(
    parseFilterChain('highpass=f=30,equalizer=f=320:t=o:w=1:g=-1.2,alimiter=limit=0.89125:asc=1'),
    ['highpass', 'equalizer', 'alimiter'],
  );

  const masterPass1 = analyzeCommandArgs([
    '-y', '-i', 'input.aiff', '-af',
    'highpass=f=30,loudnorm=I=-9:TP=-1:LRA=7:print_format=json',
    '-f', 'null', '-',
  ]);
  assert.deepEqual(masterPass1.demuxers, ['aiff']);
  assert.deepEqual(masterPass1.muxers, ['null']);
  assert.deepEqual(masterPass1.encoders, ['pcm_s16le']);
  assert.ok(masterPass1.protocols.includes('file'));
  assert.ok(masterPass1.protocols.includes('pipe'));
  assert.ok(masterPass1.filters.includes('highpass'));
  assert.ok(masterPass1.filters.includes('loudnorm'));

  const voiceTrim = analyzeCommandArgs([
    '-y', '-i', 'recording.webm', '-ss', '0.35', '-to', '1.8', '-ar', '24000', '-ac', '1', 'output.wav',
  ]);
  assert.deepEqual(voiceTrim.demuxers, ['matroska']);
  assert.deepEqual(voiceTrim.muxers, ['wav']);
  assert.deepEqual(voiceTrim.encoders, ['pcm_s16le']);
  assert.ok(voiceTrim.filters.includes('atrim'));
  assert.ok(voiceTrim.filters.includes('aresample'));

  assert.equal(normalizeFfprobeFormat('mov,mp4,m4a,3gp,3g2,mj2'), 'mov');
  assert.equal(normalizeFfprobeFormat('matroska,webm'), 'matroska');
  assert.equal(normalizeFfprobeCodec('amr_nb'), 'amrnb');
  assert.equal(normalizeFfprobeCodec('amr_wb'), 'amrwb');
  assert.equal(normalizeFfprobeCodec('acelp.kelvin'), 'acelp_kelvin');

  // Nested array expression in runFfmpeg still resolves trailing -f null -.
  const syntheticTs = `
    const outputFileName = "output.wav";
    await runFfmpeg([
      "-y", "-i", inputFileName, "-af",
      [...premasterFilters, \`loudnorm=I=-9:TP=-1:LRA=7:print_format=json\`].join(","),
      "-f", "null", "-",
    ], 0, 0.5);
    await runFfmpeg(["-y", "-i", inputFileName, "-af", "volume=-0.55dB", "-ar", "48000", outputFileName], 0.5, 0.5);
  `;
  const parsed = analyzeSourceText(syntheticTs, 'synthetic.ts');
  assert.deepEqual(parsed.requirements.muxers, ['null', 'wav']);
  assert.ok(parsed.requirements.filters.includes('loudnorm'));
  assert.ok(parsed.requirements.filters.includes('volume'));
  assert.ok(evaluateCoverage('mastering', parsed.requirements).ok);
});

test('analyze-profiles covers example/convert-worker.js and catches profile gaps with --check', () => {
  const workerSource = fs.readFileSync(path.join(REPO_ROOT, 'example/convert-worker.js'), 'utf8');
  const { requirements } = analyzeSourceText(workerSource, 'example/convert-worker.js');
  assert.ok(evaluateCoverage('voice-clone', requirements).ok);
  assert.ok(evaluateCoverage('shared', requirements).ok);

  // Positive check via runAnalysis.
  const okReport = runAnalysis({
    cmds: [
      'mastering=-y -i input.wav -af highpass=f=30,loudnorm=I=-9:print_format=json -f null -',
      'voice-clone=-y -i input.mp4 -ss 0.1 -to 1.5 -ar 24000 -ac 1 output.wav',
    ],
  });
  assert.equal(okReport.ok, true);

  // Negative check: voice-clone does not include loudnorm or null muxer.
  const badReport = runAnalysis({
    cmds: ['voice-clone=-y -i input.wav -af loudnorm=I=-9 -f null -'],
    profile: 'voice-clone',
  });
  assert.equal(badReport.ok, false);
  assert.deepEqual(badReport.coverage[0].missing.muxers, ['null']);
  assert.deepEqual(badReport.coverage[0].missing.filters, ['loudnorm']);

  // CLI --check exits non-zero on missing components.
  assert.throws(
    () =>
      execFileSync(
        'node',
        [
          ANALYZE_MJS,
          '--cmd',
          'mastering=-y -i input.webm -ar 48000 output.wav',
          '--profile',
          'mastering',
          '--check',
        ],
        { stdio: 'pipe' },
      ),
  );
});

test('--input-codecs allowlist resolves decoders and parser dependencies independently of output/profile', () => {
  // Default profiles stay broad (AAC and ALAC remain included by default where applicable).
  assert.ok(PROFILES.shared.components.decoders.includes('aac'));
  assert.ok(PROFILES.shared.components.decoders.includes('alac'));
  assert.ok(PROFILES['voice-clone'].components.decoders.includes('aac'));
  assert.ok(PROFILES['voice-clone'].components.decoders.includes('alac'));
  assert.ok(PROFILES.mastering.components.decoders.includes('aac'));

  // Fourth build target: --profile voice-clone --input-codecs aac
  const voiceAac = resolveProfile('voice-clone', { inputCodecs: 'aac' });
  assert.deepEqual(voiceAac.components.decoders, ['aac']);
  assert.deepEqual(voiceAac.components.parsers, ['aac']);
  assert.deepEqual(voiceAac.components.protocols, PROFILES['voice-clone'].components.protocols);
  assert.deepEqual(voiceAac.components.demuxers, PROFILES['voice-clone'].components.demuxers);
  assert.deepEqual(voiceAac.components.muxers, ['wav']);
  assert.deepEqual(voiceAac.components.encoders, ['pcm_s16le']);
  assert.deepEqual(voiceAac.components.filters, PROFILES['voice-clone'].components.filters);

  // Multiple explicit codecs + whitespace/case normalization + deduplication.
  const aacAlac = resolveInputCodecs(' AAC , alac , aac ');
  assert.deepEqual(aacAlac.requested, ['aac', 'alac']);
  assert.deepEqual(aacAlac.decoders, ['aac', 'alac']);
  assert.deepEqual(aacAlac.parsers, ['aac']);

  // Independent of profile: mastering + alac keeps mastering outputs/filters and allows alac decoder.
  const masteringAlac = resolveProfile('mastering', { inputCodecs: 'aac,alac' });
  assert.deepEqual(masteringAlac.components.decoders, ['aac', 'alac']);
  assert.deepEqual(masteringAlac.components.parsers, ['aac']);
  assert.deepEqual(masteringAlac.components.muxers, ['wav', 'null']);
  assert.deepEqual(masteringAlac.components.encoders, ['pcm_s16le', 'pcm_s24le', 'pcm_s32le', 'pcm_f32le']);
  assert.deepEqual(masteringAlac.components.filters, PROFILES.mastering.components.filters);

  // Supported wildcards, individual PCM/ADPCM decoders, and documented families.
  assert.deepEqual(SUPPORTED_INPUT_CODEC_WILDCARDS, ['pcm_*', 'adpcm_*']);
  assert.deepEqual(resolveInputCodecs('pcm,adpcm').decoders, ['pcm_*', 'adpcm_*']);
  assert.deepEqual(resolveInputCodecs('pcm_*,adpcm_*').decoders, ['pcm_*', 'adpcm_*']);
  assert.deepEqual(resolveInputCodecs('pcm_s16le,pcm_s24le,adpcm_ima_wav').decoders, [
    'pcm_s16le',
    'pcm_s24le',
    'adpcm_ima_wav',
  ]);
  assert.deepEqual(resolveInputCodecs('pcm_s16le').parsers, []);

  assert.deepEqual(resolveInputCodecs('amr').decoders, INPUT_CODEC_FAMILIES.amr);
  assert.deepEqual(resolveInputCodecs('mace').decoders, INPUT_CODEC_FAMILIES.mace);
  assert.deepEqual(resolveInputCodecs('wma').decoders, INPUT_CODEC_FAMILIES.wma);

  const mpeg = resolveInputCodecs('mpeg');
  assert.deepEqual(mpeg.decoders, INPUT_CODEC_FAMILIES.mpeg);
  assert.deepEqual(mpeg.parsers, ['mpegaudio']);

  // Parser dependency mapping across tricky decoder/parser name mismatches.
  const parserCheck = resolveInputCodecs('aac_latm,eac3,gsm_ms,truehd,opus,vorbis,flac,dca,g729');
  assert.deepEqual(parserCheck.parsers, [
    'aac_latm',
    'ac3',
    'gsm',
    'mlp',
    'opus',
    'vorbis',
    'flac',
    'dca',
    'g729',
  ]);
});

test('--input-codecs rejects empty values, unknown names, and unsupported wildcards', () => {
  const invalidSpecs = [
    '',
    '   ',
    ',',
    ',aac',
    'aac,',
    'aac,,alac',
    'aac, ,alac',
    'notacodec',
    'h264',
    'libfdk_aac',
    'pcm_alaw_at',
    '*',
    'aac*',
    'mp*',
    'pcm_s*',
    'foo_*',
    'pcm_?',
  ];

  for (const spec of invalidSpecs) {
    assert.throws(() => resolveInputCodecs(spec), `expected failure for "${spec}"`);
    assert.throws(
      () => resolveProfile('voice-clone', { inputCodecs: spec }),
      `expected resolveProfile failure for "${spec}"`,
    );
  }
  assert.throws(() => resolveInputCodecs([]));
  assert.throws(() => resolveInputCodecs(['']));
});

test('build.sh supports --input-codecs / FFMPEG_INPUT_CODECS / --list-input-codecs and validates errors', () => {
  const voiceAacFlags = execFileSync(
    'bash',
    [BUILD_SH, '--profile', 'voice-clone', '--input-codecs', 'aac', '--print-flags'],
    { encoding: 'utf8' },
  )
    .trim()
    .split('\n');

  const decoderFlags = voiceAacFlags.filter((f) => f.startsWith('--enable-decoder='));
  const parserFlags = voiceAacFlags.filter((f) => f.startsWith('--enable-parser='));
  const encoderFlags = voiceAacFlags.filter((f) => f.startsWith('--enable-encoder='));
  const muxerFlags = voiceAacFlags.filter((f) => f.startsWith('--enable-muxer='));

  assert.deepEqual(decoderFlags, ['--enable-decoder=aac']);
  assert.deepEqual(parserFlags, ['--enable-parser=aac']);
  assert.deepEqual(encoderFlags, ['--enable-encoder=pcm_s16le']);
  assert.deepEqual(muxerFlags, ['--enable-muxer=wav']);
  assert.ok(voiceAacFlags.includes('--enable-demuxer=mov'));
  assert.ok(voiceAacFlags.includes('--enable-filter=atrim'));
  assert.ok(!voiceAacFlags.includes('--enable-filter=loudnorm'));

  // --input-codecs= form and FFMPEG_INPUT_CODECS env var match; CLI overrides env.
  const equalsForm = execFileSync(
    'bash',
    [BUILD_SH, '--profile=voice-clone', '--input-codecs=aac,alac', '--print-flags'],
    { encoding: 'utf8' },
  );
  const envForm = execFileSync('bash', [BUILD_SH, '--print-flags'], {
    encoding: 'utf8',
    env: { ...process.env, FFMPEG_PROFILE: 'voice-clone', FFMPEG_INPUT_CODECS: 'aac,alac' },
  });
  assert.equal(equalsForm, envForm);

  const cliOverride = execFileSync(
    'bash',
    [BUILD_SH, '--profile', 'voice-clone', '--input-codecs', 'aac', '--print-flags'],
    {
      encoding: 'utf8',
      env: { ...process.env, FFMPEG_INPUT_CODECS: 'mp3,opus' },
    },
  );
  assert.ok(cliOverride.includes('--enable-decoder=aac'));
  assert.ok(!cliOverride.includes('--enable-decoder=mp3'));

  // --list-input-codecs prints wildcards and documented families.
  const codecsOut = execFileSync('bash', [BUILD_SH, '--list-input-codecs'], { encoding: 'utf8' });
  assert.ok(codecsOut.includes('pcm_*'));
  assert.ok(codecsOut.includes('adpcm_*'));
  assert.ok(codecsOut.includes('mpeg:'));

  // Reject missing value, empty values, unknown codecs, and bad wildcards in build.sh.
  const badInvocations = [
    [BUILD_SH, '--print-flags', '--input-codecs'],
    [BUILD_SH, '--print-flags', '--input-codecs', ''],
    [BUILD_SH, '--print-flags', '--input-codecs='],
    [BUILD_SH, '--print-flags', '--input-codecs', 'aac,,alac'],
    [BUILD_SH, '--print-flags', '--input-codecs', 'h264'],
    [BUILD_SH, '--print-flags', '--input-codecs', '*'],
    [BUILD_SH, '--print-flags', '--input-codecs', 'aac*'],
  ];
  for (const args of badInvocations) {
    assert.throws(() => execFileSync('bash', args, { stdio: 'pipe' }), `expected failure for ${args.join(' ')}`);
  }

  // Explicitly empty FFMPEG_INPUT_CODECS env var is also rejected.
  assert.throws(() =>
    execFileSync('bash', [BUILD_SH, '--print-flags'], {
      stdio: 'pipe',
      env: { ...process.env, FFMPEG_INPUT_CODECS: '' },
    }),
  );

  // Explicit --input-codecs in analyze-profiles checks coverage against the narrowed allowlist.
  const narrowedOk = evaluateCoverage(
    'voice-clone',
    {
      protocols: ['file'],
      demuxers: ['mov'],
      muxers: ['wav'],
      encoders: ['pcm_s16le'],
      decoders: ['aac'],
      parsers: ['aac'],
      filters: ['aresample', 'atrim'],
    },
    { inputCodecs: 'aac' },
  );
  assert.equal(narrowedOk.ok, true);

  const narrowedMiss = evaluateCoverage(
    'voice-clone',
    {
      protocols: ['file'],
      demuxers: ['mov'],
      muxers: ['wav'],
      encoders: ['pcm_s16le'],
      decoders: ['alac'],
      parsers: [],
      filters: ['aresample'],
    },
    { inputCodecs: 'aac' },
  );
  assert.equal(narrowedMiss.ok, false);
  assert.deepEqual(narrowedMiss.missing.decoders, ['alac']);
});
