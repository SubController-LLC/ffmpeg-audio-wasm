import {
  CATEGORY_FLAG_PREFIX,
  COMPONENT_CATEGORIES,
  DECODER_PARSER_DEPS,
  INPUT_CODEC_FAMILIES,
  KNOWN_NATIVE_AUDIO_DECODERS,
  NAMED_NATIVE_AUDIO_DECODERS,
  SUPPORTED_INPUT_CODEC_WILDCARDS,
  matchesComponent,
  resolveInputCodecs,
} from '../profiles.mjs';

export {
  CATEGORY_FLAG_PREFIX,
  COMPONENT_CATEGORIES,
  DECODER_PARSER_DEPS,
  INPUT_CODEC_FAMILIES,
  KNOWN_NATIVE_AUDIO_DECODERS,
  NAMED_NATIVE_AUDIO_DECODERS,
  SUPPORTED_INPUT_CODEC_WILDCARDS,
  matchesComponent,
  resolveInputCodecs,
};

export const TOOLCHAIN = Object.freeze({
  emsdkImage:
    'emscripten/emsdk:3.1.40@sha256:c1e807a6e03ac5bd5b37bae2ace3c46c08579e2ddeb951037a3b8dac7067f2cc',
  ffmpegCommit: '4729204c17f756e186d622060088371d10b34f7e',
  ffmpegWasmCommit: '71aa99d37c02a7b4c435275ca9ef50e612f6efa1',
  platform: 'linux/amd64',
  extraCflags: '-O3 -msimd128',
});

export const CORE_PROTOCOLS = Object.freeze(['file', 'pipe']);

export const CORE_AUDIO_GRAPH_FILTERS = Object.freeze([
  'abuffer',
  'abuffersink',
  'aformat',
  'aresample',
  'anull',
  'afifo',
  'asetnsamples',
]);

// Broad default audio containers covering browser uploads, recordings, and studio formats.
export const BROAD_DEFAULT_DEMUXERS = Object.freeze([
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
]);

export function uniquePreserveOrder(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    if (item && !seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

export const BROAD_DEFAULT_DECODERS = Object.freeze(
  uniquePreserveOrder(['pcm_*', 'adpcm_*', ...NAMED_NATIVE_AUDIO_DECODERS]),
);

export function deriveParsersForDecoders(decoders) {
  const parsers = [];
  for (const dec of decoders) {
    const deps = DECODER_PARSER_DEPS[dec];
    if (deps) {
      for (const parser of deps) {
        parsers.push(parser);
      }
    }
  }
  return uniquePreserveOrder(parsers);
}

export const BROAD_DEFAULT_PARSERS = Object.freeze(
  deriveParsersForDecoders(BROAD_DEFAULT_DECODERS),
);

export const EXTENSION_TO_DEMUXER = Object.freeze({
  wav: 'wav',
  wave: 'wav',
  w64: 'w64',
  aif: 'aiff',
  aiff: 'aiff',
  aifc: 'aiff',
  caf: 'caf',
  webm: 'matroska',
  mkv: 'matroska',
  mka: 'matroska',
  mp4: 'mov',
  m4a: 'mov',
  m4b: 'mov',
  m4v: 'mov',
  mov: 'mov',
  '3gp': 'mov',
  '3g2': 'mov',
  mp3: 'mp3',
  mp2: 'mp3',
  ogg: 'ogg',
  oga: 'ogg',
  ogv: 'ogg',
  opus: 'ogg',
  spx: 'ogg',
  flac: 'flac',
  aac: 'aac',
  adts: 'aac',
  amr: 'amr',
  ac3: 'ac3',
  eac3: 'eac3',
  dts: 'dts',
  au: 'au',
  snd: 'au',
  wma: 'asf',
  asf: 'asf',
  avi: 'avi',
  flv: 'flv',
  ts: 'mpegts',
  m2ts: 'mpegts',
  wv: 'wv',
  ape: 'ape',
  tta: 'tta',
  gsm: 'gsm',
  s16le: 's16le',
  s24le: 's24le',
  s32le: 's32le',
  f32le: 'f32le',
});

export const MIME_TO_DEMUXER = Object.freeze({
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/vnd.wave': 'wav',
  'audio/aiff': 'aiff',
  'audio/x-aiff': 'aiff',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mp4': 'mov',
  'audio/m4a': 'mov',
  'audio/x-m4a': 'mov',
  'video/mp4': 'mov',
  'video/quicktime': 'mov',
  'audio/3gpp': 'mov',
  'video/3gpp': 'mov',
  'audio/aac': 'aac',
  'audio/aacp': 'aac',
  'audio/ogg': 'ogg',
  'audio/opus': 'ogg',
  'video/ogg': 'ogg',
  'audio/webm': 'matroska',
  'video/webm': 'matroska',
  'audio/x-matroska': 'matroska',
  'video/x-matroska': 'matroska',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'audio/caf': 'caf',
  'audio/x-caf': 'caf',
  'audio/amr': 'amr',
  'audio/ac3': 'ac3',
  'audio/basic': 'au',
  'audio/x-ms-wma': 'asf',
});

export const EXTENSION_TO_MUXER = Object.freeze({
  wav: 'wav',
  w64: 'w64',
  aif: 'aiff',
  aiff: 'aiff',
  aifc: 'aiff',
  caf: 'caf',
  flac: 'flac',
  ogg: 'ogg',
  oga: 'ogg',
  opus: 'opus',
  mp3: 'mp3',
  mp2: 'mp2',
  m4a: 'ipod',
  mp4: 'mp4',
  mov: 'mov',
  aac: 'adts',
  adts: 'adts',
  webm: 'webm',
  mkv: 'matroska',
  mka: 'matroska',
  au: 'au',
  ac3: 'ac3',
  eac3: 'eac3',
  amr: 'amr',
  alaw: 'alaw',
  mulaw: 'mulaw',
  s16le: 's16le',
  s24le: 's24le',
  s32le: 's32le',
  f32le: 'f32le',
});

export const MUXER_DEFAULT_AUDIO_ENCODER = Object.freeze({
  wav: 'pcm_s16le',
  null: 'pcm_s16le',
  w64: 'pcm_s16le',
  aiff: 'pcm_s16be',
  caf: 'pcm_s16be',
  au: 'pcm_s16be',
  flac: 'flac',
  adts: 'aac',
  ipod: 'aac',
  mp4: 'aac',
  mov: 'aac',
  opus: 'opus',
  ogg: 'flac',
  oga: 'flac',
  webm: 'opus',
  matroska: 'opus',
  mp2: 'mp2',
  ac3: 'ac3',
  eac3: 'eac3',
  alaw: 'pcm_alaw',
  mulaw: 'pcm_mulaw',
  s16le: 'pcm_s16le',
  s24le: 'pcm_s24le',
  s32le: 'pcm_s32le',
  f32le: 'pcm_f32le',
});

// Format aliases that FFmpeg accepts via -f but maps to a specific muxer/demuxer component.
export const DEMUXER_ALIASES = Object.freeze({
  m4a: 'mov',
  mp4: 'mov',
  '3gp': 'mov',
  webm: 'matroska',
  mkv: 'matroska',
  mka: 'matroska',
  aif: 'aiff',
  aifc: 'aiff',
  adts: 'aac',
  oga: 'ogg',
  opus: 'ogg',
});

export const MUXER_ALIASES = Object.freeze({
  aif: 'aiff',
  aifc: 'aiff',
  m4a: 'ipod',
  aac: 'adts',
  mkv: 'matroska',
  mka: 'matroska',
});

export const KNOWN_PROTOCOLS = new Set([
  'file',
  'pipe',
  'data',
  'concat',
  'concatf',
  'subfile',
  'md5',
  'tee',
]);

export const KNOWN_NATIVE_AUDIO_DEMUXERS = new Set([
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
  'amr',
  'ac3',
  'eac3',
  'dts',
  'au',
  'asf',
  'avi',
  'flv',
  'mpegts',
  'mpegps',
  'rm',
  'wv',
  'ape',
  'tta',
  'tak',
  'mpc',
  'mpc8',
  'mlp',
  'truehd',
  'gsm',
  'sbc',
  'ircam',
  'sox',
  'voc',
  'alaw',
  'mulaw',
  's8',
  'u8',
  's16le',
  's16be',
  'u16le',
  'u16be',
  's24le',
  's24be',
  'u24le',
  'u24be',
  's32le',
  's32be',
  'u32le',
  'u32be',
  'f32le',
  'f32be',
  'f64le',
  'f64be',
]);

export const KNOWN_NATIVE_AUDIO_MUXERS = new Set([
  'wav',
  'w64',
  'aiff',
  'caf',
  'null',
  'flac',
  'ogg',
  'oga',
  'opus',
  'mp3',
  'mp2',
  'adts',
  'ipod',
  'mp4',
  'mov',
  'webm',
  'matroska',
  'au',
  'ac3',
  'eac3',
  'amr',
  'ircam',
  'sox',
  'voc',
  'wv',
  'tta',
  'sbc',
  'alaw',
  'mulaw',
  's8',
  'u8',
  's16le',
  's16be',
  'u16le',
  'u16be',
  's24le',
  's24be',
  'u24le',
  'u24be',
  's32le',
  's32be',
  'u32le',
  'u32be',
  'f32le',
  'f32be',
  'f64le',
  'f64be',
]);

export const KNOWN_NATIVE_AUDIO_ENCODERS = new Set([
  'pcm_alaw',
  'pcm_bluray',
  'pcm_dvd',
  'pcm_f32be',
  'pcm_f32le',
  'pcm_f64be',
  'pcm_f64le',
  'pcm_mulaw',
  'pcm_s8',
  'pcm_s8_planar',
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
  'pcm_u8',
  'pcm_u16be',
  'pcm_u16le',
  'pcm_u24be',
  'pcm_u24le',
  'pcm_u32be',
  'pcm_u32le',
  'pcm_vidc',
  'adpcm_adx',
  'adpcm_argo',
  'adpcm_g722',
  'adpcm_g726',
  'adpcm_g726le',
  'adpcm_ima_alp',
  'adpcm_ima_amv',
  'adpcm_ima_apm',
  'adpcm_ima_qt',
  'adpcm_ima_ssi',
  'adpcm_ima_wav',
  'adpcm_ima_ws',
  'adpcm_ms',
  'adpcm_swf',
  'adpcm_yamaha',
  'aac',
  'ac3',
  'ac3_fixed',
  'alac',
  'dca',
  'dfpwm',
  'eac3',
  'flac',
  'g723_1',
  'mlp',
  'mp2',
  'mp2fixed',
  'nellymoser',
  'opus',
  'real_144',
  'roq_dpcm',
  's302m',
  'sbc',
  'sonic',
  'sonic_ls',
  'truehd',
  'tta',
  'vorbis',
  'wavpack',
  'wmav1',
  'wmav2',
]);

export const KNOWN_NATIVE_AUDIO_PARSERS = new Set([
  'aac',
  'aac_latm',
  'ac3',
  'amr',
  'cook',
  'dca',
  'dolby_e',
  'flac',
  'g723_1',
  'g729',
  'gsm',
  'mlp',
  'mpegaudio',
  'opus',
  'sbc',
  'sipr',
  'tak',
  'vorbis',
]);

// Native LGPL audio filters in FFmpeg n5.1.4 (no external library dependencies).
export const KNOWN_NATIVE_AUDIO_FILTERS = new Set([
  'abuffer',
  'abuffersink',
  'acompressor',
  'acontrast',
  'acopy',
  'acrossfade',
  'acrossover',
  'acrusher',
  'acue',
  'adeclick',
  'adeclip',
  'adecorrelate',
  'adelay',
  'adenorm',
  'aderivative',
  'adynamicequalizer',
  'adynamicsmooth',
  'aecho',
  'aemphasis',
  'aeval',
  'aevalsrc',
  'aexciter',
  'afade',
  'afftdn',
  'afftfilt',
  'afifo',
  'afir',
  'aformat',
  'afreqshift',
  'afwtdn',
  'agate',
  'aintegral',
  'ainterleave',
  'alatency',
  'alimiter',
  'allpass',
  'aloop',
  'amerge',
  'ametadata',
  'amix',
  'amultiply',
  'anequalizer',
  'anlmdn',
  'anlmf',
  'anlms',
  'anoisesrc',
  'anull',
  'anullsink',
  'anullsrc',
  'apad',
  'aperms',
  'aphaser',
  'aphaseshift',
  'apsyclip',
  'apulsator',
  'arealtime',
  'aresample',
  'areverse',
  'arnndn',
  'asdr',
  'asegment',
  'aselect',
  'asendcmd',
  'asetnsamples',
  'asetpts',
  'asetrate',
  'asettb',
  'ashowinfo',
  'asidedata',
  'asoftclip',
  'aspectralstats',
  'asplit',
  'astats',
  'astreamselect',
  'asubboost',
  'asubcut',
  'asupercut',
  'asuperpass',
  'asuperstop',
  'atempo',
  'atilt',
  'atrim',
  'axcorrelate',
  'bandpass',
  'bandreject',
  'bass',
  'biquad',
  'channelmap',
  'channelsplit',
  'chorus',
  'compand',
  'compensationdelay',
  'crossfeed',
  'crystalizer',
  'dcshift',
  'deesser',
  'dialoguenhance',
  'drmeter',
  'dynaudnorm',
  'earwax',
  'ebur128',
  'equalizer',
  'extrastereo',
  'firequalizer',
  'flanger',
  'haas',
  'hdcd',
  'headphone',
  'highpass',
  'highshelf',
  'join',
  'loudnorm',
  'lowpass',
  'lowshelf',
  'mcompand',
  'pan',
  'replaygain',
  'sidechaincompress',
  'sidechaingate',
  'silencedetect',
  'silenceremove',
  'sinc',
  'sine',
  'speechnorm',
  'stereotools',
  'stereowiden',
  'superequalizer',
  'surround',
  'tiltshelf',
  'treble',
  'tremolo',
  'vibrato',
  'volume',
  'volumedetect',
]);

export const UNSUPPORTED_EXTERNAL_ENCODERS = Object.freeze({
  libmp3lame: 'External libmp3lame is not compiled in the native LGPL build. Use a native encoder such as aac, flac, opus, or pcm_s16le.',
  libshine: 'External libshine is not compiled in the native LGPL build. Use a native encoder such as aac, flac, opus, or pcm_s16le.',
  libopus: 'External libopus is not compiled in the native LGPL build. Use the native FFmpeg "opus" encoder (with -strict -2 if needed) or aac/flac/pcm_s16le.',
  libvorbis: 'External libvorbis is not compiled in the native LGPL build. Use the native FFmpeg "vorbis" encoder or flac/aac/pcm_s16le.',
  libfdk_aac: 'Non-free libfdk_aac is not compiled in the native LGPL build. Use the native FFmpeg "aac" encoder.',
  libopencore_amrnb: 'External libopencore_amrnb is not compiled in the native LGPL build.',
  libvo_amrwbenc: 'External libvo_amrwbenc is not compiled in the native LGPL build.',
  libtwolame: 'External libtwolame is not compiled in the native LGPL build. Use the native FFmpeg "mp2" encoder.',
  libx264: 'Video encoder libx264 is excluded from this audio-only LGPL core.',
  libx265: 'Video encoder libx265 is excluded from this audio-only LGPL core.',
  libvpx: 'Video encoder libvpx is excluded from this audio-only LGPL core.',
  libvpx_vp9: 'Video encoder libvpx_vp9 is excluded from this audio-only LGPL core.',
});

export const UNSUPPORTED_EXTERNAL_FILTERS = Object.freeze({
  rubberband: 'External GPL filter "rubberband" is not available in the native LGPL build. Consider native "atempo" or "asetrate".',
  ladspa: 'External "ladspa" filter plugin host is not available in the native LGPL Wasm build.',
  lv2: 'External "lv2" filter plugin host is not available in the native LGPL Wasm build.',
  sofalizer: 'External "sofalizer" filter (libmysofa) is not available in the native LGPL build.',
  bs2b: 'External "bs2b" filter (libbs2b) is not available in the native LGPL build. Consider native "crossfeed".',
  flite: 'External "flite" filter is not available in the native LGPL build.',
});

const SAFE_COMPONENT_RE = /^[a-z0-9_]+$/;

export function normalizeDemuxerName(raw) {
  const name = String(raw || '').trim().toLowerCase();
  if (!name) return null;
  return DEMUXER_ALIASES[name] || name;
}

export function normalizeMuxerName(raw) {
  const name = String(raw || '').trim().toLowerCase();
  if (!name) return null;
  return MUXER_ALIASES[name] || name;
}

export function validateComponentName(category, name) {
  const cleaned = String(name || '').trim().toLowerCase();
  if (!cleaned) {
    throw new Error(`Empty component name in category "${category}".`);
  }
  if (category === 'decoders' && SUPPORTED_INPUT_CODEC_WILDCARDS.includes(cleaned)) {
    return cleaned;
  }
  if (!SAFE_COMPONENT_RE.test(cleaned)) {
    throw new Error(
      `Invalid FFmpeg component name "${name}" in category "${category}". Expected lowercase alphanumeric/underscore identifier.`,
    );
  }
  return cleaned;
}

export function buildComponentFlags(components) {
  const flags = [];
  for (const category of COMPONENT_CATEGORIES) {
    const prefix = CATEGORY_FLAG_PREFIX[category];
    const items = Array.isArray(components[category]) ? components[category] : [];
    for (const item of uniquePreserveOrder(items)) {
      const validated = validateComponentName(category, item);
      flags.push(`${prefix}${validated}`);
    }
  }
  return flags;
}

export function buildBaseConfigureFlags(extraCflags = TOOLCHAIN.extraCflags) {
  const cflags = String(extraCflags || TOOLCHAIN.extraCflags).trim();
  return [
    '--target-os=none',
    '--arch=x86_32',
    '--enable-cross-compile',
    '--disable-asm',
    '--disable-stripping',
    '--disable-programs',
    '--disable-doc',
    '--disable-debug',
    '--disable-runtime-cpudetect',
    '--disable-autodetect',
    '--nm=emnm',
    '--ar=emar',
    '--ranlib=emranlib',
    '--cc=emcc',
    '--cxx=em++',
    '--objcc=emcc',
    '--dep-cc=emcc',
    `--extra-cflags=${cflags}`,
    `--extra-cxxflags=${cflags}`,
    '--disable-pthreads',
    '--disable-w32threads',
    '--disable-os2threads',
    '--disable-everything',
    '--disable-avdevice',
    '--disable-postproc',
    '--disable-network',
    '--disable-iconv',
    '--disable-zlib',
    '--disable-bzlib',
    '--disable-lzma',
    '--disable-sdl2',
    '--disable-vulkan',
  ];
}

export function buildFullConfigureFlags(components, extraCflags = TOOLCHAIN.extraCflags) {
  return [...buildBaseConfigureFlags(extraCflags), ...buildComponentFlags(components)];
}
