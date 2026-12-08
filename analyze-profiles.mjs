#!/usr/bin/env node
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  COMPONENT_CATEGORIES,
  DECODER_PARSER_DEPS,
  DEFAULT_PROFILE,
  LEAF_PROFILES,
  PROFILES,
  PROFILE_NAMES,
  getProfile,
  matchesComponent,
  resolveProfile,
  unionComponents,
} from './profiles.mjs';

const EXTENSION_TO_DEMUXER = {
  wav: 'wav',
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
  mov: 'mov',
  '3gp': 'mov',
  mp3: 'mp3',
  ogg: 'ogg',
  oga: 'ogg',
  opus: 'ogg',
  flac: 'flac',
  aac: 'aac',
};

const EXTENSION_TO_MUXER = {
  wav: 'wav',
  aif: 'aiff',
  aiff: 'aiff',
  flac: 'flac',
  ogg: 'ogg',
  mp3: 'mp3',
  m4a: 'ipod',
  mp4: 'mp4',
  webm: 'webm',
};

const MUXER_DEFAULT_AUDIO_ENCODER = {
  wav: 'pcm_s16le',
  null: 'pcm_s16le',
};

const FFPROBE_FORMAT_TO_DEMUXER = {
  'mov,mp4,m4a,3gp,3g2,mj2': 'mov',
  'matroska,webm': 'matroska',
  wav: 'wav',
  w64: 'w64',
  aiff: 'aiff',
  caf: 'caf',
  mp3: 'mp3',
  ogg: 'ogg',
  flac: 'flac',
  aac: 'aac',
  amr: 'amr',
};

const FFPROBE_CODEC_TO_DECODER = {
  amr_nb: 'amrnb',
  amr_wb: 'amrwb',
  'acelp.kelvin': 'acelp_kelvin',
};

const KNOWN_AUDIO_FILTERS = new Set([
  'abuffer',
  'abuffersink',
  'acompressor',
  'adelay',
  'aecho',
  'aemphasis',
  'afade',
  'afftdn',
  'afifo',
  'aformat',
  'agate',
  'alimiter',
  'allpass',
  'aloop',
  'amerge',
  'amix',
  'anequalizer',
  'anull',
  'apad',
  'aresample',
  'asetnsamples',
  'asetrate',
  'atempo',
  'atrim',
  'bandpass',
  'bandreject',
  'bass',
  'biquad',
  'channelmap',
  'channelsplit',
  'compand',
  'dynaudnorm',
  'equalizer',
  'highpass',
  'join',
  'loudnorm',
  'lowpass',
  'pan',
  'silencedetect',
  'silenceremove',
  'speechnorm',
  'treble',
  'volume',
  'volumedetect',
]);

const AUTO_AUDIO_GRAPH_FILTERS = [
  'abuffer',
  'abuffersink',
  'aformat',
  'aresample',
  'anull',
  'afifo',
  'asetnsamples',
];

export const DEFAULT_FIRE_LIT_SOURCES = {
  mastering: [
    'src/hooks/use-mastering.ts',
    'src/components/mastering-tool.tsx',
  ],
  'voice-clone': [
    'src/hooks/use-voice-reference.ts',
    'src/components/demos/QwenTTSDemo.tsx',
  ],
};

export function createEmptyRequirements() {
  const req = {};
  for (const cat of COMPONENT_CATEGORIES) {
    req[cat] = [];
  }
  return req;
}

function addUnique(list, value) {
  if (value && !list.includes(value)) {
    list.push(value);
  }
}

export function mergeRequirements(...reqs) {
  const out = createEmptyRequirements();
  for (const req of reqs) {
    if (!req) continue;
    for (const cat of COMPONENT_CATEGORIES) {
      for (const item of req[cat] || []) {
        addUnique(out[cat], item);
      }
    }
  }
  return out;
}

export function normalizeFfprobeFormat(formatName) {
  if (!formatName) return null;
  const trimmed = String(formatName).trim();
  if (Object.prototype.hasOwnProperty.call(FFPROBE_FORMAT_TO_DEMUXER, trimmed)) {
    return FFPROBE_FORMAT_TO_DEMUXER[trimmed];
  }
  return trimmed.split(',')[0] || null;
}

export function normalizeFfprobeCodec(codecName) {
  if (!codecName) return null;
  const trimmed = String(codecName).trim();
  if (Object.prototype.hasOwnProperty.call(FFPROBE_CODEC_TO_DECODER, trimmed)) {
    return FFPROBE_CODEC_TO_DECODER[trimmed];
  }
  return trimmed;
}

export function parseFilterChain(filterGraph) {
  if (!filterGraph) return [];
  const names = [];
  const segments = String(filterGraph).split(/[;,]/);
  for (const rawSegment of segments) {
    const cleaned = rawSegment
      .trim()
      .replace(/^(?:\[[^\]]+\]\s*)+/, '')
      .replace(/(?:\s*\[[^\]]+\])+$/, '')
      .trim();
    if (!cleaned) continue;
    const match = /^([a-z][a-z0-9_]*)(?:=|$)/i.exec(cleaned);
    if (match) {
      addUnique(names, match[1].toLowerCase());
    }
  }
  return names;
}

export function splitShellArgs(commandString) {
  const tokens = [];
  let current = '';
  let quote = null;
  for (let i = 0; i < commandString.length; i++) {
    const ch = commandString[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (ch === '\\' && quote === '"' && i + 1 < commandString.length) {
        current += commandString[++i];
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

export function analyzeCommandArgs(rawArgs) {
  const args = Array.isArray(rawArgs) ? rawArgs : splitShellArgs(rawArgs);
  const req = createEmptyRequirements();
  let explicitFormat = null;
  let explicitEncoder = null;
  let hasAudioProcessing = false;
  let hasTrim = false;
  let sawInput = false;

  const startIdx = args[0] === 'ffmpeg' ? 1 : 0;

  for (let i = startIdx; i < args.length; i++) {
    const arg = String(args[i]);
    if (arg === '-i' && i + 1 < args.length) {
      sawInput = true;
      const inputPath = String(args[++i]);
      if (inputPath === '-') {
        addUnique(req.protocols, 'pipe');
      } else {
        addUnique(req.protocols, 'file');
        const ext = path.extname(inputPath).replace(/^\./, '').toLowerCase();
        if (ext && EXTENSION_TO_DEMUXER[ext]) {
          addUnique(req.demuxers, EXTENSION_TO_DEMUXER[ext]);
        }
      }
      continue;
    }
    if (arg === '-protocol_whitelist' && i + 1 < args.length) {
      const list = String(args[++i]).split(',');
      for (const proto of list) {
        const trimmed = proto.trim();
        if (trimmed) addUnique(req.protocols, trimmed);
      }
      continue;
    }
    if ((arg === '-af' || arg === '-filter:a' || arg === '-filter_complex') && i + 1 < args.length) {
      hasAudioProcessing = true;
      const filters = parseFilterChain(args[++i]);
      for (const filterName of filters) {
        addUnique(req.filters, filterName);
      }
      continue;
    }
    if (arg === '-f' && i + 1 < args.length) {
      explicitFormat = String(args[++i]).trim().toLowerCase();
      if (sawInput) {
        addUnique(req.muxers, explicitFormat);
      } else {
        addUnique(req.demuxers, explicitFormat);
      }
      continue;
    }
    if ((arg === '-c:a' || arg === '-acodec') && i + 1 < args.length) {
      explicitEncoder = String(args[++i]).trim().toLowerCase();
      if (explicitEncoder !== 'copy') {
        addUnique(req.encoders, explicitEncoder);
      }
      continue;
    }
    if ((arg === '-ar' || arg === '-ac') && i + 1 < args.length) {
      hasAudioProcessing = true;
      i++;
      continue;
    }
    if ((arg === '-ss' || arg === '-to' || arg === '-t') && i + 1 < args.length) {
      hasTrim = true;
      i++;
      continue;
    }
    if (arg === '-map' && i + 1 < args.length) {
      i++;
      continue;
    }
    if (arg.startsWith('-') && arg !== '-') {
      continue;
    }

    // Positional output target.
    if (arg === '-') {
      addUnique(req.protocols, 'pipe');
    } else {
      addUnique(req.protocols, 'file');
      const ext = path.extname(arg).replace(/^\./, '').toLowerCase();
      if (!explicitFormat && ext && EXTENSION_TO_MUXER[ext]) {
        explicitFormat = EXTENSION_TO_MUXER[ext];
        addUnique(req.muxers, explicitFormat);
      }
    }
  }

  if (explicitFormat && !explicitEncoder && MUXER_DEFAULT_AUDIO_ENCODER[explicitFormat]) {
    addUnique(req.encoders, MUXER_DEFAULT_AUDIO_ENCODER[explicitFormat]);
  }
  if (hasAudioProcessing || req.muxers.length > 0) {
    for (const f of AUTO_AUDIO_GRAPH_FILTERS) {
      addUnique(req.filters, f);
    }
  }
  if (hasTrim) {
    addUnique(req.filters, 'atrim');
  }

  return req;
}

function extractStringLiterals(text) {
  const literals = [];
  const regex = /(["'`])((?:\\.|(?!\1)[^\\])*)\1/g;
  let match;
  while ((match = regex.exec(text)) !== null) {
    literals.push(match[2]);
  }
  return literals;
}

function findBalancedSlice(text, openIndex, openChar, closeChar) {
  let depth = 0;
  let quote = null;
  for (let i = openIndex; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
    } else if (ch === openChar) {
      depth++;
    } else if (ch === closeChar) {
      depth--;
      if (depth === 0) {
        return text.slice(openIndex + 1, i);
      }
    }
  }
  return null;
}

function splitTopLevelItems(expr) {
  const items = [];
  let start = 0;
  let depthParen = 0;
  let depthBracket = 0;
  let depthBrace = 0;
  let quote = null;

  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (quote) {
      if (ch === '\\') {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
    } else if (ch === '(') {
      depthParen++;
    } else if (ch === ')') {
      depthParen--;
    } else if (ch === '[') {
      depthBracket++;
    } else if (ch === ']') {
      depthBracket--;
    } else if (ch === '{') {
      depthBrace++;
    } else if (ch === '}') {
      depthBrace--;
    } else if (ch === ',' && depthParen === 0 && depthBracket === 0 && depthBrace === 0) {
      const piece = expr.slice(start, i).trim();
      if (piece) items.push(piece);
      start = i + 1;
    }
  }
  const tail = expr.slice(start).trim();
  if (tail) items.push(tail);
  return items;
}

function collectConstStringBindings(sourceText) {
  const bindings = new Map();
  const regex = /\b(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(["'`])((?:\\.|(?!\2)[^\\])*)\2/g;
  let match;
  while ((match = regex.exec(sourceText)) !== null) {
    bindings.set(match[1], match[3]);
  }
  return bindings;
}

function extractInvocationArgLists(sourceText) {
  const lists = [];
  const callRegex = /(?:ffmpeg\.exec|runFfmpeg|core\.exec|subprocess\.run)\s*\(/g;
  let match;
  while ((match = callRegex.exec(sourceText)) !== null) {
    const openParen = match.index + match[0].length - 1;
    const callBody = findBalancedSlice(sourceText, openParen, '(', ')');
    if (!callBody) continue;
    const callArgs = splitTopLevelItems(callBody);
    if (callArgs.length === 0) continue;

    const firstArg = callArgs[0].trim();
    if (firstArg.startsWith('[') && firstArg.endsWith(']')) {
      const inner = findBalancedSlice(firstArg, 0, '[', ']');
      if (inner !== null) {
        lists.push(splitTopLevelItems(inner));
      }
    } else if (/^["'`]/.test(firstArg)) {
      // Variadic form such as core.exec('-i', 'input', ..., 'output.wav').
      lists.push(callArgs);
    }
  }
  return lists;
}

function resolveExpressionToken(expr, bindings) {
  const trimmed = expr.trim();
  const strMatch = /^(["'`])((?:\\.|(?!\1)[^\\])*)\1$/.exec(trimmed);
  if (strMatch) {
    return strMatch[2];
  }
  if (bindings.has(trimmed)) {
    return bindings.get(trimmed);
  }
  // Placeholder for dynamic non-literal argument (e.g. inputFileName, trimStart.toFixed(3), outputFilterChain).
  return `<expr:${trimmed}>`;
}

export function analyzeSourceText(sourceText, filePath = '<inline>') {
  const req = createEmptyRequirements();
  const observed = {
    file: filePath,
    filters: [],
    extensions: [],
    muxers: [],
    commands: [],
  };
  const bindings = collectConstStringBindings(sourceText);

  // 1. Detect filter expressions like `highpass=f=...`, `equalizer=f=...`, `loudnorm=...`, etc.
  const literals = extractStringLiterals(sourceText);
  for (const lit of literals) {
    const filterExpr = /^([a-z][a-z0-9_]*)=/i.exec(lit.trim());
    if (filterExpr && KNOWN_AUDIO_FILTERS.has(filterExpr[1].toLowerCase())) {
      const name = filterExpr[1].toLowerCase();
      addUnique(req.filters, name);
      addUnique(observed.filters, name);
    }
  }

  // 2. Detect accepted extensions from accept="..." attributes and extension regexes.
  const acceptRegex = /accept\s*=\s*["']([^"']+)["']/g;
  let match;
  while ((match = acceptRegex.exec(sourceText)) !== null) {
    const parts = match[1].split(',');
    for (const part of parts) {
      const cleaned = part.trim().toLowerCase();
      if (cleaned.startsWith('.')) {
        const ext = cleaned.slice(1);
        addUnique(observed.extensions, ext);
        if (EXTENSION_TO_DEMUXER[ext]) {
          addUnique(req.demuxers, EXTENSION_TO_DEMUXER[ext]);
        }
      }
    }
  }

  const extPatternRegex = /\\\.\(([a-z0-9|]+)\)\$/gi;
  while ((match = extPatternRegex.exec(sourceText)) !== null) {
    for (const ext of match[1].toLowerCase().split('|')) {
      addUnique(observed.extensions, ext);
      if (EXTENSION_TO_DEMUXER[ext]) {
        addUnique(req.demuxers, EXTENSION_TO_DEMUXER[ext]);
      }
    }
  }

  // Detect MediaRecorder / WebM recording blobs (Chrome/Firefox WebM/Ogg, Safari MP4).
  if (/MediaRecorder/.test(sourceText) || /audio\/webm/.test(sourceText)) {
    addUnique(observed.extensions, 'webm');
    addUnique(req.demuxers, 'matroska');
    addUnique(req.demuxers, 'ogg');
    addUnique(req.demuxers, 'mov');
  }

  // 3. Extract ffmpeg.exec / runFfmpeg / core.exec / subprocess.run argument lists.
  for (const rawExprArgs of extractInvocationArgLists(sourceText)) {
    const resolvedArgs = rawExprArgs.map((expr) => resolveExpressionToken(expr, bindings));
    const cmdReq = analyzeCommandArgs(resolvedArgs);
    for (const cat of COMPONENT_CATEGORIES) {
      for (const item of cmdReq[cat]) {
        addUnique(req[cat], item);
      }
    }
    // Extract any filter expressions embedded inside nested expressions of this invocation.
    for (const expr of rawExprArgs) {
      for (const lit of extractStringLiterals(expr)) {
        const fMatch = /^([a-z][a-z0-9_]*)=/i.exec(lit.trim());
        if (fMatch && KNOWN_AUDIO_FILTERS.has(fMatch[1].toLowerCase())) {
          const fname = fMatch[1].toLowerCase();
          addUnique(req.filters, fname);
          addUnique(observed.filters, fname);
        }
      }
    }
    observed.commands.push(resolvedArgs);
  }

  if (req.muxers.includes('null')) {
    addUnique(req.protocols, 'pipe');
  }
  for (const m of req.muxers) {
    addUnique(observed.muxers, m);
  }

  return { requirements: req, observed };
}

export function readRepoFile(repoDir, relPath, gitRef = null) {
  if (gitRef) {
    return execFileSync('git', ['-C', repoDir, 'show', `${gitRef}:${relPath}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }
  return fs.readFileSync(path.join(repoDir, relPath), 'utf8');
}

export function probeFixtureFile(filePath, ffprobeBin = 'ffprobe') {
  const raw = execFileSync(
    ffprobeBin,
    [
      '-v',
      'error',
      '-show_entries',
      'format=format_name:stream=codec_type,codec_name',
      '-of',
      'json',
      filePath,
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const parsed = JSON.parse(raw);
  const formatName = parsed.format && parsed.format.format_name ? parsed.format.format_name : null;
  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const audioCodecs = [];
  const videoCodecs = [];
  for (const stream of streams) {
    if (stream.codec_type === 'audio' && stream.codec_name) {
      addUnique(audioCodecs, stream.codec_name);
    } else if (stream.codec_type === 'video' && stream.codec_name) {
      addUnique(videoCodecs, stream.codec_name);
    }
  }
  const demuxer = normalizeFfprobeFormat(formatName);
  const decoders = audioCodecs.map(normalizeFfprobeCodec).filter(Boolean);
  const parsers = [];
  for (const dec of decoders) {
    const deps = DECODER_PARSER_DEPS[dec];
    if (deps) {
      for (const parser of deps) addUnique(parsers, parser);
    }
  }

  return {
    file: path.basename(filePath),
    path: filePath,
    formatName,
    demuxer,
    audioCodecs,
    videoCodecs,
    decoders,
    parsers,
  };
}

export function analyzeFixturesDirectory(fixtureRoot, options = {}) {
  const ffprobeBin = options.ffprobeBin || 'ffprobe';
  const inputsDir = fs.existsSync(path.join(fixtureRoot, 'inputs'))
    ? path.join(fixtureRoot, 'inputs')
    : fixtureRoot;

  const entries = fs
    .readdirSync(inputsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort();

  const perProfile = {
    mastering: createEmptyRequirements(),
    'voice-clone': createEmptyRequirements(),
  };
  const fixtures = [];

  for (const name of entries) {
    const fullPath = path.join(inputsDir, name);
    const probed = probeFixtureFile(fullPath, ffprobeBin);
    let profiles;
    if (options.targetProfile && options.targetProfile !== 'shared') {
      profiles = [options.targetProfile];
    } else {
      const isMaster = /\.(wav|aif|aiff)$/i.test(name);
      profiles = isMaster ? ['mastering', 'voice-clone'] : ['voice-clone'];
    }

    fixtures.push({ ...probed, profiles });
    for (const profileName of profiles) {
      const target = perProfile[profileName];
      if (!target) continue;
      if (probed.demuxer) addUnique(target.demuxers, probed.demuxer);
      for (const dec of probed.decoders) addUnique(target.decoders, dec);
      for (const parser of probed.parsers) addUnique(target.parsers, parser);
    }
  }

  return {
    inputsDir,
    fixtures,
    requirements: {
      mastering: perProfile.mastering,
      'voice-clone': perProfile['voice-clone'],
      shared: mergeRequirements(perProfile.mastering, perProfile['voice-clone']),
    },
  };
}

export function evaluateCoverage(profileName, requirements, options = {}) {
  const profile = resolveProfile(profileName, options);
  const missing = {};
  const covered = {};
  let missingCount = 0;

  for (const cat of COMPONENT_CATEGORIES) {
    const enabled = profile.components[cat];
    const reqList = requirements[cat] || [];
    missing[cat] = [];
    covered[cat] = [];
    for (const item of reqList) {
      if (matchesComponent(enabled, item)) {
        covered[cat].push(item);
      } else {
        missing[cat].push(item);
        missingCount += 1;
      }
    }
  }

  return {
    profile: profile.name,
    inputCodecs: profile.inputCodecs || null,
    ok: missingCount === 0,
    missingCount,
    covered,
    missing,
  };
}

export function checkSharedUnionInvariant() {
  const expected = unionComponents(
    LEAF_PROFILES.mastering.components,
    LEAF_PROFILES['voice-clone'].components,
  );
  const actual = PROFILES.shared.components;
  const diffs = [];
  for (const cat of COMPONENT_CATEGORIES) {
    const expSet = new Set(expected[cat]);
    const actSet = new Set(actual[cat]);
    for (const item of expSet) {
      if (!actSet.has(item)) diffs.push(`shared missing ${cat}:${item}`);
    }
    for (const item of actSet) {
      if (!expSet.has(item)) diffs.push(`shared extra ${cat}:${item}`);
    }
  }
  return { ok: diffs.length === 0, diffs };
}

export function computeProfileDeltas() {
  const shared = PROFILES.shared.components;
  const deltas = {};
  for (const leafName of ['mastering', 'voice-clone']) {
    const leaf = PROFILES[leafName].components;
    const omitted = {};
    let omittedTotal = 0;
    for (const cat of COMPONENT_CATEGORIES) {
      const leafSet = new Set(leaf[cat]);
      const dropped = shared[cat].filter((item) => !leafSet.has(item));
      if (dropped.length > 0) {
        omitted[cat] = dropped;
        omittedTotal += dropped.length;
      }
    }
    deltas[leafName] = { omittedTotal, omitted };
  }
  return deltas;
}

function parseCliArgs(argv) {
  const opts = {
    repo: null,
    ref: null,
    fixtures: null,
    files: [],
    cmds: [],
    profile: null,
    hasInputCodecs: false,
    inputCodecs: undefined,
    json: false,
    check: false,
    help: false,
  };

  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--check') {
      opts.check = true;
    } else if (arg === '--repo' && i + 1 < argv.length) {
      opts.repo = argv[++i];
    } else if (arg === '--ref' && i + 1 < argv.length) {
      opts.ref = argv[++i];
    } else if (arg === '--fixtures' && i + 1 < argv.length) {
      opts.fixtures = argv[++i];
    } else if (arg === '--profile' && i + 1 < argv.length) {
      opts.profile = argv[++i];
    } else if (arg === '--input-codecs' && i + 1 < argv.length) {
      opts.hasInputCodecs = true;
      opts.inputCodecs = argv[++i];
    } else if (arg.startsWith('--input-codecs=')) {
      opts.hasInputCodecs = true;
      opts.inputCodecs = arg.slice('--input-codecs='.length);
    } else if (arg === '--file' && i + 1 < argv.length) {
      opts.files.push(argv[++i]);
    } else if (arg === '--cmd' && i + 1 < argv.length) {
      opts.cmds.push(argv[++i]);
    } else {
      throw new Error(`Unknown or incomplete option: ${arg}`);
    }
  }
  return opts;
}

function parseProfileMapping(spec, flagName) {
  const eq = spec.indexOf('=');
  if (eq <= 0) {
    throw new Error(`${flagName} expects <profile>=<value>, got "${spec}"`);
  }
  const profileName = spec.slice(0, eq).trim();
  const value = spec.slice(eq + 1);
  getProfile(profileName);
  return { profileName, value };
}

function printUsage() {
  console.log(
    [
      'Usage: node analyze-profiles.mjs [options]',
      '',
      'Analyze FFmpeg commands and audio fixtures against the build profiles.',
      '',
      'Options:',
      '  --repo <dir>              Fire Lit AI repo/worktree containing mastering & voice-clone sources',
      '  --ref <git-ref>           Read --repo sources from a git ref via `git show <ref>:<path>`',
      '  --fixtures <dir>          Directory of audio fixtures (or AB harness root containing inputs/)',
      '  --file <profile>=<path>   Analyze an additional source file for a profile (repeatable)',
      '  --cmd <profile>=<args>    Analyze a raw FFmpeg command string for a profile (repeatable)',
      '  --profile <name>          Limit coverage check to one profile (shared|mastering|voice-clone)',
      '  --input-codecs <csv>      Evaluate coverage with an explicit --input-codecs allowlist',
      '  --json                    Print structured JSON output',
      '  --check                   Exit non-zero if any required component is missing or union fails',
      '  -h, --help                Show this help',
    ].join('\n'),
  );
}

function formatTextReport(report) {
  const lines = [];
  lines.push('FFmpeg Audio Profile Analysis');
  lines.push(`Union invariant (shared = mastering U voice-clone): ${report.unionInvariant.ok ? 'OK' : 'FAILED'}`);

  if (report.sources.length > 0) {
    lines.push('');
    lines.push('Analyzed sources:');
    for (const src of report.sources) {
      const filters = src.observed.filters.length ? ` filters=[${src.observed.filters.join(', ')}]` : '';
      const exts = src.observed.extensions.length ? ` exts=[${src.observed.extensions.join(', ')}]` : '';
      const muxers = src.observed.muxers.length ? ` muxers=[${src.observed.muxers.join(', ')}]` : '';
      lines.push(`  [${src.profile}] ${src.observed.file}:${filters}${exts}${muxers}`);
    }
  }

  if (report.fixtures) {
    lines.push('');
    lines.push(`Probed fixtures (${report.fixtures.fixtures.length} in ${report.fixtures.inputsDir}):`);
    for (const fx of report.fixtures.fixtures) {
      const videoNote = fx.videoCodecs.length ? ` video=[${fx.videoCodecs.join(',')}]` : '';
      lines.push(
        `  ${fx.file} (${fx.profiles.join(', ')}): demuxer=${fx.demuxer} audio=[${fx.decoders.join(',')}]${videoNote}`,
      );
    }
  }

  lines.push('');
  lines.push('Coverage check:');
  for (const cov of report.coverage) {
    const status = cov.ok ? 'PASS' : `FAIL (${cov.missingCount} missing)`;
    lines.push(`  ${cov.profile}: ${status}`);
    if (!cov.ok) {
      for (const cat of COMPONENT_CATEGORIES) {
        if (cov.missing[cat].length > 0) {
          lines.push(`    missing ${cat}: ${cov.missing[cat].join(', ')}`);
        }
      }
    }
  }

  lines.push('');
  lines.push('Specialization savings vs shared:');
  for (const [leafName, delta] of Object.entries(report.deltas)) {
    lines.push(`  ${leafName}: omits ${delta.omittedTotal} component(s)`);
    for (const [cat, items] of Object.entries(delta.omitted)) {
      lines.push(`    -${cat} (${items.length}): ${items.join(', ')}`);
    }
  }

  return lines.join('\n');
}

export function runAnalysis(opts) {
  const reqByProfile = {
    mastering: createEmptyRequirements(),
    'voice-clone': createEmptyRequirements(),
    shared: createEmptyRequirements(),
  };
  const analyzedSources = [];

  if (opts.repo) {
    for (const [profileName, files] of Object.entries(DEFAULT_FIRE_LIT_SOURCES)) {
      for (const relPath of files) {
        const text = readRepoFile(opts.repo, relPath, opts.ref);
        const label = opts.ref ? `${opts.ref}:${relPath}` : path.join(opts.repo, relPath);
        const res = analyzeSourceText(text, label);
        analyzedSources.push({ profile: profileName, ...res });
        reqByProfile[profileName] = mergeRequirements(reqByProfile[profileName], res.requirements);
      }
    }
  }

  for (const fileSpec of opts.files || []) {
    const { profileName, value } = parseProfileMapping(fileSpec, '--file');
    const text = fs.readFileSync(value, 'utf8');
    const res = analyzeSourceText(text, value);
    analyzedSources.push({ profile: profileName, ...res });
    reqByProfile[profileName] = mergeRequirements(reqByProfile[profileName], res.requirements);
  }

  for (const cmdSpec of opts.cmds || []) {
    const { profileName, value } = parseProfileMapping(cmdSpec, '--cmd');
    const cmdReq = analyzeCommandArgs(value);
    analyzedSources.push({
      profile: profileName,
      requirements: cmdReq,
      observed: {
        file: `<cmd> ${value}`,
        filters: cmdReq.filters,
        extensions: [],
        muxers: cmdReq.muxers,
        commands: [splitShellArgs(value)],
      },
    });
    reqByProfile[profileName] = mergeRequirements(reqByProfile[profileName], cmdReq);
  }

  let fixtureReport = null;
  if (opts.fixtures) {
    fixtureReport = analyzeFixturesDirectory(opts.fixtures, {
      targetProfile: opts.profile || DEFAULT_PROFILE,
    });
    reqByProfile.mastering = mergeRequirements(reqByProfile.mastering, fixtureReport.requirements.mastering);
    reqByProfile['voice-clone'] = mergeRequirements(
      reqByProfile['voice-clone'],
      fixtureReport.requirements['voice-clone'],
    );
  }

  reqByProfile.shared = mergeRequirements(
    reqByProfile.shared,
    reqByProfile.mastering,
    reqByProfile['voice-clone'],
  );

  const resolveOpts =
    opts.hasInputCodecs || opts.inputCodecs !== undefined
      ? { inputCodecs: opts.inputCodecs }
      : {};
  const targetProfiles = opts.profile ? [getProfile(opts.profile).name] : PROFILE_NAMES;
  const coverage = targetProfiles.map((name) =>
    evaluateCoverage(name, reqByProfile[name], resolveOpts),
  );
  const unionInvariant = checkSharedUnionInvariant();
  const deltas = computeProfileDeltas();

  return {
    unionInvariant,
    sources: analyzedSources,
    fixtures: fixtureReport,
    requirements: reqByProfile,
    coverage,
    deltas,
    ok: unionInvariant.ok && coverage.every((c) => c.ok),
  };
}

function main(argv) {
  const opts = parseCliArgs(argv);
  if (opts.help) {
    printUsage();
    return 0;
  }
  const report = runAnalysis(opts);
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatTextReport(report));
  }
  if (opts.check && !report.ok) {
    return 1;
  }
  return 0;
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
