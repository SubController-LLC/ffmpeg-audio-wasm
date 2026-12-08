import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BROAD_DEFAULT_DECODERS,
  BROAD_DEFAULT_DEMUXERS,
  COMPONENT_CATEGORIES,
  CORE_AUDIO_GRAPH_FILTERS,
  CORE_PROTOCOLS,
  MUXER_DEFAULT_AUDIO_ENCODER,
  TOOLCHAIN,
  buildComponentFlags,
  buildFullConfigureFlags,
  deriveParsersForDecoders,
  normalizeDemuxerName,
  normalizeMuxerName,
  resolveInputCodecs,
  uniquePreserveOrder,
  validateComponentName,
} from './catalog.mjs';
import { createEmptyComponentMap, scanTargets } from './scanner.mjs';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(MODULE_DIR, '..');
const PKG_JSON = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));

export const PLAN_SCHEMA_VERSION = 1;

function parseCsvList(value) {
  if (!value) return [];
  const rawList = Array.isArray(value) ? value : [value];
  const out = [];
  for (const item of rawList) {
    for (const part of String(item).split(',')) {
      const cleaned = part.trim().toLowerCase();
      if (cleaned) out.push(cleaned);
    }
  }
  return uniquePreserveOrder(out);
}

function sanitizePackageSlug(raw) {
  const cleaned = String(raw || '')
    .toLowerCase()
    .replace(/^@[^/]+\//, '')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '');
  return cleaned || 'custom-app';
}

function inferDefaultPackageName(targets) {
  if (targets.length === 1) {
    const abs = path.resolve(targets[0]);
    const dir = fs.existsSync(abs) && fs.statSync(abs).isDirectory() ? abs : path.dirname(abs);
    const pkgPath = path.join(dir, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        if (parsed && typeof parsed.name === 'string' && parsed.name.trim()) {
          return `${sanitizePackageSlug(parsed.name)}-ffmpeg-audio-wasm`;
        }
      } catch {
        // Ignore invalid target package.json
      }
    }
    return `${sanitizePackageSlug(path.basename(dir))}-ffmpeg-audio-wasm`;
  }
  return 'ffmpeg-audio-wasm-custom';
}

export function validatePackageName(name) {
  const trimmed = String(name || '').trim();
  if (!trimmed) {
    throw new Error('Package name cannot be empty.');
  }
  if (!/^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/.test(trimmed)) {
    throw new Error(
      `Invalid npm package name "${trimmed}". Use lowercase npm-safe characters (e.g. my-app-ffmpeg-core or @scope/my-app-ffmpeg-core).`,
    );
  }
  return trimmed;
}

export function loadManifest(manifestPath) {
  const abs = path.resolve(manifestPath);
  if (!fs.existsSync(abs)) {
    throw new Error(`Manifest file not found: ${manifestPath}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(abs, 'utf8'));
  } catch (err) {
    throw new Error(`Failed to parse manifest JSON "${manifestPath}": ${err.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Manifest "${manifestPath}" must be a JSON object.`);
  }
  return parsed;
}

function normalizeAllowDynamic(raw) {
  if (raw === true) return new Set(['filters', 'encoders', 'muxers', 'command']);
  if (Array.isArray(raw)) {
    return new Set(raw.map((s) => String(s).trim().toLowerCase()).filter(Boolean));
  }
  if (typeof raw === 'string' && raw.trim()) {
    return new Set(parseCsvList(raw));
  }
  return new Set();
}

function mergeDeclarations(manifestDecl = {}, cliDecl = {}) {
  const merged = createEmptyComponentMap();
  for (const cat of COMPONENT_CATEGORIES) {
    const fromManifest = parseCsvList(manifestDecl[cat]);
    const fromCli = parseCsvList(cliDecl[cat]);
    const combined = uniquePreserveOrder([...fromManifest, ...fromCli]);
    merged[cat] = combined.map((item) => {
      if (cat === 'demuxers') return validateComponentName(cat, normalizeDemuxerName(item));
      if (cat === 'muxers') return validateComponentName(cat, normalizeMuxerName(item));
      return validateComponentName(cat, item);
    });
  }
  return merged;
}

export function computePlanFingerprint(toolchain, components, componentFlags, configureFlags) {
  const payload = JSON.stringify({
    schemaVersion: PLAN_SCHEMA_VERSION,
    toolchain,
    components,
    componentFlags,
    configureFlags,
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

export function createPlan(targets, options = {}) {
  if (!Array.isArray(targets) || targets.length === 0) {
    throw new Error('At least one target file or directory path is required.');
  }

  const manifest = options.manifest ? loadManifest(options.manifest) : {};
  const declarations = mergeDeclarations(manifest.declarations || {}, options.declarations || {});

  const inputCodecsSpec =
    options.inputCodecs !== undefined && options.inputCodecs !== null
      ? options.inputCodecs
      : manifest.inputCodecs !== undefined && manifest.inputCodecs !== null
        ? manifest.inputCodecs
        : null;

  const explicitDemuxersRaw =
    options.demuxers !== undefined && options.demuxers !== null
      ? options.demuxers
      : manifest.demuxers !== undefined && manifest.demuxers !== null
        ? manifest.demuxers
        : null;

  const explicitDemuxers =
    explicitDemuxersRaw !== null
      ? parseCsvList(explicitDemuxersRaw).map((d) => validateComponentName('demuxers', normalizeDemuxerName(d)))
      : null;

  if (explicitDemuxers !== null && explicitDemuxers.length === 0) {
    throw new Error('--demuxers requires at least one valid demuxer name.');
  }

  const allowDynamicSet = normalizeAllowDynamic(
    options.allowDynamic ? true : manifest.allowDynamic,
  );

  const scan = scanTargets(targets, {
    outputDir: options.outDir,
    include: options.include || manifest.include || [],
    exclude: options.exclude || manifest.exclude || [],
    includeTests: Boolean(options.includeTests ?? manifest.includeTests),
  });

  const diagnostics = scan.diagnostics.map((d) => ({ ...d }));

  const hasAnyDeclaration = COMPONENT_CATEGORIES.some((cat) => declarations[cat].length > 0);
  if (scan.callSites.length === 0 && !hasAnyDeclaration) {
    diagnostics.push({
      severity: 'error',
      code: 'no-ffmpeg-call-sites',
      message: `No FFmpeg call sites were found across ${scan.scannedFiles.length} scanned JS/TS file(s).`,
      file: null,
      line: null,
      column: null,
      expression: null,
      hint: 'Verify the target path (or --include/--include-tests), or pass explicit declarations (--muxers, --encoders, --filters, --manifest).',
    });
  }

  // Resolve conservative diagnostics against explicit declarations or allowDynamic.
  for (const diag of diagnostics) {
    if (diag.severity !== 'error') continue;

    if (diag.code === 'unresolved-dynamic-filter') {
      if (declarations.filters.length > 0) {
        diag.severity = 'info';
        diag.resolvedBy = 'declaration:filters';
        diag.message = `${diag.message} Satisfied by explicit filter declarations (${declarations.filters.join(', ')}).`;
      } else if (allowDynamicSet.has('filters')) {
        diag.severity = 'warning';
        diag.resolvedBy = 'allow-dynamic';
      }
    } else if (diag.code === 'unresolved-dynamic-encoder') {
      if (declarations.encoders.length > 0) {
        diag.severity = 'info';
        diag.resolvedBy = 'declaration:encoders';
        diag.message = `${diag.message} Satisfied by explicit encoder declarations (${declarations.encoders.join(', ')}).`;
      } else if (allowDynamicSet.has('encoders')) {
        diag.severity = 'warning';
        diag.resolvedBy = 'allow-dynamic';
      }
    } else if (diag.code === 'unresolved-dynamic-muxer') {
      if (declarations.muxers.length > 0) {
        diag.severity = 'info';
        diag.resolvedBy = 'declaration:muxers';
        diag.message = `${diag.message} Satisfied by explicit muxer declarations (${declarations.muxers.join(', ')}).`;
      } else if (allowDynamicSet.has('muxers')) {
        diag.severity = 'warning';
        diag.resolvedBy = 'allow-dynamic';
      }
    } else if (diag.code === 'unresolved-dynamic-command') {
      const hasCommandDeclarations = declarations.muxers.length > 0 && declarations.encoders.length > 0;
      if (hasCommandDeclarations) {
        diag.severity = 'info';
        diag.resolvedBy = 'declaration:command';
        diag.message = `${diag.message} Satisfied by explicit component declarations.`;
      } else if (allowDynamicSet.has('command')) {
        diag.severity = 'warning';
        diag.resolvedBy = 'allow-dynamic';
      }
    } else if (diag.code === 'unresolved-dynamic-arg') {
      if (allowDynamicSet.has('command') || allowDynamicSet.has('args')) {
        diag.severity = 'warning';
        diag.resolvedBy = 'allow-dynamic';
      }
    }
  }

  // Derive final components
  const components = createEmptyComponentMap();

  // 1. Protocols
  components.protocols = uniquePreserveOrder([
    ...CORE_PROTOCOLS,
    ...scan.components.protocols,
    ...declarations.protocols,
  ]).map((p) => validateComponentName('protocols', p));

  // 2. Demuxers
  let demuxerPolicy;
  if (explicitDemuxers !== null) {
    demuxerPolicy = 'explicit';
    components.demuxers = uniquePreserveOrder([...explicitDemuxers, ...declarations.demuxers]);
  } else if (
    scan.flags.hasDynamicOrGenericInput ||
    scan.flags.hasWildcardMediaAccept ||
    scan.components.demuxers.length === 0
  ) {
    demuxerPolicy = 'broad-default';
    components.demuxers = uniquePreserveOrder([
      ...BROAD_DEFAULT_DEMUXERS,
      ...scan.components.demuxers,
      ...declarations.demuxers,
    ]).map((d) => validateComponentName('demuxers', normalizeDemuxerName(d)));
  } else {
    demuxerPolicy = 'derived';
    components.demuxers = uniquePreserveOrder([
      ...scan.components.demuxers,
      ...declarations.demuxers,
    ]).map((d) => validateComponentName('demuxers', normalizeDemuxerName(d)));
  }

  // 3. Muxers
  components.muxers = uniquePreserveOrder([
    ...scan.components.muxers,
    ...declarations.muxers,
  ]).map((m) => validateComponentName('muxers', normalizeMuxerName(m)));

  // 4. Encoders
  const rawEncoders = uniquePreserveOrder([
    ...scan.components.encoders,
    ...declarations.encoders,
  ]);
  if (rawEncoders.length === 0 && components.muxers.length > 0) {
    for (const muxer of components.muxers) {
      if (MUXER_DEFAULT_AUDIO_ENCODER[muxer]) {
        rawEncoders.push(MUXER_DEFAULT_AUDIO_ENCODER[muxer]);
      }
    }
  }
  components.encoders = uniquePreserveOrder(rawEncoders).map((e) =>
    validateComponentName('encoders', e),
  );

  // 5. Decoders & Parsers (broad default input codec coverage unless explicitly narrowed)
  let inputCodecPolicy;
  let resolvedInputCodecs = null;
  if (inputCodecsSpec !== null) {
    inputCodecPolicy = 'narrowed';
    resolvedInputCodecs = resolveInputCodecs(inputCodecsSpec);
    components.decoders = uniquePreserveOrder([
      ...resolvedInputCodecs.decoders,
      ...scan.components.decoders,
      ...declarations.decoders,
    ]).map((d) => validateComponentName('decoders', d));
    components.parsers = uniquePreserveOrder([
      ...resolvedInputCodecs.parsers,
      ...deriveParsersForDecoders([...scan.components.decoders, ...declarations.decoders]),
      ...scan.components.parsers,
      ...declarations.parsers,
    ]).map((p) => validateComponentName('parsers', p));
  } else {
    inputCodecPolicy = 'broad';
    components.decoders = uniquePreserveOrder([
      ...BROAD_DEFAULT_DECODERS,
      ...scan.components.decoders,
      ...declarations.decoders,
    ]).map((d) => validateComponentName('decoders', d));
    components.parsers = uniquePreserveOrder([
      ...deriveParsersForDecoders(components.decoders),
      ...scan.components.parsers,
      ...declarations.parsers,
    ]).map((p) => validateComponentName('parsers', p));
  }

  // 6. Filters
  components.filters = uniquePreserveOrder([
    ...CORE_AUDIO_GRAPH_FILTERS,
    ...scan.components.filters,
    ...declarations.filters,
  ]).map((f) => validateComponentName('filters', f));

  const toolchain = {
    ...TOOLCHAIN,
    extraCflags: options.extraCflags || TOOLCHAIN.extraCflags,
  };

  const componentFlags = buildComponentFlags(components);
  const configureFlags = buildFullConfigureFlags(components, toolchain.extraCflags);
  const fingerprint = computePlanFingerprint(toolchain, components, componentFlags, configureFlags);

  const packageName = validatePackageName(
    options.packageName || manifest.packageName || inferDefaultPackageName(targets),
  );
  const packageVersion = String(options.packageVersion || manifest.packageVersion || '0.1.0').trim();
  const packageDescription =
    options.packageDescription ||
    manifest.packageDescription ||
    `Custom audio-only FFmpeg WebAssembly core generated for ${packageName}`;

  const errorCount = diagnostics.filter((d) => d.severity === 'error').length;
  const warningCount = diagnostics.filter((d) => d.severity === 'warning').length;

  const plan = {
    schemaVersion: PLAN_SCHEMA_VERSION,
    generator: {
      name: PKG_JSON.name,
      version: PKG_JSON.version,
    },
    fingerprint,
    toolchain,
    package: {
      name: packageName,
      version: packageVersion,
      description: packageDescription,
    },
    inputs: {
      targets: targets.map((t) => String(t)),
      scannedFileCount: scan.scannedFiles.length,
      scannedFiles: scan.scannedFiles,
      matchedFiles: scan.matchedFiles,
      callSiteCount: scan.callSites.length,
      inputCodecPolicy,
      inputCodecs: resolvedInputCodecs,
      demuxerPolicy,
      declarations,
    },
    callSites: scan.callSites,
    diagnostics,
    summary: {
      hasErrors: errorCount > 0,
      errorCount,
      warningCount,
      counts: Object.fromEntries(
        COMPONENT_CATEGORIES.map((cat) => [cat, components[cat].length]),
      ),
    },
    components,
    componentFlags,
    configureFlags,
    reproducibleCommands: {
      planToBuild: 'npx @subcontroller/ffmpeg-audio-wasm build --plan ./plan.json --out ./ffmpeg-core-pkg',
      dockerBuild: [
        `docker run --rm --platform ${toolchain.platform}`,
        '-v "$PWD:/work" -w /work',
        toolchain.emsdkImage,
        'bash build.sh --plan /work/plan.json /work/dist',
      ].join(' '),
      localBuild: 'bash build.sh --plan ./plan.json ./dist',
    },
  };

  return plan;
}

export function validatePlan(plan) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) {
    throw new Error('Invalid plan: expected a JSON object.');
  }
  if (plan.schemaVersion !== PLAN_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported plan schemaVersion "${plan.schemaVersion}". Expected ${PLAN_SCHEMA_VERSION}.`,
    );
  }
  if (!plan.components || typeof plan.components !== 'object') {
    throw new Error('Invalid plan: missing "components" object.');
  }
  for (const cat of COMPONENT_CATEGORIES) {
    if (!Array.isArray(plan.components[cat])) {
      throw new Error(`Invalid plan: components.${cat} must be an array.`);
    }
    for (const item of plan.components[cat]) {
      validateComponentName(cat, item);
    }
  }
  const recomputedFlags = buildComponentFlags(plan.components);
  if (Array.isArray(plan.componentFlags)) {
    if (
      plan.componentFlags.length !== recomputedFlags.length ||
      plan.componentFlags.some((f, idx) => f !== recomputedFlags[idx])
    ) {
      throw new Error(
        'Invalid plan: componentFlags do not match components. Regenerate the plan before building.',
      );
    }
  }
  return {
    ...plan,
    componentFlags: recomputedFlags,
    configureFlags: buildFullConfigureFlags(
      plan.components,
      plan.toolchain?.extraCflags || TOOLCHAIN.extraCflags,
    ),
  };
}

export function formatConfigureFlagsFile(plan) {
  const lines = [
    `# Generated by ${plan.generator?.name || '@subcontroller/ffmpeg-audio-wasm'} v${plan.generator?.version || PKG_JSON.version}`,
    `# Package: ${plan.package?.name || 'ffmpeg-audio-wasm-custom'}@${plan.package?.version || '0.1.0'}`,
    `# Fingerprint: ${plan.fingerprint || 'unknown'}`,
    `# Input codecs policy: ${plan.inputs?.inputCodecPolicy || 'broad'}`,
    `# Demuxers policy: ${plan.inputs?.demuxerPolicy || 'broad-default'}`,
    '',
    ...plan.componentFlags,
    '',
  ];
  return lines.join('\n');
}

const GENERATOR_OWNED_ENTRIES = new Set([
  'plan.json',
  'configure-flags.txt',
  'package.json',
  'README.md',
  'LICENSE',
  'licenses',
  'example',
  'dist',
]);

function isSameOrParentDir(candidateParent, candidateChild) {
  const rel = path.relative(candidateParent, candidateChild);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function assertSafeOutDir(outDir, options = {}) {
  const absOut = path.resolve(outDir);
  const targets = Array.isArray(options.targets) ? options.targets : [];

  for (const rawTarget of targets) {
    const absTarget = path.resolve(rawTarget);
    const targetDir =
      fs.existsSync(absTarget) && fs.statSync(absTarget).isFile()
        ? path.dirname(absTarget)
        : absTarget;
    if (isSameOrParentDir(absOut, targetDir)) {
      throw new Error(
        `Refusing to write into "${absOut}" because it overlaps target directory "${targetDir}". Choose a dedicated output subdirectory (e.g. ./generated-ffmpeg-core).`,
      );
    }
  }

  if (!fs.existsSync(absOut)) {
    return absOut;
  }

  const stat = fs.statSync(absOut);
  if (!stat.isDirectory()) {
    throw new Error(`Output path "${absOut}" exists and is not a directory.`);
  }

  if (options.force) {
    return absOut;
  }

  const entries = fs.readdirSync(absOut);
  if (entries.length === 0) {
    return absOut;
  }

  // Check whether this directory was previously created by this generator
  const hasPlanJson = entries.includes('plan.json');
  let hasGeneratorPkg = false;
  if (entries.includes('package.json')) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(absOut, 'package.json'), 'utf8'));
      hasGeneratorPkg = Boolean(pkg && typeof pkg === 'object' && pkg.ffmpegAudioWasm);
    } catch {
      hasGeneratorPkg = false;
    }
    if (!hasGeneratorPkg) {
      throw new Error(
        `Refusing to overwrite non-empty user directory "${absOut}" (contains a non-generated package.json). Choose a new or empty --out directory, or pass --force.`,
      );
    }
  }

  const unknownEntries = entries.filter((name) => !GENERATOR_OWNED_ENTRIES.has(name));
  if ((!hasPlanJson && !hasGeneratorPkg) || unknownEntries.length > 0) {
    const sample = (unknownEntries.length > 0 ? unknownEntries : entries).slice(0, 5).join(', ');
    throw new Error(
      `Refusing to overwrite non-empty user directory "${absOut}" (existing entries: ${sample}). Choose a new or empty --out directory, or pass --force.`,
    );
  }

  return absOut;
}

export function writePlanArtifacts(plan, options = {}) {
  const written = [];
  if (options.planOut) {
    const absPlan = path.resolve(options.planOut);
    if (fs.existsSync(absPlan) && fs.statSync(absPlan).isDirectory()) {
      throw new Error(`--plan-out path "${absPlan}" is a directory; expected a file path.`);
    }
    fs.mkdirSync(path.dirname(absPlan), { recursive: true });
    fs.writeFileSync(absPlan, `${JSON.stringify(plan, null, 2)}\n`, 'utf8');
    written.push(absPlan);
  }
  if (options.outDir) {
    const absOut = assertSafeOutDir(options.outDir, {
      targets: options.targets || [],
      force: Boolean(options.force),
    });
    fs.mkdirSync(absOut, { recursive: true });
    const planPath = path.join(absOut, 'plan.json');
    const flagsPath = path.join(absOut, 'configure-flags.txt');
    fs.writeFileSync(planPath, `${JSON.stringify(plan, null, 2)}\n`, 'utf8');
    fs.writeFileSync(flagsPath, formatConfigureFlagsFile(plan), 'utf8');
    written.push(planPath, flagsPath);
  }
  return uniquePreserveOrder(written);
}
