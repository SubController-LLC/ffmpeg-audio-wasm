#!/usr/bin/env node
import fs from 'node:fs';
import { fileURLToPath } from 'url';

export const COMPONENT_CATEGORIES = [
  'protocols',
  'demuxers',
  'muxers',
  'encoders',
  'decoders',
  'parsers',
  'filters',
];

export const CATEGORY_FLAG_PREFIX = {
  protocols: '--enable-protocol=',
  demuxers: '--enable-demuxer=',
  muxers: '--enable-muxer=',
  encoders: '--enable-encoder=',
  decoders: '--enable-decoder=',
  parsers: '--enable-parser=',
  filters: '--enable-filter=',
};

export const DEFAULT_PROFILE = 'shared';

// MEMFS file I/O (+ pipe safety for null/stdout paths and protocol whitelists).
const CORE_PROTOCOLS = ['file', 'pipe'];

// FFmpeg auto-inserted audio filtergraph plumbing shared across audio workflows.
const CORE_AUDIO_GRAPH_FILTERS = [
  'abuffer',
  'abuffersink',
  'aformat',
  'aresample',
  'anull',
  'afifo',
  'asetnsamples',
];

// Native LGPL uncompressed PCM and ADPCM decoder families.
const CORE_WILDCARD_DECODERS = ['pcm_*', 'adpcm_*'];

// Standard audio decoders permitted inside RIFF/WAVE and AIFF/AIFF-C containers.
const WAV_AIFF_STANDARD_DECODERS = [
  'vorbis',
  'flac',
  'aac',
  'aac_latm',
  'mp3',
  'mp3float',
  'mp2',
  'mp2float',
  'ac3',
  'eac3',
  'gsm',
  'gsm_ms',
];

// Legacy and specialized native LGPL audio decoders permitted inside RIFF/WAVE and AIFF-C.
const WAV_AIFF_LEGACY_DECODERS = [
  // RIFF/WAVE (ff_codec_wav_tags)
  'acelp_kelvin',
  'amrnb',
  'amrwb',
  'atrac3',
  'dca',
  'dfpwm',
  'dvaudio',
  'g723_1',
  'g729',
  'iac',
  'imc',
  'metasound',
  'msnsiren',
  'on2avc',
  'sipr',
  'sonic',
  'speex',
  'truespeech',
  'wmalossless',
  'wmapro',
  'wmav1',
  'wmav2',
  'wmavoice',
  'xan_dpcm',
  'xma1',
  'xma2',
  // AIFF / AIFF-C (ff_codec_aiff_tags)
  'mace3',
  'mace6',
  'qcelp',
  'qdm2',
  'qdmc',
  'sdx2_dpcm',
];

// Parsers for streams permitted inside RIFF/WAVE and AIFF/AIFF-C.
const WAV_AIFF_PARSERS = [
  'aac',
  'aac_latm',
  'ac3',
  'flac',
  'gsm',
  'mpegaudio',
  'dca',
  'g729',
  'vorbis',
];

// Additional decoders for Voice Clone uploads and browser MediaRecorder containers
// (MOV/MP4/M4A, Matroska/WebM, Ogg, CAF, W64, MP3, FLAC, raw AAC).
const VOICE_EXTRA_DECODERS = [
  'opus',
  'alac',
  'mp3adu',
  'mp3adufloat',
  'mp3on4',
  'mp3on4float',
  'mp1',
  'mp1float',
  // Additional QuickTime/MOV/MP4/CAF/Matroska legacy audio codecs.
  'evrc',
  'ilbc',
  'nellymoser',
  'truehd',
];

const VOICE_EXTRA_PARSERS = ['mlp', 'opus'];

// Native FFmpeg n5.1.4 LGPL PCM decoders (covered by the pcm_* wildcard).
const NATIVE_PCM_DECODERS = [
  'pcm_alaw',
  'pcm_bluray',
  'pcm_dvd',
  'pcm_f16le',
  'pcm_f24le',
  'pcm_f32be',
  'pcm_f32le',
  'pcm_f64be',
  'pcm_f64le',
  'pcm_lxf',
  'pcm_mulaw',
  'pcm_s16be',
  'pcm_s16be_planar',
  'pcm_s16le',
  'pcm_s16le_planar',
  'pcm_s24be',
  'pcm_s24daud',
  'pcm_s24le',
  'pcm_s24le_planar',
  'pcm_s32be',
  'pcm_s32le',
  'pcm_s32le_planar',
  'pcm_s64be',
  'pcm_s64le',
  'pcm_s8',
  'pcm_s8_planar',
  'pcm_u16be',
  'pcm_u16le',
  'pcm_u24be',
  'pcm_u24le',
  'pcm_u32be',
  'pcm_u32le',
  'pcm_u8',
  'pcm_vidc',
];

// Native FFmpeg n5.1.4 LGPL ADPCM decoders (covered by the adpcm_* wildcard).
const NATIVE_ADPCM_DECODERS = [
  'adpcm_4xm',
  'adpcm_adx',
  'adpcm_afc',
  'adpcm_agm',
  'adpcm_aica',
  'adpcm_argo',
  'adpcm_ct',
  'adpcm_dtk',
  'adpcm_ea',
  'adpcm_ea_maxis_xa',
  'adpcm_ea_r1',
  'adpcm_ea_r2',
  'adpcm_ea_r3',
  'adpcm_ea_xas',
  'adpcm_ima_acorn',
  'adpcm_ima_alp',
  'adpcm_ima_amv',
  'adpcm_ima_apc',
  'adpcm_ima_apm',
  'adpcm_ima_cunning',
  'adpcm_ima_dat4',
  'adpcm_ima_dk3',
  'adpcm_ima_dk4',
  'adpcm_ima_ea_eacs',
  'adpcm_ima_ea_sead',
  'adpcm_ima_escape',
  'adpcm_ima_iss',
  'adpcm_ima_moflex',
  'adpcm_ima_mtf',
  'adpcm_ima_oki',
  'adpcm_ima_qt',
  'adpcm_ima_rad',
  'adpcm_ima_smjpeg',
  'adpcm_ima_ssi',
  'adpcm_ima_wav',
  'adpcm_ima_ws',
  'adpcm_ms',
  'adpcm_mtaf',
  'adpcm_psx',
  'adpcm_sbpro_2',
  'adpcm_sbpro_3',
  'adpcm_sbpro_4',
  'adpcm_swf',
  'adpcm_thp',
  'adpcm_thp_le',
  'adpcm_vima',
  'adpcm_xa',
  'adpcm_yamaha',
  'adpcm_zork',
];

// Explicit wildcards accepted by --input-codecs.
export const SUPPORTED_INPUT_CODEC_WILDCARDS = ['pcm_*', 'adpcm_*'];

// Documented convenience families accepted by --input-codecs.
// Exact FFmpeg decoder names (such as aac, alac, mp3, opus) are never expanded here.
export const INPUT_CODEC_FAMILIES = {
  pcm: ['pcm_*'],
  adpcm: ['adpcm_*'],
  amr: ['amrnb', 'amrwb'],
  mace: ['mace3', 'mace6'],
  mpeg: [
    'mp1',
    'mp1float',
    'mp2',
    'mp2float',
    'mp3',
    'mp3float',
    'mp3adu',
    'mp3adufloat',
    'mp3on4',
    'mp3on4float',
  ],
  wma: ['wmalossless', 'wmapro', 'wmav1', 'wmav2', 'wmavoice'],
};

// Native parser dependencies required to safely frame/probe streams for each decoder.
export const DECODER_PARSER_DEPS = {
  aac: ['aac'],
  aac_latm: ['aac_latm'],
  ac3: ['ac3'],
  eac3: ['ac3'],
  dca: ['dca'],
  flac: ['flac'],
  g729: ['g729'],
  gsm: ['gsm'],
  gsm_ms: ['gsm'],
  truehd: ['mlp'],
  mp1: ['mpegaudio'],
  mp1float: ['mpegaudio'],
  mp2: ['mpegaudio'],
  mp2float: ['mpegaudio'],
  mp3: ['mpegaudio'],
  mp3float: ['mpegaudio'],
  mp3adu: ['mpegaudio'],
  mp3adufloat: ['mpegaudio'],
  mp3on4: ['mpegaudio'],
  mp3on4float: ['mpegaudio'],
  opus: ['opus'],
  vorbis: ['vorbis'],
};

function uniquePreserveOrder(items) {
  const seen = new Set();
  const result = [];
  for (const item of items) {
    if (!seen.has(item)) {
      seen.add(item);
      result.push(item);
    }
  }
  return result;
}

export const NAMED_NATIVE_AUDIO_DECODERS = uniquePreserveOrder([
  ...WAV_AIFF_STANDARD_DECODERS,
  ...VOICE_EXTRA_DECODERS,
  ...WAV_AIFF_LEGACY_DECODERS,
]);

export const KNOWN_NATIVE_AUDIO_DECODERS = new Set([
  ...NAMED_NATIVE_AUDIO_DECODERS,
  ...NATIVE_PCM_DECODERS,
  ...NATIVE_ADPCM_DECODERS,
]);

export function unionComponents(...componentMaps) {
  const merged = {};
  for (const category of COMPONENT_CATEGORIES) {
    const combined = [];
    for (const map of componentMaps) {
      const list = map && Array.isArray(map[category]) ? map[category] : [];
      for (const item of list) {
        combined.push(item);
      }
    }
    merged[category] = uniquePreserveOrder(combined);
  }
  return merged;
}

export const LEAF_PROFILES = {
  mastering: {
    name: 'mastering',
    description:
      'Fire Lit AI Mastering (WAV/AIFF inputs incl. legacy codecs, loudnorm/DSP chain, PCM WAV & null muxers)',
    sources: [
      'src/hooks/use-mastering.ts',
      'src/components/mastering-tool.tsx',
    ],
    components: {
      protocols: uniquePreserveOrder(CORE_PROTOCOLS),
      demuxers: ['wav', 'aiff'],
      muxers: ['wav', 'null'],
      encoders: ['pcm_s16le', 'pcm_s24le', 'pcm_s32le', 'pcm_f32le'],
      decoders: uniquePreserveOrder([
        ...CORE_WILDCARD_DECODERS,
        ...WAV_AIFF_STANDARD_DECODERS,
        ...WAV_AIFF_LEGACY_DECODERS,
      ]),
      parsers: uniquePreserveOrder(WAV_AIFF_PARSERS),
      filters: uniquePreserveOrder([
        ...CORE_AUDIO_GRAPH_FILTERS,
        'highpass',
        'equalizer',
        'acompressor',
        'loudnorm',
        'volume',
        'alimiter',
      ]),
    },
  },
  'voice-clone': {
    name: 'voice-clone',
    description:
      'Fire Lit AI Voice Clone (browser recordings & uploads incl. legacy codecs, trim/resample to mono PCM WAV)',
    sources: [
      'src/hooks/use-voice-reference.ts',
      'src/components/demos/QwenTTSDemo.tsx',
    ],
    components: {
      protocols: uniquePreserveOrder(CORE_PROTOCOLS),
      demuxers: [
        'wav',
        'w64',
        'aiff',
        'caf',
        'matroska',
        'mov',
        'mp3',
        'ogg',
        'flac',
        'aac',
      ],
      muxers: ['wav'],
      encoders: ['pcm_s16le'],
      decoders: uniquePreserveOrder([
        ...CORE_WILDCARD_DECODERS,
        ...WAV_AIFF_STANDARD_DECODERS,
        ...VOICE_EXTRA_DECODERS,
        ...WAV_AIFF_LEGACY_DECODERS,
      ]),
      parsers: uniquePreserveOrder([
        ...WAV_AIFF_PARSERS,
        ...VOICE_EXTRA_PARSERS,
      ]),
      filters: uniquePreserveOrder([
        ...CORE_AUDIO_GRAPH_FILTERS,
        'atrim',
      ]),
    },
  },
};

// Shared profile is programmatically derived from the union of mastering and voice-clone.
const SHARED_PROFILE = {
  name: 'shared',
  description:
    'Shared Fire Lit AI audio core (union of mastering and voice-clone; default build)',
  derivedFrom: ['mastering', 'voice-clone'],
  sources: uniquePreserveOrder([
    ...LEAF_PROFILES.mastering.sources,
    ...LEAF_PROFILES['voice-clone'].sources,
  ]),
  components: unionComponents(
    LEAF_PROFILES.mastering.components,
    LEAF_PROFILES['voice-clone'].components,
  ),
};

export const PROFILES = {
  shared: SHARED_PROFILE,
  mastering: LEAF_PROFILES.mastering,
  'voice-clone': LEAF_PROFILES['voice-clone'],
};

export const PROFILE_NAMES = Object.keys(PROFILES);

export function getProfile(name = DEFAULT_PROFILE) {
  const key = String(name || DEFAULT_PROFILE).trim();
  if (!Object.prototype.hasOwnProperty.call(PROFILES, key)) {
    throw new Error(
      `Unknown profile "${key}". Expected one of: ${PROFILE_NAMES.join(', ')}.`,
    );
  }
  return PROFILES[key];
}

export function resolveInputCodecs(rawSpec) {
  let rawTokens;
  if (Array.isArray(rawSpec)) {
    if (rawSpec.length === 0) {
      throw new Error('--input-codecs requires a non-empty comma-separated list of native audio decoders or families.');
    }
    rawTokens = [];
    for (const item of rawSpec) {
      const text = String(item);
      if (!text.trim()) {
        throw new Error('--input-codecs cannot contain empty values.');
      }
      for (const part of text.split(',')) {
        rawTokens.push(part);
      }
    }
  } else if (typeof rawSpec === 'string') {
    if (!rawSpec.trim()) {
      throw new Error('--input-codecs requires a non-empty comma-separated list of native audio decoders or families.');
    }
    rawTokens = rawSpec.split(',');
  } else {
    throw new Error('--input-codecs requires a non-empty comma-separated list of native audio decoders or families.');
  }

  const requested = [];
  const expandedDecoders = [];

  for (const rawToken of rawTokens) {
    const token = rawToken.trim().toLowerCase();
    if (!token) {
      throw new Error(
        `Invalid empty item in --input-codecs "${Array.isArray(rawSpec) ? rawSpec.join(',') : rawSpec}". Remove leading, trailing, or repeated commas.`,
      );
    }

    if (SUPPORTED_INPUT_CODEC_WILDCARDS.includes(token)) {
      requested.push(token);
      expandedDecoders.push(token);
    } else if (/[*?[\]]/.test(token)) {
      throw new Error(
        `Unsupported wildcard "${token}" in --input-codecs. Supported wildcards: ${SUPPORTED_INPUT_CODEC_WILDCARDS.join(', ')}. Supported families: ${Object.keys(INPUT_CODEC_FAMILIES).join(', ')}.`,
      );
    } else if (Object.prototype.hasOwnProperty.call(INPUT_CODEC_FAMILIES, token)) {
      requested.push(token);
      for (const dec of INPUT_CODEC_FAMILIES[token]) {
        expandedDecoders.push(dec);
      }
    } else if (KNOWN_NATIVE_AUDIO_DECODERS.has(token)) {
      requested.push(token);
      expandedDecoders.push(token);
    } else {
      throw new Error(
        `Unknown or unsupported native audio decoder "${token}" in --input-codecs. Run "node profiles.mjs codecs" to list supported decoders, wildcards, and families.`,
      );
    }
  }

  const decoders = uniquePreserveOrder(expandedDecoders);
  const parsers = [];
  for (const dec of decoders) {
    const deps = DECODER_PARSER_DEPS[dec];
    if (deps) {
      for (const parser of deps) {
        parsers.push(parser);
      }
    }
  }

  return {
    requested: uniquePreserveOrder(requested),
    decoders,
    parsers: uniquePreserveOrder(parsers),
  };
}

export function resolveProfile(name = DEFAULT_PROFILE, options = {}) {
  const base = getProfile(name);
  const hasInputCodecs =
    options &&
    Object.prototype.hasOwnProperty.call(options, 'inputCodecs') &&
    options.inputCodecs !== undefined &&
    options.inputCodecs !== null;

  if (!hasInputCodecs) {
    return base;
  }

  const resolvedCodecs = resolveInputCodecs(options.inputCodecs);
  return {
    ...base,
    inputCodecs: resolvedCodecs,
    components: {
      ...base.components,
      decoders: resolvedCodecs.decoders,
      parsers: resolvedCodecs.parsers,
    },
  };
}

export function getConfigureFlags(name = DEFAULT_PROFILE, options = {}) {
  const profile = resolveProfile(name, options);
  const flags = [];
  for (const category of COMPONENT_CATEGORIES) {
    const prefix = CATEGORY_FLAG_PREFIX[category];
    for (const item of profile.components[category]) {
      flags.push(`${prefix}${item}`);
    }
  }
  return flags;
}

export function matchesComponent(enabledList, target) {
  for (const entry of enabledList) {
    if (entry === target) return true;
    if (entry.indexOf('*') !== -1) {
      const escaped = entry
        .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '.*');
      if (new RegExp(`^${escaped}$`).test(target)) return true;
    }
  }
  return false;
}

function printUsage() {
  console.log(
    [
      'Usage: node profiles.mjs <command> [profile] [options]',
      '',
      'Commands:',
      '  list                 List available profiles and component counts',
      '  codecs               List supported --input-codecs decoders, wildcards, and families',
      '  flags [profile]      Print FFmpeg --enable-* configure flags (default: shared)',
      '  show [profile]       Show resolved components for a profile (or --all)',
      '',
      'Options:',
      '  --input-codecs <csv> Opt-in allowlist of native audio decoders/families (e.g. aac,alac)',
      '  --all                Show all profiles (with "show")',
      '  --json               Print structured JSON output',
      '',
      `Profiles: ${PROFILE_NAMES.join(', ')} (default: ${DEFAULT_PROFILE})`,
    ].join('\n'),
  );
}

function parseCommandOptions(rest) {
  let json = false;
  let all = false;
  let hasInputCodecs = false;
  let inputCodecs;
  const positional = [];

  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === '--json') {
      json = true;
    } else if (arg === '--all') {
      all = true;
    } else if (arg === '--input-codecs') {
      if (i + 1 >= rest.length) {
        throw new Error('--input-codecs requires a non-empty value.');
      }
      hasInputCodecs = true;
      inputCodecs = rest[++i];
    } else if (arg.startsWith('--input-codecs=')) {
      hasInputCodecs = true;
      inputCodecs = arg.slice('--input-codecs='.length);
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option "${arg}". Run with --help for usage.`);
    } else {
      positional.push(arg);
    }
  }

  return { json, all, hasInputCodecs, inputCodecs, positional };
}

function main(argv) {
  const args = argv.slice(2);
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    printUsage();
    return 0;
  }

  const command = args[0];
  const opts = parseCommandOptions(args.slice(1));
  const resolveOpts = opts.hasInputCodecs ? { inputCodecs: opts.inputCodecs } : {};

  if (command === 'list') {
    if (opts.json) {
      const summary = PROFILE_NAMES.map((name) => {
        const profile = resolveProfile(name, resolveOpts);
        const counts = {};
        for (const cat of COMPONENT_CATEGORIES) {
          counts[cat] = profile.components[cat].length;
        }
        return {
          name: profile.name,
          default: name === DEFAULT_PROFILE,
          derivedFrom: profile.derivedFrom || null,
          description: profile.description,
          inputCodecs: profile.inputCodecs || null,
          counts,
        };
      });
      console.log(JSON.stringify(summary, null, 2));
      return 0;
    }
    for (const name of PROFILE_NAMES) {
      const profile = resolveProfile(name, resolveOpts);
      const tag = name === DEFAULT_PROFILE ? ' (default)' : '';
      const counts = COMPONENT_CATEGORIES.map(
        (cat) => `${cat}=${profile.components[cat].length}`,
      ).join(' ');
      console.log(`${name}${tag}: ${profile.description}`);
      console.log(`  ${counts}`);
    }
    return 0;
  }

  if (command === 'codecs') {
    const payload = {
      wildcards: SUPPORTED_INPUT_CODEC_WILDCARDS,
      families: INPUT_CODEC_FAMILIES,
      namedDecoders: NAMED_NATIVE_AUDIO_DECODERS,
      pcmDecoders: NATIVE_PCM_DECODERS,
      adpcmDecoders: NATIVE_ADPCM_DECODERS,
      parserDependencies: DECODER_PARSER_DEPS,
    };
    if (opts.json) {
      console.log(JSON.stringify(payload, null, 2));
      return 0;
    }
    console.log(`Supported wildcards: ${SUPPORTED_INPUT_CODEC_WILDCARDS.join(', ')}`);
    console.log('Supported families:');
    for (const [family, members] of Object.entries(INPUT_CODEC_FAMILIES)) {
      console.log(`  ${family}: ${members.join(', ')}`);
    }
    console.log(`Named native audio decoders (${NAMED_NATIVE_AUDIO_DECODERS.length}): ${NAMED_NATIVE_AUDIO_DECODERS.join(', ')}`);
    console.log(`Individual PCM decoders (${NATIVE_PCM_DECODERS.length}): ${NATIVE_PCM_DECODERS.join(', ')}`);
    console.log(`Individual ADPCM decoders (${NATIVE_ADPCM_DECODERS.length}): ${NATIVE_ADPCM_DECODERS.join(', ')}`);
    return 0;
  }

  if (command === 'flags') {
    const profileName = opts.positional[0] || DEFAULT_PROFILE;
    const flags = getConfigureFlags(profileName, resolveOpts);
    if (opts.json) {
      console.log(
        JSON.stringify(
          {
            profile: profileName,
            inputCodecs: opts.hasInputCodecs ? resolveInputCodecs(opts.inputCodecs) : null,
            flags,
          },
          null,
          2,
        ),
      );
    } else {
      for (const flag of flags) {
        console.log(flag);
      }
    }
    return 0;
  }

  if (command === 'show') {
    if (opts.all) {
      const resolvedAll = {};
      for (const name of PROFILE_NAMES) {
        resolvedAll[name] = resolveProfile(name, resolveOpts);
      }
      if (opts.json) {
        console.log(JSON.stringify(resolvedAll, null, 2));
        return 0;
      }
      for (const name of PROFILE_NAMES) {
        const profile = resolvedAll[name];
        console.log(`[${profile.name}] ${profile.description}`);
        if (profile.inputCodecs) {
          console.log(`  inputCodecs: ${profile.inputCodecs.requested.join(', ')}`);
        }
        for (const cat of COMPONENT_CATEGORIES) {
          console.log(`  ${cat} (${profile.components[cat].length}): ${profile.components[cat].join(', ')}`);
        }
      }
      return 0;
    }
    const profileName = opts.positional[0] || DEFAULT_PROFILE;
    const profile = resolveProfile(profileName, resolveOpts);
    if (opts.json) {
      console.log(JSON.stringify(profile, null, 2));
    } else {
      console.log(`[${profile.name}] ${profile.description}`);
      if (profile.derivedFrom) {
        console.log(`  derivedFrom: ${profile.derivedFrom.join(' U ')}`);
      }
      if (profile.inputCodecs) {
        console.log(`  inputCodecs: ${profile.inputCodecs.requested.join(', ')}`);
      }
      for (const cat of COMPONENT_CATEGORIES) {
        console.log(`  ${cat} (${profile.components[cat].length}): ${profile.components[cat].join(', ')}`);
      }
    }
    return 0;
  }

  throw new Error(`Unknown command "${command}". Run with --help for usage.`);
}

const isDirectRun =
  process.argv[1] &&
  fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  try {
    process.exitCode = main(process.argv);
  } catch (error) {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  }
}
