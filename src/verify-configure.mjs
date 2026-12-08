#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Built-in FFmpeg audio/video buffer filters are unconditionally emitted into
// libavfilter/filter_list.c when CONFIG_AVFILTER=1 rather than config_components.h.
const BUILTIN_BUFFER_FILTERS = Object.freeze({
  abuffer: 'asrc_abuffer',
  abuffersink: 'asink_abuffer',
  buffer: 'vsrc_buffer',
  buffersink: 'vsink_buffer',
});

const FLAG_RE = /^--enable-(protocol|demuxer|muxer|encoder|decoder|parser|filter)=([a-z0-9_*]+)$/;
const DEFINE_RE = /^\s*#define\s+(CONFIG_[A-Z0-9_]+)\s+([01])\b/gm;

export function parseConfigHeaderDefines(headerText) {
  const defines = new Map();
  DEFINE_RE.lastIndex = 0;
  let match;
  while ((match = DEFINE_RE.exec(headerText)) !== null) {
    defines.set(match[1], Number(match[2]));
  }
  return defines;
}

export function loadFfmpegConfigDefines(buildDir) {
  const absDir = path.resolve(buildDir);
  const candidates = [
    path.join(absDir, 'config.h'),
    path.join(absDir, 'config_components.h'),
  ];

  const existing = candidates.filter((file) => fs.existsSync(file));
  if (existing.length === 0) {
    throw new Error(
      `Neither config_components.h nor config.h was found in "${absDir}". Did FFmpeg ./configure succeed?`,
    );
  }

  const defines = new Map();
  for (const file of existing) {
    const content = fs.readFileSync(file, 'utf8');
    for (const [key, val] of parseConfigHeaderDefines(content)) {
      defines.set(key, val);
    }
  }

  const filterListPath = path.join(absDir, 'libavfilter', 'filter_list.c');
  const filterListText = fs.existsSync(filterListPath)
    ? fs.readFileSync(filterListPath, 'utf8')
    : null;

  return {
    buildDir: absDir,
    headers: existing,
    defines,
    filterListText,
  };
}

export function parseComponentFlags(flags) {
  const entries = [];
  for (const raw of flags) {
    const flag = String(raw || '').trim();
    if (!flag) continue;
    const match = FLAG_RE.exec(flag);
    if (!match) continue;
    entries.push({
      flag,
      type: match[1],
      name: match[2],
    });
  }
  return entries;
}

export function verifyConfiguredComponents(buildDir, flags) {
  const { headers, defines, filterListText } = loadFfmpegConfigDefines(buildDir);
  const requested = parseComponentFlags(flags);
  const verified = [];
  const failures = [];

  for (const entry of requested) {
    const upperType = entry.type.toUpperCase();
    const upperName = entry.name.toUpperCase();

    // Handle FFmpeg built-in buffer source/sink filters (e.g. abuffer, abuffersink).
    if (
      entry.type === 'filter' &&
      Object.prototype.hasOwnProperty.call(BUILTIN_BUFFER_FILTERS, entry.name)
    ) {
      const macro = `CONFIG_${upperName}_FILTER`;
      if (defines.get(macro) === 1) {
        verified.push({ ...entry, macro, via: 'header' });
        continue;
      }
      const expectedSym = `ff_${BUILTIN_BUFFER_FILTERS[entry.name]}`;
      const avfilterEnabled = defines.get('CONFIG_AVFILTER') === 1;
      const inFilterList =
        filterListText === null ? true : filterListText.includes(`&${expectedSym}`);
      if (avfilterEnabled && inFilterList) {
        verified.push({ ...entry, macro: 'CONFIG_AVFILTER', symbol: expectedSym, via: 'builtin-filter-list' });
      } else {
        failures.push({
          ...entry,
          macro,
          reason: !avfilterEnabled
            ? 'CONFIG_AVFILTER is not enabled (required for built-in buffer filter)'
            : `Expected &${expectedSym} in libavfilter/filter_list.c`,
        });
      }
      continue;
    }

    // Handle wildcard flags (e.g. --enable-decoder=pcm_*, --enable-decoder=adpcm_*).
    if (entry.name.includes('*')) {
      const pattern = upperName
        .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '[A-Z0-9_]*');
      const re = new RegExp(`^CONFIG_${pattern}_${upperType}$`);
      const matched = [];
      for (const [key, val] of defines.entries()) {
        if (val === 1 && re.test(key)) {
          matched.push(key);
        }
      }
      if (matched.length > 0) {
        verified.push({ ...entry, matchedCount: matched.length });
      } else {
        failures.push({
          ...entry,
          macro: `CONFIG_${upperName}_${upperType}`,
          reason: `No enabled macros matched ${re.source} in config_components.h/config.h`,
        });
      }
      continue;
    }

    const macro = `CONFIG_${upperName}_${upperType}`;
    const value = defines.get(macro);
    if (value === 1) {
      verified.push({ ...entry, macro });
    } else if (value === 0) {
      failures.push({
        ...entry,
        macro,
        reason: `${macro} is 0 (disabled by FFmpeg configure; likely unmet dependency or excluded feature)`,
      });
    } else {
      failures.push({
        ...entry,
        macro,
        reason: `${macro} not found in config_components.h/config.h (unknown or unavailable component in FFmpeg)`,
      });
    }
  }

  return {
    ok: failures.length === 0,
    headers,
    checkedCount: requested.length,
    verifiedCount: verified.length,
    failures,
  };
}

function main(argv) {
  const args = argv.slice(2);
  if (args.length < 2 || args.includes('-h') || args.includes('--help')) {
    console.error('Usage: node src/verify-configure.mjs <ffmpeg-build-dir> <--enable-...> [...]');
    return 1;
  }

  const buildDir = args[0];
  const flags = args.slice(1);
  const result = verifyConfiguredComponents(buildDir, flags);

  if (!result.ok) {
    console.error(
      `Error: FFmpeg configure verification failed (${result.failures.length} of ${result.checkedCount} requested component(s) not enabled):`,
    );
    for (const f of result.failures) {
      console.error(`  - ${f.type}:${f.name} (${f.flag}): ${f.reason}`);
    }
    return 1;
  }

  console.log(
    `==> Verified all ${result.verifiedCount} requested FFmpeg component(s) are enabled in configure headers.`,
  );
  return 0;
}

const isDirectRun =
  process.argv[1] &&
  fs.existsSync(process.argv[1]) &&
  fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  try {
    process.exitCode = main(process.argv);
  } catch (error) {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  }
}
