import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { COMPONENT_CATEGORIES, TOOLCHAIN } from './catalog.mjs';
import {
  assertSafeOutDir,
  formatConfigureFlagsFile,
  validatePackageName,
  validatePlan,
} from './planner.mjs';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const GENERATOR_REPO_ROOT = path.resolve(MODULE_DIR, '..');

function commandExists(cmd) {
  const result = spawnSync('sh', ['-c', 'command -v "$1" >/dev/null 2>&1', 'lookup', cmd], {
    stdio: 'ignore',
  });
  return result.status === 0;
}

export function detectBuildRuntime(requested = 'auto') {
  const mode = String(requested || 'auto').trim().toLowerCase();
  if (mode === 'local' || mode === 'docker') {
    return mode;
  }
  if (mode !== 'auto') {
    throw new Error(`Invalid --runtime "${requested}". Expected one of: auto, docker, local.`);
  }
  if (commandExists('emcc') || fs.existsSync('/emsdk/emsdk_env.sh')) {
    return 'local';
  }
  return 'docker';
}

export function loadPlanFile(planPath) {
  const abs = path.resolve(planPath);
  if (!fs.existsSync(abs)) {
    throw new Error(`Plan file not found: ${planPath}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(abs, 'utf8'));
  } catch (err) {
    throw new Error(`Failed to parse plan JSON "${planPath}": ${err.message}`);
  }
  return validatePlan(parsed);
}

function buildGeneratedPackageJson(plan, overrides = {}) {
  const pkgName = validatePackageName(overrides.packageName || plan.package?.name || 'ffmpeg-audio-wasm-custom');
  const pkgVersion = String(overrides.packageVersion || plan.package?.version || '0.1.0').trim();
  const description =
    overrides.packageDescription ||
    plan.package?.description ||
    `Custom audio-only FFmpeg WebAssembly core generated for ${pkgName}`;

  return {
    name: pkgName,
    version: pkgVersion,
    description,
    license: 'LGPL-2.1-or-later',
    type: 'module',
    main: './dist/ffmpeg-core.esm.js',
    sideEffects: false,
    exports: {
      '.': './dist/ffmpeg-core.esm.js',
      './ffmpeg-core.js': './dist/ffmpeg-core.esm.js',
      './ffmpeg-core.esm.js': './dist/ffmpeg-core.esm.js',
      './ffmpeg-core.wasm': './dist/ffmpeg-core.wasm',
      './plan.json': './plan.json',
      './convert-worker.js': './example/convert-worker.js',
    },
    files: [
      'dist',
      'example',
      'licenses',
      'plan.json',
      'configure-flags.txt',
      'LICENSE',
      'README.md',
    ],
    keywords: ['ffmpeg', 'webassembly', 'wasm', 'audio', 'browser'],
    ffmpegAudioWasm: {
      schemaVersion: plan.schemaVersion,
      fingerprint: plan.fingerprint,
      toolchain: plan.toolchain,
      counts: plan.summary?.counts || null,
    },
  };
}

function buildGeneratedReadme(plan, pkgJson) {
  const lines = [
    `# ${pkgJson.name}`,
    '',
    pkgJson.description,
    '',
    `- **Build fingerprint:** \`${plan.fingerprint}\``,
    `- **Input codec policy:** \`${plan.inputs?.inputCodecPolicy || 'broad'}\``,
    `- **Demuxer policy:** \`${plan.inputs?.demuxerPolicy || 'broad-default'}\``,
    `- **Emscripten image:** \`${plan.toolchain?.emsdkImage || TOOLCHAIN.emsdkImage}\``,
    `- **FFmpeg commit:** \`${plan.toolchain?.ffmpegCommit || TOOLCHAIN.ffmpegCommit}\``,
    `- **ffmpeg.wasm commit:** \`${plan.toolchain?.ffmpegWasmCommit || TOOLCHAIN.ffmpegWasmCommit}\``,
    '',
    '## Usage',
    '',
    '```js',
    `import createCore from '${pkgJson.name}';`,
    '',
    'const core = await createCore();',
    '```',
    '',
    'Serve `dist/ffmpeg-core.wasm` with MIME type `application/wasm`. Use your scanned audio command in a Web Worker. The included `example/convert-worker.js` demonstrates WAV output and requires a matching WAV-capable plan.',
    '',
    '## Included FFmpeg components',
    '',
  ];

  for (const cat of COMPONENT_CATEGORIES) {
    const items = plan.components[cat] || [];
    lines.push(`- **${cat}** (${items.length}): ${items.length > 0 ? items.map((x) => `\`${x}\``).join(', ') : '_none_'}`);
  }

  lines.push(
    '',
    '## Reproducibility',
    '',
    'The component list and configure flags are stored in `plan.json` and `configure-flags.txt`.',
    `Rebuild with Docker and the matching generator: \`npx @subcontroller/ffmpeg-audio-wasm@${plan.generator.version} build --plan ./plan.json --out ./rebuilt-core\`.`,
    '',
    '## License',
    '',
    'Distributed under LGPL-2.1-or-later. See `LICENSE` and `licenses/NOTICE.txt` for upstream notices.',
    '',
  );

  return lines.join('\n');
}

function copyDirectoryRecursive(srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyDirectoryRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

export function scaffoldStandalonePackage(plan, outDir, overrides = {}) {
  const absOut = assertSafeOutDir(outDir, {
    targets: overrides.targets || [],
    force: Boolean(overrides.force),
  });
  const distDir = path.join(absOut, 'dist');
  const exampleDir = path.join(absOut, 'example');
  const licensesDir = path.join(absOut, 'licenses');

  fs.mkdirSync(distDir, { recursive: true });
  fs.mkdirSync(exampleDir, { recursive: true });

  const pkgJson = buildGeneratedPackageJson(plan, overrides);
  const planOutPath = path.join(absOut, 'plan.json');
  const flagsOutPath = path.join(absOut, 'configure-flags.txt');

  const portablePlan = {
    ...plan,
    inputs: {inputCodecPolicy: plan.inputs.inputCodecPolicy, inputCodecs: plan.inputs.inputCodecs, demuxerPolicy: plan.inputs.demuxerPolicy,
      matchedFileCount: plan.inputs.matchedFileCount ?? plan.inputs.matchedFiles?.length ?? 0,
      scannedFileCount: plan.inputs.scannedFileCount, callSiteCount: plan.inputs.callSiteCount},
    callSites: [],
    diagnostics: [],
  };
  fs.writeFileSync(planOutPath, `${JSON.stringify(portablePlan, null, 2)}\n`, 'utf8');
  fs.writeFileSync(flagsOutPath, formatConfigureFlagsFile(plan), 'utf8');
  fs.writeFileSync(path.join(absOut, 'package.json'), `${JSON.stringify(pkgJson, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(absOut, 'README.md'), buildGeneratedReadme(plan, pkgJson), 'utf8');

  // Copy LGPL license files and worker example from generator repo
  const srcLicense = path.join(GENERATOR_REPO_ROOT, 'LICENSE');
  if (fs.existsSync(srcLicense)) {
    fs.copyFileSync(srcLicense, path.join(absOut, 'LICENSE'));
  }
  const srcLicensesDir = path.join(GENERATOR_REPO_ROOT, 'licenses');
  if (fs.existsSync(srcLicensesDir)) {
    copyDirectoryRecursive(srcLicensesDir, licensesDir);
  }
  const srcWorker = path.join(GENERATOR_REPO_ROOT, 'example', 'convert-worker.js');
  if (fs.existsSync(srcWorker)) {
    fs.copyFileSync(srcWorker, path.join(exampleDir, 'convert-worker.js'));
  }

  return {
    outDir: absOut,
    distDir,
    planPath: planOutPath,
    flagsPath: flagsOutPath,
    packageJson: pkgJson,
  };
}

export function constructBuildInvocation(plan, scaffold, options = {}) {
  const requestedRuntime = options.inContainer ? 'local' : options.runtime || 'auto';
  const runtime = detectBuildRuntime(requestedRuntime);
  const emsdkImage = options.dockerImage || TOOLCHAIN.emsdkImage;
  const platform = options.platform || plan.toolchain?.platform || TOOLCHAIN.platform;
  const extraCflags = options.extraCflags || plan.toolchain?.extraCflags || TOOLCHAIN.extraCflags;
  const jobs = options.jobs ? String(options.jobs) : null;
  const ffmpegSrc = options.ffmpegSrc ? path.resolve(options.ffmpegSrc) : null;
  const ffmpegWasmSrc = options.ffmpegWasmSrc ? path.resolve(options.ffmpegWasmSrc) : null;

  if (runtime === 'local') {
    const buildSh = path.join(GENERATOR_REPO_ROOT, 'build.sh');
    const env = {
      ...process.env,
      EXTRA_CFLAGS: extraCflags,
    };
    if (jobs) env.JOBS = jobs;
    if (ffmpegSrc) env.FFMPEG_SRC_DIR = ffmpegSrc;
    if (ffmpegWasmSrc) env.FFMPEG_WASM_SRC_DIR = ffmpegWasmSrc;

    return {
      runtime: 'local',
      command: 'bash',
      args: [buildSh, '--flags-file', scaffold.flagsPath, scaffold.distDir],
      env,
      displayCommand: `bash ${buildSh} --flags-file ${scaffold.flagsPath} ${scaffold.distDir}`,
    };
  }

  const dockerBin = options.dockerBin || 'docker';
  const dockerArgs = [
    'run',
    '--rm',
    '--platform',
    platform,
    '-v',
    `${GENERATOR_REPO_ROOT}:/generator:ro`,
    '-v',
    `${scaffold.outDir}:/out`,
    '-w',
    '/out',
    '-e',
    `EXTRA_CFLAGS=${extraCflags}`,
  ];

  if (jobs) {
    dockerArgs.push('-e', `JOBS=${jobs}`);
  }
  if (ffmpegSrc) {
    dockerArgs.push('-v', `${ffmpegSrc}:/src/ffmpeg:ro`, '-e', 'FFMPEG_SRC_DIR=/src/ffmpeg');
  }
  if (ffmpegWasmSrc) {
    dockerArgs.push(
      '-v',
      `${ffmpegWasmSrc}:/src/ffmpeg-wasm:ro`,
      '-e',
      'FFMPEG_WASM_SRC_DIR=/src/ffmpeg-wasm',
    );
  }

  dockerArgs.push(
    emsdkImage,
    'bash',
    '/generator/build.sh',
    '--flags-file',
    '/out/configure-flags.txt',
    '/out/dist',
  );

  return {
    runtime: 'docker',
    command: dockerBin,
    args: dockerArgs,
    env: process.env,
    displayCommand: [dockerBin, ...dockerArgs.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a))].join(' '),
  };
}

function sha256File(filePath) {
  const bytes = fs.readFileSync(filePath);
  return {
    bytes: bytes.length,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
  };
}

export function finalizeBuildMetadata(plan, scaffold, runtime) {
  const jsPath = path.join(scaffold.distDir, 'ffmpeg-core.esm.js');
  const wasmPath = path.join(scaffold.distDir, 'ffmpeg-core.wasm');

  if (!fs.existsSync(jsPath) || !fs.existsSync(wasmPath)) {
    throw new Error(
      `Expected compiled artifacts not found in ${scaffold.distDir} (ffmpeg-core.esm.js and ffmpeg-core.wasm).`,
    );
  }

  const jsStats = sha256File(jsPath);
  const wasmStats = sha256File(wasmPath);
  if (jsStats.bytes === 0 || wasmStats.bytes === 0) {
    throw new Error(`Compiled artifacts in ${scaffold.distDir} are empty.`);
  }

  const buildInfo = {
    schemaVersion: plan.schemaVersion,
    fingerprint: plan.fingerprint,
    runtime,
    toolchain: plan.toolchain,
    artifacts: {
      'ffmpeg-core.esm.js': jsStats,
      'ffmpeg-core.wasm': wasmStats,
    },
  };

  const buildInfoPath = path.join(scaffold.distDir, 'build-info.json');
  fs.writeFileSync(buildInfoPath, `${JSON.stringify(buildInfo, null, 2)}\n`, 'utf8');
  return buildInfo;
}

function publishStagedFiles(stage, dest) {
  if (!fs.existsSync(dest)) {
    fs.renameSync(stage, dest);
    return;
  }
  for (const entry of fs.readdirSync(stage, {withFileTypes: true})) {
    const target = path.join(dest, entry.name);
    const source = path.join(stage, entry.name);
    if (entry.isDirectory()) {
      if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) throw Error('Unexpected symlink in output: ' + target);
      publishStagedFiles(source, target);
    } else {
      fs.renameSync(source, target);
    }
  }
}

export function buildFromPlan(planInput, options = {}) {
  const plan = typeof planInput === 'string' ? loadPlanFile(planInput) : validatePlan(planInput);

  if (plan.summary?.hasErrors && !options.allowErrors) {
    const errCount = plan.summary.errorCount || 1;
    throw new Error(
      `Plan has ${errCount} unresolved error(s). Resolve diagnostics (via declarations or --allow-dynamic when planning) before building.`,
    );
  }

  if (!options.outDir) {
    throw new Error('Output directory (--out <dir>) is required for build.');
  }

  const dest = path.resolve(options.outDir);
  if (fs.existsSync(dest) && fs.lstatSync(dest).isSymbolicLink()) {
    throw new Error('Choose a real output directory.');
  }
  assertSafeOutDir(dest, {
    targets: options.targets || [],
    force: Boolean(options.force),
  });
  const parent = path.dirname(dest);
  fs.mkdirSync(parent, {recursive: true});
  const stage = fs.mkdtempSync(path.join(parent, '.ffmpeg-audio-build-'));
  try {
    const scaffold = scaffoldStandalonePackage(plan, stage, {
      packageName: options.packageName,
      packageVersion: options.packageVersion,
      packageDescription: options.packageDescription,
    });

    const invocation = constructBuildInvocation(plan, scaffold, options);

    if (options.dryRun) {
      if (fs.existsSync(path.join(dest, 'dist', 'ffmpeg-core.wasm'))) {
        throw new Error('Use a separate output directory for a dry run of an already compiled core.');
      }
      publishStagedFiles(stage, dest);
      const finalScaffold = {...scaffold, outDir: dest, distDir: path.join(dest, 'dist'), flagsPath: path.join(dest, 'configure-flags.txt')};
      const preview = constructBuildInvocation(plan, finalScaffold, options);
      return {
        dryRun: true,
        runtime: invocation.runtime,
        outDir: dest,
        planPath: path.join(dest, 'plan.json'),
        flagsPath: finalScaffold.flagsPath,
        packageJson: scaffold.packageJson,
        command: preview.command,
        args: preview.args,
        displayCommand: preview.displayCommand,
      };
    }

    if (invocation.runtime === 'docker' && !commandExists(invocation.command)) {
      throw new Error(
        `Docker binary "${invocation.command}" not found in PATH. Install Docker, run inside the Emscripten container with --runtime local, or use plan-only mode.`,
      );
    }

    execFileSync(invocation.command, invocation.args, {
      stdio: options.quiet ? 'pipe' : 'inherit',
      env: invocation.env,
    });

    const buildInfo = finalizeBuildMetadata(plan, scaffold, invocation.runtime);

    publishStagedFiles(stage, dest);
    return {
      dryRun: false,
      runtime: invocation.runtime,
      outDir: dest,
      planPath: path.join(dest, 'plan.json'),
      flagsPath: path.join(dest, 'configure-flags.txt'),
      packageJson: scaffold.packageJson,
      buildInfo,
      displayCommand: invocation.displayCommand,
    };
  } finally {
    fs.rmSync(stage, {recursive: true, force: true});
  }
}
