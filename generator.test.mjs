import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildFromPlan, loadPlanFile } from './src/builder.mjs';
import { BROAD_DEFAULT_DEMUXERS, COMPONENT_CATEGORIES, TOOLCHAIN } from './src/catalog.mjs';
import { PROFILES } from './profiles.mjs';
import { createPlan, validatePlan, writePlanArtifacts } from './src/planner.mjs';
import { parseFilterGraph, scanSourceText } from './src/scanner.mjs';
import { verifyConfiguredComponents } from './src/verify-configure.mjs';

const REPO_ROOT = path.dirname(fileURLToPath(import.meta.url));
const CLI_BIN = path.join(REPO_ROOT, 'bin', 'ffmpeg-audio-wasm.mjs');
const BUILD_SH = path.join(REPO_ROOT, 'build.sh');

function makeTempDir(prefix = 'ffmpeg-gen-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeTree(root, files) {
  for (const [relPath, content] of Object.entries(files)) {
    const full = path.join(root, relPath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
}

test('recursively scans arbitrary multi-file JS/TS app without Fire Lit hardcoding and avoids false positives', (t) => {
  const appDir = makeTempDir('app-scan-');
  t.after(() => fs.rmSync(appDir, { recursive: true, force: true }));

  writeTree(appDir, {
    'package.json': JSON.stringify({ name: '@acme/podcast-editor', version: '1.0.0' }),
    'src/lib/audio-runner.ts': `
      import { FFmpeg } from '@ffmpeg/ffmpeg';
      const ffmpeg = new FFmpeg();
      export async function invokeAudioEngine(args: string[]): Promise<void> {
        await ffmpeg.exec(args);
      }
    `,
    'src/features/podcast.ts': `
      import { invokeAudioEngine } from '../lib/audio-runner';

      const OUTPUT_CODECS: Record<string, string> = {
        lossless: 'flac',
        archive: 'pcm_s24le',
      };

      export async function processEpisode(gainDb: number, tempo: number, mode: string) {
        const chain: string[] = ['silenceremove=start_periods=1:start_threshold=-45dB'];
        if (tempo !== 1) {
          chain.push(\`atempo=\${tempo.toFixed(2)}\`);
        }
        chain.push(\`dynaudnorm=f=150:g=15\`, \`afade=t=in:d=0.5\`, \`volume=\${gainDb}dB\`);

        const codec = OUTPUT_CODECS[mode] ?? 'flac';
        const args = [
          '-y',
          '-i', 'episode.ogg',
          '-af', chain.join(','),
          '-ar', '48000',
          '-c:a', codec,
          'master.flac',
        ];
        await invokeAudioEngine(args);
      }

      export async function exportPreview(id: string) {
        // Same local variable name "args" in a separate function must not collide!
        const args = ['-y', '-i', 'episode.mp3', '-ss', '10', '-t', '30', '-c:a', 'aac', \`preview-\${id}.m4a\`];
        await invokeAudioEngine(args);
      }
    `,
    'src/utils/regex-unrelated.ts': `
      // Should never be confused with FFmpeg .exec()!
      const pattern = /-i\\s+foo\\.wav/;
      export function matchLine(line: string) {
        return pattern.exec(line);
      }
    `,
    'src/features/podcast.test.ts': `
      // Ignored by default unless --include-tests is passed
      import { invokeAudioEngine } from '../lib/audio-runner';
      invokeAudioEngine(['-i', 'ignored.wav', '-af', 'chorus=0.5:0.9:50:0.4:0.25:2', 'ignored.wav']);
    `,
    'node_modules/some-dep/index.js': `
      ffmpeg.exec(['-i', 'dep.wav', '-af', 'flanger', 'dep.wav']);
    `,
  });

  const plan = createPlan([appDir]);

  assert.equal(plan.summary.hasErrors, false, `unexpected errors: ${JSON.stringify(plan.diagnostics)}`);
  assert.equal(plan.package.name, 'podcast-editor-ffmpeg-audio-wasm');
  assert.equal(plan.inputs.callSiteCount, 2);
  assert.equal(plan.inputs.inputCodecPolicy, 'broad');
  assert.equal(plan.inputs.demuxerPolicy, 'derived');

  // Derived demuxers strictly from static inputs (ogg, mp3)
  assert.deepEqual(plan.components.demuxers, ['ogg', 'mp3']);

  // Derived muxers & encoders (including object-map union flac + pcm_s24le + aac)
  assert.deepEqual(plan.components.muxers, ['flac', 'ipod']);
  assert.deepEqual(plan.components.encoders, ['flac', 'pcm_s24le', 'aac']);

  // Custom filters derived from array builder, template literals, and -ss/-t (atrim)
  for (const filter of ['silenceremove', 'atempo', 'dynaudnorm', 'afade', 'volume', 'atrim', 'aresample']) {
    assert.ok(plan.components.filters.includes(filter), `missing filter ${filter}`);
  }
  // Test file and node_modules must be excluded by default
  assert.ok(!plan.components.filters.includes('chorus'));
  assert.ok(!plan.components.filters.includes('flanger'));

  // Broad default decoders + auto-derived parsers included
  assert.ok(plan.components.decoders.includes('pcm_*'));
  assert.ok(plan.components.decoders.includes('adpcm_*'));
  assert.ok(plan.components.decoders.includes('aac'));
  assert.ok(plan.components.decoders.includes('alac'));
  assert.ok(plan.components.decoders.includes('opus'));
  assert.ok(plan.components.parsers.includes('aac'));
  assert.ok(plan.components.parsers.includes('opus'));
  assert.ok(plan.components.parsers.includes('mpegaudio'));
});

test('supports broad default demuxers for dynamic/extensionless inputs and explicit narrowing via --input-codecs & --demuxers', (t) => {
  const appDir = makeTempDir('app-narrow-');
  t.after(() => fs.rmSync(appDir, { recursive: true, force: true }));

  writeTree(appDir, {
    'worker.js': `
      import createCore from '@subcontroller/ffmpeg-audio-wasm';
      self.onmessage = async ({ data: file }) => {
        const core = await createCore();
        core.FS.writeFile('input', new Uint8Array(await file.arrayBuffer()));
        core.exec('-i', 'input', '-map', '0:a:0', '-vn', '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', 'output.wav');
      };
    `,
  });

  // Default: broad default demuxers + broad default decoders
  const broadPlan = createPlan([appDir]);
  assert.equal(broadPlan.summary.hasErrors, false);
  assert.equal(broadPlan.inputs.demuxerPolicy, 'broad-default');
  assert.equal(broadPlan.inputs.inputCodecPolicy, 'broad');
  assert.deepEqual(broadPlan.components.demuxers, [...BROAD_DEFAULT_DEMUXERS]);
  assert.deepEqual(broadPlan.components.muxers, ['wav']);
  assert.deepEqual(broadPlan.components.encoders, ['pcm_s16le']);

  // Narrowed: explicit --input-codecs and --demuxers
  const narrowedPlan = createPlan([appDir], {
    inputCodecs: 'aac,opus',
    demuxers: 'mov,matroska',
  });
  assert.equal(narrowedPlan.summary.hasErrors, false);
  assert.equal(narrowedPlan.inputs.demuxerPolicy, 'explicit');
  assert.equal(narrowedPlan.inputs.inputCodecPolicy, 'narrowed');
  assert.deepEqual(narrowedPlan.components.demuxers, ['mov', 'matroska']);
  assert.deepEqual(narrowedPlan.components.decoders, ['aac', 'opus']);
  assert.deepEqual(narrowedPlan.components.parsers, ['aac', 'opus']);
  assert.deepEqual(narrowedPlan.components.muxers, ['wav']);
  assert.deepEqual(narrowedPlan.components.encoders, ['pcm_s16le']);
});

test('conservatively flags unknown dynamic expressions with actionable diagnostics and resolves via declarations or manifest', (t) => {
  const appDir = makeTempDir('app-dynamic-');
  t.after(() => fs.rmSync(appDir, { recursive: true, force: true }));

  writeTree(appDir, {
    'src/transcode.ts': `
      import { FFmpeg } from '@ffmpeg/ffmpeg';
      export async function transcode(
        ffmpeg: FFmpeg,
        inputName: string,
        userFilterGraph: string,
        targetCodec: string,
        outputTarget: string,
      ) {
        await ffmpeg.exec([
          '-y',
          '-i', inputName,
          '-af', userFilterGraph,
          '-c:a', targetCodec,
          outputTarget,
        ]);
      }
    `,
    'manifest.json': JSON.stringify({
      packageName: '@acme/dynamic-core',
      packageVersion: '0.2.0',
      inputCodecs: 'aac,mp3,pcm',
      declarations: {
        filters: ['loudnorm', 'equalizer'],
        encoders: ['pcm_s16le', 'flac'],
        muxers: ['wav', 'flac'],
      },
    }),
  });

  // Without declarations: conservative errors with file:line:col and hints
  const failedPlan = createPlan([path.join(appDir, 'src')]);
  assert.equal(failedPlan.summary.hasErrors, true);
  const errorCodes = failedPlan.diagnostics
    .filter((d) => d.severity === 'error')
    .map((d) => d.code)
    .sort();
  assert.deepEqual(errorCodes, [
    'unresolved-dynamic-encoder',
    'unresolved-dynamic-filter',
    'unresolved-dynamic-muxer',
  ]);
  for (const d of failedPlan.diagnostics.filter((x) => x.severity === 'error')) {
    assert.equal(d.file, 'transcode.ts');
    assert.ok(d.line > 0 && d.column > 0);
    assert.ok(d.hint && d.hint.length > 10);
  }

  // CLI exits non-zero in plan mode on unresolved dynamic expressions and writes no partial files
  const partialOutDir = path.join(appDir, 'should-not-write-partial');
  const cliFail = spawnSync(
    'node',
    [CLI_BIN, 'plan', path.join(appDir, 'src'), '--out', partialOutDir],
    { encoding: 'utf8' },
  );
  assert.equal(cliFail.status, 1);
  assert.match(cliFail.stderr, /unresolved-dynamic-filter/);
  assert.match(cliFail.stderr, /--filters/);
  assert.equal(fs.existsSync(path.join(partialOutDir, 'plan.json')), false);
  assert.equal(fs.existsSync(path.join(partialOutDir, 'configure-flags.txt')), false);

  // With explicit manifest declarations: resolves cleanly and derives declared components
  const manifestPlan = createPlan([path.join(appDir, 'src')], {
    manifest: path.join(appDir, 'manifest.json'),
  });
  assert.equal(manifestPlan.summary.hasErrors, false);
  assert.equal(manifestPlan.package.name, '@acme/dynamic-core');
  assert.equal(manifestPlan.package.version, '0.2.0');
  assert.ok(manifestPlan.components.filters.includes('loudnorm'));
  assert.ok(manifestPlan.components.filters.includes('equalizer'));
  assert.deepEqual(manifestPlan.components.encoders, ['pcm_s16le', 'flac']);
  assert.deepEqual(manifestPlan.components.muxers, ['wav', 'flac']);
  assert.deepEqual(manifestPlan.components.decoders, ['aac', 'mp3', 'pcm_*']);
  assert.deepEqual(manifestPlan.components.parsers, ['aac', 'mpegaudio']);

  // With --allow-dynamic: downgrades dynamic errors to warnings
  const allowPlan = createPlan([path.join(appDir, 'src')], { allowDynamic: true });
  assert.equal(allowPlan.summary.hasErrors, false);
  assert.ok(allowPlan.summary.warningCount >= 3);
});

test('detects unsupported external encoders and filters cleanly', () => {
  const src = `
    import { FFmpeg } from '@ffmpeg/ffmpeg';
    const ff = new FFmpeg();
    await ff.exec(['-i', 'in.wav', '-af', 'rubberband=tempo=1.2', '-c:a', 'libmp3lame', 'out.mp3']);
  `;
  const scanned = scanSourceText(src, 'external.ts');
  const codes = scanned.diagnostics.filter((d) => d.severity === 'error').map((d) => d.code);
  assert.ok(codes.includes('unsupported-external-filter'));
  assert.ok(codes.includes('unsupported-external-encoder'));
});

test('parseFilterGraph handles complex chains, pad labels, instance names, and quoted commas', () => {
  const parsed = parseFilterGraph(
    "[0:a]highpass=f=30,equalizer@low=f=120:g=2,volume='if(lt(t,1),t,1)'[mid];[mid]alimiter=limit=0.9[out]",
  );
  assert.equal(parsed.hasDynamicFilterName, false);
  assert.deepEqual(parsed.filters, ['highpass', 'equalizer', 'volume', 'alimiter']);

  const dynParsed = parseFilterGraph('highpass=f=30,<dynamic>,alimiter=limit=0.9');
  assert.equal(dynParsed.hasDynamicFilterName, true);
  assert.deepEqual(dynParsed.filters, ['highpass', 'alimiter']);
});

test('build.sh --plan and --flags-file resolve exact preset-independent configure flags', (t) => {
  const tmpDir = makeTempDir('build-sh-plan-');
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  writeTree(tmpDir, {
    'app/process.js': `
      import { FFmpeg } from '@ffmpeg/ffmpeg';
      const ffmpeg = new FFmpeg();
      await ffmpeg.exec(['-y', '-i', 'voice.ogg', '-af', 'lowpass=f=4000,silenceremove=start_periods=1', '-c:a', 'flac', 'clean.flac']);
    `,
  });

  const outDir = path.join(tmpDir, 'plan-out');
  const plan = createPlan([path.join(tmpDir, 'app')], {
    inputCodecs: 'opus,vorbis',
    packageName: 'voice-clean-core',
  });
  writePlanArtifacts(plan, { outDir });

  const planPath = path.join(outDir, 'plan.json');
  const flagsPath = path.join(outDir, 'configure-flags.txt');

  // Verify fingerprint determinism
  const plan2 = createPlan([path.join(tmpDir, 'app')], {
    inputCodecs: 'opus,vorbis',
    packageName: 'voice-clean-core',
  });
  assert.equal(plan.fingerprint, plan2.fingerprint);

  // Verify build.sh --plan --print-flags matches plan.configureFlags verbatim
  const fromPlan = execFileSync('bash', [BUILD_SH, '--plan', planPath, '--print-flags'], {
    encoding: 'utf8',
  })
    .trim()
    .split('\n');
  assert.deepEqual(fromPlan, plan.configureFlags);

  // Verify build.sh --flags-file --print-flags matches build.sh --plan --print-flags verbatim
  const fromFlagsFile = execFileSync(
    'bash',
    [BUILD_SH, '--flags-file', flagsPath, '--print-flags'],
    { encoding: 'utf8' },
  )
    .trim()
    .split('\n');
  assert.deepEqual(fromFlagsFile, fromPlan);

  // Confirm flags are NOT tied to any named profile (includes lowpass, silenceremove, flac muxer/encoder, omits loudnorm)
  assert.ok(fromPlan.includes('--enable-filter=lowpass'));
  assert.ok(fromPlan.includes('--enable-filter=silenceremove'));
  assert.ok(fromPlan.includes('--enable-muxer=flac'));
  assert.ok(fromPlan.includes('--enable-encoder=flac'));
  assert.ok(fromPlan.includes('--enable-decoder=opus'));
  assert.ok(fromPlan.includes('--enable-decoder=vorbis'));
  assert.ok(!fromPlan.includes('--enable-filter=loudnorm'));
  assert.ok(!fromPlan.includes('--enable-muxer=wav'));

  // Reject combining --plan with --profile or --input-codecs
  assert.throws(() =>
    execFileSync('bash', [BUILD_SH, '--plan', planPath, '--profile', 'mastering', '--print-flags'], {
      stdio: 'pipe',
    }),
  );
  assert.throws(() =>
    execFileSync('bash', [BUILD_SH, '--flags-file', flagsPath, '--input-codecs', 'aac', '--print-flags'], {
      stdio: 'pipe',
    }),
  );

  // Reject invalid flag injection in --flags-file
  const badFlags = path.join(tmpDir, 'bad-flags.txt');
  fs.writeFileSync(badFlags, '--enable-gpl\n', 'utf8');
  assert.throws(() =>
    execFileSync('bash', [BUILD_SH, '--flags-file', badFlags, '--print-flags'], { stdio: 'pipe' }),
  );
});

test('plan-only and plan-to-build CLI workflow emits standalone installable npm package', (t) => {
  const tmpDir = makeTempDir('cli-e2e-');
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const appDir = path.join(tmpDir, 'my-audio-app');
  const planFile = path.join(tmpDir, 'artifacts', 'plan.json');
  const pkgOutDir = path.join(tmpDir, 'dist-pkg');
  const fakeDockerBin = path.join(tmpDir, 'fake-docker.sh');
  const recordedDockerArgs = path.join(tmpDir, 'docker-args.txt');

  writeTree(appDir, {
    'src/index.ts': `
      import createCore from '@subcontroller/ffmpeg-audio-wasm';
      export async function normalize(bytes: Uint8Array) {
        const core = await createCore();
        core.FS.writeFile('in.wav', bytes);
        core.exec('-y', '-i', 'in.wav', '-af', 'loudnorm=I=-16:TP=-1.5', '-c:a', 'pcm_s16le', 'out.wav');
        return core.FS.readFile('out.wav');
      }
    `,
  });

  // 1. Plan-only via CLI bin (no Docker needed)
  const planRes = execFileSync(
    'node',
    [
      CLI_BIN,
      'plan',
      appDir,
      '--package-name',
      '@example/my-audio-core',
      '--package-version',
      '1.2.3',
      '--plan-out',
      planFile,
      '--json',
    ],
    { encoding: 'utf8' },
  );
  const parsedPlan = JSON.parse(planRes);
  assert.equal(parsedPlan.schemaVersion, 1);
  assert.equal(parsedPlan.package.name, '@example/my-audio-core');
  assert.ok(fs.existsSync(planFile));

  // Verify inspect-plan works on written plan.json
  const loadedPlan = loadPlanFile(planFile);
  assert.equal(loadedPlan.fingerprint, parsedPlan.fingerprint);
  assert.doesNotThrow(() => validatePlan(loadedPlan));

  // 2. Plan-to-build --dry-run (no Docker needed)
  const dryRunOut = execFileSync(
    'node',
    [
      CLI_BIN,
      'build',
      '--plan',
      planFile,
      '--out',
      pkgOutDir,
      '--runtime',
      'docker',
      '--dry-run',
      '--json',
    ],
    { encoding: 'utf8' },
  );
  const dryRun = JSON.parse(dryRunOut);
  assert.equal(dryRun.dryRun, true);
  assert.equal(dryRun.runtime, 'docker');
  assert.ok(dryRun.args.includes(TOOLCHAIN.emsdkImage));
  assert.ok(dryRun.args.includes('--flags-file'));
  assert.ok(dryRun.args.includes('/out/configure-flags.txt'));

  // 3. Plan-to-build using fake Docker binary to verify end-to-end Docker invocation & standalone npm package
  fs.writeFileSync(
    fakeDockerBin,
    `#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$@" > "${recordedDockerArgs}"
for mount in "$@"; do
  case "$mount" in *:/out) stage="\${mount%:/out}";; esac
done
mkdir -p "$stage/dist"
printf 'export default async function createFFmpegCore() { return {}; }\n' > "$stage/dist/ffmpeg-core.esm.js"
printf '\\0asm\\x01\\0\\0\\0' > "$stage/dist/ffmpeg-core.wasm"
`,
    { mode: 0o755 },
  );

  const buildResult = buildFromPlan(planFile, {
    outDir: pkgOutDir,
    runtime: 'docker',
    dockerBin: fakeDockerBin,
    jobs: 2,
    quiet: true,
  });

  assert.equal(buildResult.dryRun, false);
  assert.equal(buildResult.runtime, 'docker');
  assert.ok(buildResult.buildInfo.artifacts['ffmpeg-core.esm.js'].bytes > 0);
  assert.ok(buildResult.buildInfo.artifacts['ffmpeg-core.wasm'].bytes > 0);

  // Verify Docker args passed pinned image, linux/amd64, mounts, and preset-independent flags file
  const dockerArgsLines = fs.readFileSync(recordedDockerArgs, 'utf8').trim().split('\n');
  assert.ok(dockerArgsLines.includes('--platform'));
  assert.ok(dockerArgsLines.includes('linux/amd64'));
  assert.ok(dockerArgsLines.includes(TOOLCHAIN.emsdkImage));
  assert.ok(dockerArgsLines.includes('JOBS=2'));
  assert.ok(dockerArgsLines.includes('/generator/build.sh'));
  assert.ok(dockerArgsLines.includes('/out/configure-flags.txt'));

  // Verify standalone package files
  for (const rel of [
    'package.json',
    'plan.json',
    'configure-flags.txt',
    'README.md',
    'LICENSE',
    'licenses/NOTICE.txt',
    'licenses/COPYING.LGPLv2.1',
    'example/convert-worker.js',
    'dist/ffmpeg-core.esm.js',
    'dist/ffmpeg-core.wasm',
    'dist/build-info.json',
  ]) {
    assert.ok(fs.existsSync(path.join(pkgOutDir, rel)), `missing package file ${rel}`);
  }

  const generatedPkg = JSON.parse(fs.readFileSync(path.join(pkgOutDir, 'package.json'), 'utf8'));
  assert.equal(generatedPkg.name, '@example/my-audio-core');
  assert.equal(generatedPkg.version, '1.2.3');
  assert.equal(generatedPkg.type, 'module');
  assert.equal(generatedPkg.license, 'LGPL-2.1-or-later');
  assert.equal(generatedPkg.exports['.'], './dist/ffmpeg-core.esm.js');
  assert.equal(generatedPkg.exports['./ffmpeg-core.wasm'], './dist/ffmpeg-core.wasm');
  assert.equal(generatedPkg.exports['./plan.json'], './plan.json');
  assert.equal(generatedPkg.dependencies, undefined);

  // Verify npm recognizes the generated folder as a valid packable/installable package
  const packOut = execFileSync('npm', ['pack', '--dry-run', '--json'], {
    cwd: pkgOutDir,
    encoding: 'utf8',
  });
  const packInfo = JSON.parse(packOut);
  assert.equal(packInfo[0].name, '@example/my-audio-core');
  assert.equal(packInfo[0].version, '1.2.3');
  const packedPaths = new Set(packInfo[0].files.map((f) => f.path));
  for (const expected of [
    'package.json',
    'plan.json',
    'configure-flags.txt',
    'dist/ffmpeg-core.esm.js',
    'dist/ffmpeg-core.wasm',
    'licenses/NOTICE.txt',
  ]) {
    assert.ok(packedPaths.has(expected), `npm pack missing ${expected}`);
  }

  // Verify generate --plan-only stops cleanly without Docker
  const planOnlyDir = path.join(tmpDir, 'gen-plan-only');
  const genPlanOnlyOut = execFileSync(
    'node',
    [CLI_BIN, 'generate', appDir, '--out', planOnlyDir, '--plan-only', '--json'],
    { encoding: 'utf8' },
  );
  const genParsed = JSON.parse(genPlanOnlyOut);
  assert.equal(genParsed.ok, true);
  assert.equal(genParsed.planOnly, true);
  assert.ok(fs.existsSync(path.join(planOnlyDir, 'plan.json')));
  assert.ok(fs.existsSync(path.join(planOnlyDir, 'configure-flags.txt')));

  // Ensure every category exists in plan components
  for (const cat of COMPONENT_CATEGORIES) {
    assert.ok(Array.isArray(genParsed.plan.components[cat]));
  }
});

test('validation apps A (WAV volume -> WAV) and B (MP4 aecho -> WAV) derive arbitrary filters and support --in-container', (t) => {
  const tmpDir = makeTempDir('val-apps-ab-');
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  // Confirm aecho is intentionally NOT in any existing named profile
  for (const [name, profile] of Object.entries(PROFILES)) {
    assert.ok(!profile.components.filters.includes('aecho'), `expected ${name} to omit aecho`);
  }

  const appA = path.join(tmpDir, 'app-a-wav-volume');
  const appB = path.join(tmpDir, 'app-b-mp4-aecho');

  writeTree(appA, {
    'package.json': JSON.stringify({ name: 'app-a', version: '1.0.0' }),
    'src/nested/audio/gain.ts': `
      import { FFmpeg } from '@ffmpeg/ffmpeg';
      export async function applyVolume(ffmpeg: FFmpeg) {
        await ffmpeg.exec(['-y', '-i', 'input.wav', '-af', 'volume=0.5', 'output.wav']);
      }
    `,
  });

  writeTree(appB, {
    'package.json': JSON.stringify({ name: 'app-b', version: '1.0.0' }),
    'src/deep/effects/echo.ts': `
      import { FFmpeg } from '@ffmpeg/ffmpeg';
      export async function applyEcho(ffmpeg: FFmpeg) {
        await ffmpeg.exec(['-y', '-i', 'input.mp4', '-af', 'aecho=0.8:0.9:60:0.4', 'output.wav']);
      }
    `,
  });

  const planA = createPlan([appA]);
  assert.equal(planA.summary.hasErrors, false);
  assert.deepEqual(planA.components.demuxers, ['wav']);
  assert.deepEqual(planA.components.muxers, ['wav']);
  assert.deepEqual(planA.components.encoders, ['pcm_s16le']);
  assert.ok(planA.components.filters.includes('volume'));
  assert.ok(!planA.components.filters.includes('aecho'));

  const planB = createPlan([appB]);
  assert.equal(planB.summary.hasErrors, false);
  assert.deepEqual(planB.components.demuxers, ['mov']);
  assert.deepEqual(planB.components.muxers, ['wav']);
  assert.deepEqual(planB.components.encoders, ['pcm_s16le']);
  assert.ok(planB.components.filters.includes('aecho'));
  assert.ok(planB.components.decoders.includes('aac'));
  assert.ok(planB.components.parsers.includes('aac'));

  // Verify build.sh --plan emits exact --enable-filter=aecho independent of named presets
  const planBFile = path.join(tmpDir, 'plan-b.json');
  writePlanArtifacts(planB, { planOut: planBFile });
  const flagsB = execFileSync('bash', [BUILD_SH, '--plan', planBFile, '--print-flags'], {
    encoding: 'utf8',
  })
    .trim()
    .split('\n');
  assert.ok(flagsB.includes('--enable-filter=aecho'));
  assert.ok(flagsB.includes('--enable-demuxer=mov'));
  assert.ok(flagsB.includes('--enable-muxer=wav'));
  assert.ok(flagsB.includes('--enable-encoder=pcm_s16le'));

  // Verify --in-container mode builds local invocation cleanly
  const pkgBDir = path.join(tmpDir, 'pkg-b');
  const inContainerDryRun = JSON.parse(
    execFileSync(
      'node',
      [CLI_BIN, 'build', '--plan', planBFile, '--out', pkgBDir, '--in-container', '--dry-run', '--json'],
      { encoding: 'utf8' },
    ),
  );
  assert.equal(inContainerDryRun.runtime, 'local');
  assert.equal(inContainerDryRun.command, 'bash');
  assert.ok(inContainerDryRun.args.includes('--flags-file'));
  assert.ok(inContainerDryRun.args.includes(path.join(pkgBDir, 'configure-flags.txt')));
});

test('never executes project code, refuses to overwrite user dirs, and blocks silent partial plans on dynamic spreads/refs', (t) => {
  const tmpDir = makeTempDir('safety-checks-');
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const appDir = path.join(tmpDir, 'untrusted-app');
  const markerFile = path.join(tmpDir, 'PWNED');
  writeTree(appDir, {
    'package.json': JSON.stringify({ name: 'user-app', version: '1.0.0' }),
    'src/index.ts': `
      import fs from 'node:fs';
      fs.writeFileSync(${JSON.stringify(markerFile)}, 'executed');
      process.exit(99);
      export async function run(ffmpeg: any) {
        await ffmpeg.exec(['-y', '-i', 'in.wav', '-af', 'volume=0.8', 'out.wav']);
      }
    `,
  });

  // 1. Scanning never executes project code
  const plan = createPlan([appDir]);
  assert.equal(plan.summary.hasErrors, false);
  assert.equal(fs.existsSync(markerFile), false);

  // 2. Refuses to overwrite target app dir or existing non-empty user directory
  const planFile = path.join(tmpDir, 'safe-plan.json');
  writePlanArtifacts(plan, { planOut: planFile });

  const overwriteTargetRes = spawnSync(
    'node',
    [CLI_BIN, 'plan', appDir, '--out', appDir],
    { encoding: 'utf8' },
  );
  assert.notEqual(overwriteTargetRes.status, 0);
  assert.match(overwriteTargetRes.stderr, /Refusing to write|overlaps/i);

  const userDir = path.join(tmpDir, 'existing-user-dir');
  writeTree(userDir, {
    'package.json': JSON.stringify({ name: 'my-real-project', version: '2.0.0' }),
    'src/main.ts': 'export const untouched = true;\n',
  });

  const overwriteUserRes = spawnSync(
    'node',
    [CLI_BIN, 'build', '--plan', planFile, '--out', userDir, '--dry-run'],
    { encoding: 'utf8' },
  );
  assert.notEqual(overwriteUserRes.status, 0);
  assert.match(overwriteUserRes.stderr, /Refusing to overwrite/i);
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(userDir, 'package.json'), 'utf8')).name,
    'my-real-project',
  );

  // 3. Blocks silent partial plans on dynamic spreads, chained React refs, and filter scripts
  const dynApp = path.join(tmpDir, 'dynamic-spread-app');
  writeTree(dynApp, {
    'src/player.tsx': `
      export async function runWithSpread(ffmpegRef: any, extraFlags: string[], scriptPath: string) {
        await ffmpegRef.current.exec(['-y', '-i', 'in.wav', ...extraFlags, 'out.wav']);
        await ffmpegRef.current.exec(['-y', '-i', 'in.wav', '-filter_complex_script', scriptPath, 'out.wav']);
      }
    `,
  });

  const dynOut = path.join(tmpDir, 'dyn-out');
  const dynPlanRes = spawnSync('node', [CLI_BIN, 'plan', dynApp, '--out', dynOut], {
    encoding: 'utf8',
  });
  assert.equal(dynPlanRes.status, 1);
  assert.match(dynPlanRes.stderr, /unresolved-dynamic-arg/);
  assert.match(dynPlanRes.stderr, /unresolved-dynamic-filter/);
  assert.equal(fs.existsSync(dynOut), false);
});

test('verify-configure checks all requested named components against config_components.h and config.h', (t) => {
  const buildDir = makeTempDir('ffmpeg-cfg-verify-');
  t.after(() => fs.rmSync(buildDir, { recursive: true, force: true }));

  const verifyScript = path.join(REPO_ROOT, 'src', 'verify-configure.mjs');

  writeTree(buildDir, {
    'config.h': `
      #define CONFIG_AVFILTER 1
      #define CONFIG_FILE_PROTOCOL 1
      #define CONFIG_PIPE_PROTOCOL 1
    `,
    'config_components.h': `
      #define CONFIG_MOV_DEMUXER 1
      #define CONFIG_WAV_MUXER 1
      #define CONFIG_PCM_S16LE_ENCODER 1
      #define CONFIG_AAC_DECODER 1
      #define CONFIG_PCM_S16LE_DECODER 1
      #define CONFIG_AAC_PARSER 1
      #define CONFIG_AECHO_FILTER 1
      #define CONFIG_ARESAMPLE_FILTER 1
      #define CONFIG_DISABLED_DSP_FILTER 0
      #define CONFIG_FLAC_ENCODER 0
    `,
    'libavfilter/filter_list.c': `
      static const AVFilter * const filter_list[] = {
        &ff_af_aecho,
        &ff_af_aresample,
        &ff_asrc_abuffer,
        &ff_asink_abuffer,
        NULL
      };
    `,
  });

  const okFlags = [
    '--enable-protocol=file',
    '--enable-protocol=pipe',
    '--enable-demuxer=mov',
    '--enable-muxer=wav',
    '--enable-encoder=pcm_s16le',
    '--enable-decoder=pcm_*',
    '--enable-decoder=aac',
    '--enable-parser=aac',
    '--enable-filter=abuffer',
    '--enable-filter=abuffersink',
    '--enable-filter=aresample',
    '--enable-filter=aecho',
  ];

  // Positive check: API & CLI exit 0 when all requested components are enabled
  const okResult = verifyConfiguredComponents(buildDir, okFlags);
  assert.equal(okResult.ok, true);
  assert.equal(okResult.verifiedCount, okFlags.length);
  assert.equal(okResult.failures.length, 0);

  const cliOk = spawnSync('node', [verifyScript, buildDir, ...okFlags], { encoding: 'utf8' });
  assert.equal(cliOk.status, 0);
  assert.match(cliOk.stdout, /Verified all 12 requested FFmpeg component/);

  // Negative check: catches disabled (=0), unknown/missing, and unmatched wildcard components
  const badFlags = [
    ...okFlags,
    '--enable-filter=disabled_dsp',
    '--enable-encoder=flac',
    '--enable-filter=nonexistent_filter',
    '--enable-demuxer=nonexistent_demuxer',
    '--enable-decoder=adpcm_*',
  ];
  const badResult = verifyConfiguredComponents(buildDir, badFlags);
  assert.equal(badResult.ok, false);
  const failedKeys = badResult.failures.map((f) => `${f.type}:${f.name}`).sort();
  assert.deepEqual(failedKeys, [
    'decoder:adpcm_*',
    'demuxer:nonexistent_demuxer',
    'encoder:flac',
    'filter:disabled_dsp',
    'filter:nonexistent_filter',
  ]);

  const cliFail = spawnSync('node', [verifyScript, buildDir, ...badFlags], { encoding: 'utf8' });
  assert.equal(cliFail.status, 1);
  assert.match(cliFail.stderr, /CONFIG_DISABLED_DSP_FILTER is 0/);
  assert.match(cliFail.stderr, /CONFIG_FLAC_ENCODER is 0/);
  assert.match(cliFail.stderr, /CONFIG_NONEXISTENT_FILTER_FILTER not found/);
  assert.match(cliFail.stderr, /CONFIG_NONEXISTENT_DEMUXER_DEMUXER not found/);
  assert.match(cliFail.stderr, /decoder:adpcm_\*/);

  // Built-in buffer filter fails if filter_list.c lacks ff_asink_abuffer
  fs.writeFileSync(
    path.join(buildDir, 'libavfilter', 'filter_list.c'),
    'static const AVFilter * const filter_list[] = { &ff_asrc_abuffer, NULL };\n',
  );
  const missingSink = verifyConfiguredComponents(buildDir, ['--enable-filter=abuffersink']);
  assert.equal(missingSink.ok, false);
  assert.match(missingSink.failures[0].reason, /ff_asink_abuffer/);
});

test('both playable examples derive their own demuxer and effect from application code', () => {
  for (const [app, demuxer, effect, otherEffect] of [
    ['volume', 'wav', 'volume', 'aecho'],
    ['echo', 'mov', 'aecho', 'volume'],
  ]) {
    const dir = path.join(REPO_ROOT, 'verification', 'generator', app);
    const plan = createPlan([dir], {outDir: path.join(dir, 'generated')});
    assert.equal(plan.summary.hasErrors, false);
    assert.deepEqual(plan.components.demuxers, [demuxer]);
    assert.ok(plan.components.filters.includes(effect));
    assert.ok(!plan.components.filters.includes(otherEffect));
  }
});
