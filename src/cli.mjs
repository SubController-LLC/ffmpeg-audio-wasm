import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFromPlan, loadPlanFile } from './builder.mjs';
import { COMPONENT_CATEGORIES } from './catalog.mjs';
import { createPlan, writePlanArtifacts } from './planner.mjs';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const PKG_JSON = JSON.parse(
  fs.readFileSync(path.resolve(MODULE_DIR, '..', 'package.json'), 'utf8'),
);

export function printHelp() {
  return [
    `ffmpeg-audio-wasm v${PKG_JSON.version} — Dynamic audio-only FFmpeg Wasm core generator`,
    '',
    'Usage:',
    '  ffmpeg-audio-wasm plan <path...> [options]              Scan JS/TS app and emit plan.json (no Docker)',
    '  ffmpeg-audio-wasm build --plan <plan.json> --out <dir>  Build Wasm core & standalone npm package from plan',
    '  ffmpeg-audio-wasm generate <path...> --out <dir>        Scan, plan, and build standalone npm package',
    '  ffmpeg-audio-wasm inspect-plan <plan.json> [--json]     Validate and summarize an existing plan.json',
    '',
    'Scanning options (plan, generate):',
    '  --include <glob>          Include only matching relative paths (repeatable)',
    '  --exclude <glob>          Exclude matching relative paths (repeatable)',
    '  --include-tests           Include *.test.* / *.spec.* / __tests__ files',
    '',
    'Component narrowing & explicit declarations (plan, generate):',
    '  --input-codecs <csv>      Narrow native audio decoders (e.g. aac,alac,pcm); auto-derives parsers',
    '                            Omitted = broad default native LGPL audio codec coverage',
    '  --demuxers <csv>          Explicitly narrow/replace input demuxers (e.g. wav,aiff,mov)',
    '  --add-demuxers <csv>      Add extra input demuxers without replacing derived/default demuxers',
    '  --filters <csv>           Explicitly declare audio filters (satisfies dynamic filter diagnostics)',
    '  --muxers <csv>            Explicitly declare output muxers (satisfies dynamic muxer diagnostics)',
    '  --encoders <csv>          Explicitly declare audio encoders (satisfies dynamic encoder diagnostics)',
    '  --decoders <csv>          Explicitly add audio decoders',
    '  --parsers <csv>           Explicitly add bitstream parsers',
    '  --protocols <csv>         Explicitly add protocols (file,pipe always included)',
    '  --manifest <file.json>    Load declarative JSON config (declarations, narrowing, package metadata)',
    '  --allow-dynamic           Downgrade unresolved dynamic-expression errors to warnings',
    '',
    'Output & packaging options:',
    '  --out <dir>               Output directory (package dir for build/generate; writes plan + flags for plan)',
    '  --plan <file.json>        Input plan.json path (required for build)',
    '  --plan-out <file.json>    Write machine-readable plan.json to this path (plan, generate)',
    '  --plan-only               For generate: stop after writing plan.json and configure-flags.txt',
    '  --package-name <name>     Generated npm package name',
    '  --package-version <ver>   Generated npm package version (default: 0.1.0)',
    '  --package-description <s> Generated npm package description',
    '  --json                    Print structured JSON result to stdout',
    '',
    'Build runtime options (build, generate):',
    '  --runtime <mode>          auto (default), docker, or local (uses local emcc / emsdk container)',
    '  --in-container            Alias for --runtime local (run build.sh directly inside emsdk container)',
    '  --docker-bin <bin>        Docker CLI binary (default: docker)',
    '  --docker-image <ref>      Override pinned Emscripten Docker image',
    '  --jobs <n>                Parallel make jobs inside FFmpeg build',
    '  --ffmpeg-src <dir>        Use local FFmpeg source checkout instead of downloading tarball',
    '  --ffmpeg-wasm-src <dir>   Use local ffmpeg.wasm source checkout instead of downloading tarball',
    '  --extra-cflags <flags>    Override EXTRA_CFLAGS (default: -O3 -msimd128)',
    '  --dry-run                 Write package scaffold + plan/flags and print build command without compiling',
    '  --force                   Allow writing into a non-empty existing directory (still blocks target overlap)',
    '',
    'General:',
    '  -h, --help                Show this help',
    '  -v, --version             Print version',
  ].join('\n');
}

function takeValue(argv, index, flagName) {
  if (index + 1 >= argv.length) {
    throw new Error(`${flagName} requires a value.`);
  }
  return argv[index + 1];
}

export function parseCliArgs(argv) {
  const args = argv.slice(2);
  if (args.length === 0 || args[0] === '-h' || args[0] === '--help') {
    return { command: 'help' };
  }
  if (args[0] === '-v' || args[0] === '--version') {
    return { command: 'version' };
  }

  const command = args[0];
  const validCommands = new Set(['plan', 'build', 'generate', 'inspect-plan', 'help', 'version']);
  if (!validCommands.has(command)) {
    throw new Error(`Unknown command "${command}". Run with --help for usage.`);
  }

  const opts = {
    command,
    positional: [],
    include: [],
    exclude: [],
    includeTests: false,
    inputCodecs: null,
    demuxers: null,
    declarations: {
      protocols: [],
      demuxers: [],
      muxers: [],
      encoders: [],
      decoders: [],
      parsers: [],
      filters: [],
    },
    manifest: null,
    allowDynamic: false,
    outDir: null,
    planPath: null,
    planOut: null,
    planOnly: false,
    packageName: null,
    packageVersion: null,
    packageDescription: null,
    json: false,
    runtime: 'auto',
    inContainer: false,
    dockerBin: null,
    dockerImage: null,
    jobs: null,
    ffmpegSrc: null,
    ffmpegWasmSrc: null,
    extraCflags: null,
    dryRun: false,
    force: false,
    help: false,
  };

  for (let i = 1; i < args.length; i++) {
    const raw = args[i];
    if (raw === '--') {
      opts.positional.push(...args.slice(i + 1));
      break;
    }
    if (raw === '-h' || raw === '--help') {
      opts.help = true;
      continue;
    }

    let flag = raw;
    let inlineVal = null;
    const eqIdx = raw.indexOf('=');
    if (raw.startsWith('--') && eqIdx !== -1) {
      flag = raw.slice(0, eqIdx);
      inlineVal = raw.slice(eqIdx + 1);
    }

    const readVal = () => {
      if (inlineVal !== null) return inlineVal;
      const val = takeValue(args, i, flag);
      i++;
      return val;
    };

    switch (flag) {
      case '--include':
        opts.include.push(readVal());
        break;
      case '--exclude':
        opts.exclude.push(readVal());
        break;
      case '--include-tests':
        opts.includeTests = true;
        break;
      case '--input-codecs':
        opts.inputCodecs = readVal();
        break;
      case '--demuxers':
        opts.demuxers = readVal();
        break;
      case '--add-demuxers':
        opts.declarations.demuxers.push(readVal());
        break;
      case '--filters':
        opts.declarations.filters.push(readVal());
        break;
      case '--muxers':
        opts.declarations.muxers.push(readVal());
        break;
      case '--encoders':
        opts.declarations.encoders.push(readVal());
        break;
      case '--decoders':
        opts.declarations.decoders.push(readVal());
        break;
      case '--parsers':
        opts.declarations.parsers.push(readVal());
        break;
      case '--protocols':
        opts.declarations.protocols.push(readVal());
        break;
      case '--manifest':
        opts.manifest = readVal();
        break;
      case '--allow-dynamic':
        opts.allowDynamic = true;
        break;
      case '--out':
      case '-o':
        opts.outDir = readVal();
        break;
      case '--plan':
        opts.planPath = readVal();
        break;
      case '--plan-out':
        opts.planOut = readVal();
        break;
      case '--plan-only':
        opts.planOnly = true;
        break;
      case '--package-name':
        opts.packageName = readVal();
        break;
      case '--package-version':
        opts.packageVersion = readVal();
        break;
      case '--package-description':
        opts.packageDescription = readVal();
        break;
      case '--json':
        opts.json = true;
        break;
      case '--runtime':
        opts.runtime = readVal();
        break;
      case '--in-container':
        opts.inContainer = true;
        opts.runtime = 'local';
        break;
      case '--docker-bin':
        opts.dockerBin = readVal();
        break;
      case '--docker-image':
        opts.dockerImage = readVal();
        break;
      case '--jobs':
        opts.jobs = readVal();
        break;
      case '--ffmpeg-src':
        opts.ffmpegSrc = readVal();
        break;
      case '--ffmpeg-wasm-src':
        opts.ffmpegWasmSrc = readVal();
        break;
      case '--extra-cflags':
        opts.extraCflags = readVal();
        break;
      case '--dry-run':
        opts.dryRun = true;
        break;
      case '--force':
        opts.force = true;
        break;
      default:
        if (raw.startsWith('-')) {
          throw new Error(`Unknown option "${raw}". Run with --help for usage.`);
        }
        opts.positional.push(raw);
        break;
    }
  }

  return opts;
}

export function formatPlanSummary(plan, writtenFiles = []) {
  const lines = [];
  lines.push(`Plan fingerprint: ${plan.fingerprint}`);
  lines.push(
    `Package: ${plan.package.name}@${plan.package.version} | scanned=${plan.inputs.scannedFileCount} files, matched=${(plan.inputs.matchedFileCount ?? plan.inputs.matchedFiles?.length ?? 0)}, callSites=${plan.inputs.callSiteCount}`,
  );
  lines.push(
    `Policies: inputCodecs=${plan.inputs.inputCodecPolicy}${plan.inputs.inputCodecs ? ` (${plan.inputs.inputCodecs.requested.join(',')})` : ''}, demuxers=${plan.inputs.demuxerPolicy}`,
  );
  lines.push('Derived components:');
  for (const cat of COMPONENT_CATEGORIES) {
    const items = plan.components[cat];
    lines.push(`  ${cat} (${items.length}): ${items.length > 0 ? items.join(', ') : '(none)'}`);
  }
  lines.push(`Configure flags: ${plan.componentFlags.length} component flags (${plan.configureFlags.length} total)`);

  if (plan.diagnostics.length > 0) {
    lines.push(`Diagnostics (${plan.summary.errorCount} error(s), ${plan.summary.warningCount} warning(s)):`);
    for (const d of plan.diagnostics) {
      const loc = d.file ? `${d.file}${d.line ? `:${d.line}:${d.column}` : ''}` : '<global>';
      lines.push(`  [${d.severity.toUpperCase()}] (${d.code}) ${loc}: ${d.message}`);
      if (d.hint) {
        lines.push(`    hint: ${d.hint}`);
      }
    }
  }

  if (writtenFiles.length > 0) {
    lines.push('Written files:');
    for (const f of writtenFiles) {
      lines.push(`  ${f}`);
    }
  }

  return lines.join('\n');
}

export function runCli(argv, io = { stdout: (s) => console.log(s), stderr: (s) => console.error(s) }) {
  const opts = parseCliArgs(argv);

  if (opts.command === 'help' || opts.help) {
    io.stdout(printHelp());
    return 0;
  }

  if (opts.command === 'version') {
    io.stdout(PKG_JSON.version);
    return 0;
  }

  if (opts.command === 'inspect-plan') {
    const targetPlan = opts.planPath || opts.positional[0];
    if (!targetPlan) {
      throw new Error('inspect-plan requires a <plan.json> path.');
    }
    const plan = loadPlanFile(targetPlan);
    if (opts.json) {
      io.stdout(JSON.stringify(plan, null, 2));
    } else {
      io.stdout(formatPlanSummary(plan));
    }
    return plan.summary?.hasErrors ? 1 : 0;
  }

  if (opts.command === 'plan') {
    if (opts.positional.length === 0) {
      throw new Error('plan requires at least one target file or directory path.');
    }
    const plan = createPlan(opts.positional, opts);
    if (plan.summary.hasErrors) {
      // Do not write partial plan/flags artifacts to disk when unresolved errors exist.
      if (opts.json) {
        io.stdout(JSON.stringify(plan, null, 2));
      } else {
        io.stderr(formatPlanSummary(plan));
      }
      return 1;
    }
    const written = writePlanArtifacts(plan, {
      planOut: opts.planOut,
      outDir: opts.outDir,
      targets: opts.positional,
      force: opts.force,
    });
    if (opts.json) {
      io.stdout(JSON.stringify(plan, null, 2));
    } else {
      io.stdout(formatPlanSummary(plan, written));
    }
    return 0;
  }

  if (opts.command === 'build') {
    const targetPlan = opts.planPath || opts.positional[0];
    if (!targetPlan) {
      throw new Error('build requires --plan <plan.json>.');
    }
    if (!opts.outDir) {
      throw new Error('build requires --out <dir>.');
    }
    const result = buildFromPlan(targetPlan, {
      outDir: opts.outDir,
      packageName: opts.packageName,
      packageVersion: opts.packageVersion,
      packageDescription: opts.packageDescription,
      runtime: opts.runtime,
      inContainer: opts.inContainer,
      dockerBin: opts.dockerBin,
      dockerImage: opts.dockerImage,
      jobs: opts.jobs,
      ffmpegSrc: opts.ffmpegSrc,
      ffmpegWasmSrc: opts.ffmpegWasmSrc,
      extraCflags: opts.extraCflags,
      dryRun: opts.dryRun,
      force: opts.force,
      quiet: opts.json,
    });

    if (opts.json) {
      io.stdout(JSON.stringify(result, null, 2));
    } else if (result.dryRun) {
      io.stdout(`Dry run (${result.runtime}): scaffolded package at ${result.outDir}`);
      io.stdout(`Package: ${result.packageJson.name}@${result.packageJson.version}`);
      io.stdout(`Build command:\n  ${result.displayCommand}`);
    } else {
      io.stdout(`Built standalone npm package at ${result.outDir}`);
      io.stdout(`Package: ${result.packageJson.name}@${result.packageJson.version}`);
      io.stdout(`Runtime: ${result.runtime}`);
      io.stdout(
        `Artifacts: ffmpeg-core.esm.js (${result.buildInfo.artifacts['ffmpeg-core.esm.js'].bytes} B), ffmpeg-core.wasm (${result.buildInfo.artifacts['ffmpeg-core.wasm'].bytes} B)`,
      );
    }
    return 0;
  }

  if (opts.command === 'generate') {
    if (opts.positional.length === 0) {
      throw new Error('generate requires at least one target file or directory path.');
    }
    if (!opts.outDir) {
      throw new Error('generate requires --out <dir>.');
    }

    const plan = createPlan(opts.positional, opts);

    if (plan.summary.hasErrors) {
      if (opts.json) {
        io.stdout(JSON.stringify({ ok: false, plan, written: [] }, null, 2));
      } else {
        io.stderr(formatPlanSummary(plan));
      }
      return 1;
    }

    const written = writePlanArtifacts(plan, {
      planOut: opts.planOut,
      outDir: opts.planOnly ? opts.outDir : null,
      targets: opts.positional,
      force: opts.force,
    });

    if (opts.planOnly) {
      if (opts.json) {
        io.stdout(JSON.stringify({ ok: true, planOnly: true, plan, written }, null, 2));
      } else {
        io.stdout(formatPlanSummary(plan, written));
      }
      return 0;
    }

    const result = buildFromPlan(plan, {
      outDir: opts.outDir,
      packageName: opts.packageName,
      packageVersion: opts.packageVersion,
      packageDescription: opts.packageDescription,
      runtime: opts.runtime,
      inContainer: opts.inContainer,
      dockerBin: opts.dockerBin,
      dockerImage: opts.dockerImage,
      jobs: opts.jobs,
      ffmpegSrc: opts.ffmpegSrc,
      ffmpegWasmSrc: opts.ffmpegWasmSrc,
      extraCflags: opts.extraCflags,
      dryRun: opts.dryRun,
      force: opts.force,
      targets: opts.positional,
      quiet: opts.json,
    });

    if (opts.json) {
      io.stdout(JSON.stringify({ ok: true, planOnly: false, plan, build: result }, null, 2));
    } else {
      io.stdout(formatPlanSummary(plan));
      if (result.dryRun) {
        io.stdout(`Dry run (${result.runtime}): scaffolded package at ${result.outDir}`);
        io.stdout(`Build command:\n  ${result.displayCommand}`);
      } else {
        io.stdout(`Built standalone npm package at ${result.outDir}`);
      }
    }
    return 0;
  }

  throw new Error(`Unhandled command "${opts.command}".`);
}
