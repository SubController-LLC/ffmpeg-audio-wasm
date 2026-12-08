import fs from 'node:fs';
import path from 'node:path';
import {
  COMPONENT_CATEGORIES,
  CORE_AUDIO_GRAPH_FILTERS,
  EXTENSION_TO_DEMUXER,
  EXTENSION_TO_MUXER,
  KNOWN_NATIVE_AUDIO_FILTERS,
  MIME_TO_DEMUXER,
  MUXER_DEFAULT_AUDIO_ENCODER,
  UNSUPPORTED_EXTERNAL_ENCODERS,
  UNSUPPORTED_EXTERNAL_FILTERS,
  normalizeDemuxerName,
  normalizeMuxerName,
  uniquePreserveOrder,
} from './catalog.mjs';

const SOURCE_EXTENSIONS = new Set([
  '.js',
  '.mjs',
  '.cjs',
  '.jsx',
  '.ts',
  '.mts',
  '.cts',
  '.tsx',
]);

const DEFAULT_IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.turbo',
  'dist',
  'build',
  'out',
  'coverage',
  '.cache',
  '.vercel',
  '.output',
  'vendor',
  '.astro',
  '.expo',
  '__pycache__',
]);

const TEST_FILE_RE = /(?:^|\/)(?:__tests__|__mocks__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i;

const FFMPEG_VALUE_FLAGS = new Set([
  '-i',
  '-f',
  '-af',
  '-filter:a',
  '-filter_complex',
  '-filter_complex_script',
  '-filter:v',
  '-vf',
  '-c',
  '-c:a',
  '-c:v',
  '-c:s',
  '-codec',
  '-codec:a',
  '-codec:v',
  '-acodec',
  '-vcodec',
  '-scodec',
  '-ar',
  '-ac',
  '-ab',
  '-b',
  '-b:a',
  '-b:v',
  '-q',
  '-q:a',
  '-q:v',
  '-aq',
  '-ss',
  '-to',
  '-t',
  '-map',
  '-map_metadata',
  '-map_chapters',
  '-metadata',
  '-loglevel',
  '-v',
  '-threads',
  '-strict',
  '-movflags',
  '-compression_level',
  '-application',
  '-frame_duration',
  '-cutoff',
  '-channel_layout',
  '-sample_fmt',
  '-max_muxing_queue_size',
  '-fflags',
  '-flags',
  '-probesize',
  '-analyzeduration',
  '-avoid_negative_ts',
  '-disposition',
  '-profile:a',
  '-vbr',
  '-write_xing',
  '-id3v2_version',
  '-rf64',
  '-protocol_whitelist',
  '-filter_threads',
  '-filter_complex_threads',
  '-ac',
  '-af',
  '-itsoffset',
  '-stream_loop',
  '-sseof',
  '-fs',
  '-timelimit',
  '-bsf:a',
  '-absf',
  '-muxdelay',
  '-muxpreload',
]);

const FFMPEG_ZERO_ARG_FLAGS = new Set([
  '-y',
  '-n',
  '-vn',
  '-an',
  '-sn',
  '-dn',
  '-hide_banner',
  '-nostdin',
  '-stats',
  '-nostats',
  '-bitexact',
  '-shortest',
  '-re',
  '-copyts',
  '-start_at_zero',
  '-ignore_unknown',
  '-copy_unknown',
  '-accurate_seek',
  '-noaccurate_seek',
  '-seek_timestamp',
  '-benchmark',
  '-report',
  '-xerror',
]);

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'case',
  'throw',
  'typeof',
  'void',
  'delete',
  'in',
  'instanceof',
  'of',
  'await',
  'yield',
  'else',
  'do',
  'new',
]);

const REGEX_PRECEDING_PUNCTS = new Set([
  '(',
  '[',
  '{',
  ',',
  ';',
  ':',
  '?',
  '!',
  '=',
  '+=',
  '-=',
  '==',
  '===',
  '!=',
  '!==',
  '&&',
  '||',
  '??',
  '&',
  '|',
  '^',
  '~',
  '+',
  '-',
  '*',
  '%',
  '<',
  '>',
  '<=',
  '>=',
  '=>',
  '...',
]);

export function createEmptyComponentMap() {
  const map = {};
  for (const cat of COMPONENT_CATEGORIES) {
    map[cat] = [];
  }
  return map;
}

function addUnique(list, value) {
  if (value && !list.includes(value)) {
    list.push(value);
  }
}

export function globToRegExp(pattern) {
  const normalized = pattern.replace(/\\/g, '/').replace(/^\.\//, '');
  let re = '^';
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') {
      re += '[^/]';
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
  }
  re += '$';
  return new RegExp(re);
}

function isSourceFile(filePath) {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.d.ts') || lower.endsWith('.d.mts') || lower.endsWith('.d.cts')) {
    return false;
  }
  return SOURCE_EXTENSIONS.has(path.extname(lower));
}

export function collectSourceFiles(targets, options = {}) {
  const includePatterns = (options.include || []).map(globToRegExp);
  const excludePatterns = (options.exclude || []).map(globToRegExp);
  const includeTests = Boolean(options.includeTests);
  const seen = new Set();
  const files = [];

  for (const rawTarget of targets) {
    const absTarget = path.resolve(rawTarget);
    if (!fs.existsSync(absTarget)) {
      throw new Error(`Target path does not exist: ${rawTarget}`);
    }
    const stat = fs.statSync(absTarget);
    if (stat.isFile()) {
      if (!seen.has(absTarget)) {
        seen.add(absTarget);
        const rel = path.basename(absTarget);
        files.push({
          absolutePath: absTarget,
          relativePath: rel,
          targetRoot: path.dirname(absTarget),
        });
      }
      continue;
    }

    if (!stat.isDirectory()) {
      continue;
    }

    const walk = (dir) => {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const fullPath = path.join(dir, entry.name);
        const relPath = path.relative(absTarget, fullPath).replace(/\\/g, '/');

        if (entry.isDirectory()) {
          if (DEFAULT_IGNORED_DIRS.has(entry.name) || entry.name.startsWith('.ffmpeg-audio-build-')) continue;
          if (options.outputDir && fullPath === path.resolve(options.outputDir)) continue;
          if (!includeTests && (entry.name === '__tests__' || entry.name === '__mocks__')) {
            continue;
          }
          if (excludePatterns.some((re) => re.test(relPath) || re.test(`${relPath}/`))) {
            continue;
          }
          walk(fullPath);
          continue;
        }

        if (!entry.isFile() || !isSourceFile(entry.name)) continue;
        if (!includeTests && TEST_FILE_RE.test(relPath)) continue;
        if (includePatterns.length > 0 && !includePatterns.some((re) => re.test(relPath))) {
          continue;
        }
        if (excludePatterns.some((re) => re.test(relPath))) continue;
        if (!seen.has(fullPath)) {
          seen.add(fullPath);
          files.push({
            absolutePath: fullPath,
            relativePath: targets.length > 1 ? path.join(path.basename(absTarget), relPath).replace(/\\/g, '/') : relPath,
            targetRoot: absTarget,
          });
        }
      }
    };

    walk(absTarget);
  }

  files.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  return files;
}

export function buildLineIndex(sourceText) {
  const starts = [0];
  for (let i = 0; i < sourceText.length; i++) {
    if (sourceText.charCodeAt(i) === 10) {
      starts.push(i + 1);
    }
  }
  return starts;
}

export function offsetToLineCol(lineStarts, offset) {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lineStarts[mid] <= offset) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const lineIdx = Math.max(0, lo - 1);
  return {
    line: lineIdx + 1,
    column: offset - lineStarts[lineIdx] + 1,
  };
}

function unescapeStringLiteral(raw) {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[++i];
      if (next === 'n') out += '\n';
      else if (next === 'r') out += '\r';
      else if (next === 't') out += '\t';
      else if (next === '\\') out += '\\';
      else if (next === "'" || next === '"' || next === '`') out += next;
      else if (next === '\n') {
        // line continuation
      } else {
        out += next;
      }
    } else {
      out += ch;
    }
  }
  return out;
}

function readTemplateLiteral(text, startIdx) {
  const quasis = [];
  const expressions = [];
  let current = '';
  let i = startIdx + 1;

  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) {
      current += ch + text[i + 1];
      i += 2;
      continue;
    }
    if (ch === '`') {
      quasis.push(unescapeStringLiteral(current));
      return {
        type: 'template',
        quasis,
        expressions,
        start: startIdx,
        end: i + 1,
        raw: text.slice(startIdx, i + 1),
      };
    }
    if (ch === '$' && text[i + 1] === '{') {
      quasis.push(unescapeStringLiteral(current));
      current = '';
      i += 2;
      const exprStart = i;
      let depth = 1;
      let quote = null;
      while (i < text.length && depth > 0) {
        const c = text[i];
        if (quote) {
          if (c === '\\') {
            i += 2;
            continue;
          }
          if (c === quote) {
            quote = null;
          }
          i++;
          continue;
        }
        if (c === "'" || c === '"') {
          quote = c;
          i++;
          continue;
        }
        if (c === '`') {
          const nested = readTemplateLiteral(text, i);
          i = nested.end;
          continue;
        }
        if (c === '/' && text[i + 1] === '/') {
          while (i < text.length && text[i] !== '\n') i++;
          continue;
        }
        if (c === '/' && text[i + 1] === '*') {
          i += 2;
          while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
          i += 2;
          continue;
        }
        if (c === '{') depth++;
        else if (c === '}') {
          depth--;
          if (depth === 0) break;
        }
        i++;
      }
      expressions.push({
        raw: text.slice(exprStart, i),
        start: exprStart,
        end: i,
      });
      if (i < text.length && text[i] === '}') i++;
      continue;
    }
    current += ch;
    i++;
  }

  quasis.push(unescapeStringLiteral(current));
  return {
    type: 'template',
    quasis,
    expressions,
    start: startIdx,
    end: i,
    raw: text.slice(startIdx, i),
  };
}

export function tokenizeJs(text) {
  const tokens = [];
  let i = 0;
  const len = text.length;

  const canStartRegex = () => {
    if (tokens.length === 0) return true;
    const prev = tokens[tokens.length - 1];
    if (prev.type === 'punct') return REGEX_PRECEDING_PUNCTS.has(prev.value);
    if (prev.type === 'ident') return REGEX_PRECEDING_KEYWORDS.has(prev.value);
    return false;
  };

  while (i < len) {
    const ch = text[i];

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v') {
      i++;
      continue;
    }

    // Shebang
    if (i === 0 && ch === '#' && text[1] === '!') {
      while (i < len && text[i] !== '\n') i++;
      continue;
    }

    // Line comment
    if (ch === '/' && text[i + 1] === '/') {
      i += 2;
      while (i < len && text[i] !== '\n') i++;
      continue;
    }

    // Block comment
    if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < len && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i = Math.min(len, i + 2);
      continue;
    }

    // String literal
    if (ch === "'" || ch === '"') {
      const quote = ch;
      const start = i++;
      let body = '';
      while (i < len) {
        const c = text[i];
        if (c === '\\' && i + 1 < len) {
          body += c + text[i + 1];
          i += 2;
          continue;
        }
        if (c === quote) {
          i++;
          break;
        }
        if (c === '\n') {
          // Unterminated string recovery
          break;
        }
        body += c;
        i++;
      }
      tokens.push({
        type: 'string',
        value: unescapeStringLiteral(body),
        start,
        end: i,
        raw: text.slice(start, i),
      });
      continue;
    }

    // Template literal
    if (ch === '`') {
      const tpl = readTemplateLiteral(text, i);
      tokens.push(tpl);
      i = tpl.end;
      continue;
    }

    // Regex literal
    if (ch === '/' && canStartRegex()) {
      const start = i++;
      let inClass = false;
      while (i < len) {
        const c = text[i];
        if (c === '\\' && i + 1 < len) {
          i += 2;
          continue;
        }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) {
          i++;
          while (i < len && /[a-z]/i.test(text[i])) i++;
          break;
        } else if (c === '\n') {
          break;
        }
        i++;
      }
      tokens.push({
        type: 'regex',
        value: text.slice(start, i),
        start,
        end: i,
        raw: text.slice(start, i),
      });
      continue;
    }

    // Number
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(text[i + 1] || ''))) {
      const start = i++;
      while (i < len && /[0-9a-zA-Z_.]/.test(text[i])) i++;
      const raw = text.slice(start, i);
      tokens.push({ type: 'number', value: raw, start, end: i, raw });
      continue;
    }

    // Identifier / keyword
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i++;
      while (i < len && /[A-Za-z0-9_$]/.test(text[i])) i++;
      const raw = text.slice(start, i);
      tokens.push({ type: 'ident', value: raw, start, end: i, raw });
      continue;
    }

    // Multi-char punctuators
    const three = text.slice(i, i + 3);
    if (three === '...' || three === '===' || three === '!==') {
      tokens.push({ type: 'punct', value: three, start: i, end: i + 3, raw: three });
      i += 3;
      continue;
    }
    const two = text.slice(i, i + 2);
    if (
      two === '=>' ||
      two === '?.' ||
      two === '??' ||
      two === '&&' ||
      two === '||' ||
      two === '==' ||
      two === '!=' ||
      two === '<=' ||
      two === '>=' ||
      two === '+=' ||
      two === '-='
    ) {
      tokens.push({ type: 'punct', value: two, start: i, end: i + 2, raw: two });
      i += 2;
      continue;
    }

    tokens.push({ type: 'punct', value: ch, start: i, end: i + 1, raw: ch });
    i++;
  }

  return tokens;
}

function findMatchingClose(tokens, openIdx, openVal, closeVal) {
  let depth = 0;
  for (let i = openIdx; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'punct' && t.value === openVal) depth++;
    else if (t.type === 'punct' && t.value === closeVal) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitTokensTopLevel(tokens, startIdx, endIdx, delimiter = ',') {
  const slices = [];
  let segStart = startIdx;
  let p = 0;
  let b = 0;
  let c = 0;

  for (let i = startIdx; i < endIdx; i++) {
    const t = tokens[i];
    if (t.type === 'punct') {
      if (t.value === '(') p++;
      else if (t.value === ')') p = Math.max(0, p - 1);
      else if (t.value === '[') b++;
      else if (t.value === ']') b = Math.max(0, b - 1);
      else if (t.value === '{') c++;
      else if (t.value === '}') c = Math.max(0, c - 1);
      else if (t.value === delimiter && p === 0 && b === 0 && c === 0) {
        if (i > segStart) slices.push(tokens.slice(segStart, i));
        segStart = i + 1;
      }
    }
  }
  if (endIdx > segStart) {
    slices.push(tokens.slice(segStart, endIdx));
  }
  return slices;
}

function tokensToRaw(tokens, sourceText) {
  if (!tokens || tokens.length === 0) return '';
  return sourceText.slice(tokens[0].start, tokens[tokens.length - 1].end).trim();
}

function stripOuterParensAndTypeAssertions(tokens) {
  let slice = tokens;
  let changed = true;
  while (changed && slice.length > 0) {
    changed = false;
    // Strip outer parentheses (expr)
    if (
      slice[0].type === 'punct' &&
      slice[0].value === '(' &&
      findMatchingClose(slice, 0, '(', ')') === slice.length - 1
    ) {
      slice = slice.slice(1, -1);
      changed = true;
      continue;
    }
    // Strip trailing `as const` / `as string` / `as string[]` / `satisfies ...`
    for (let i = slice.length - 1; i >= 1; i--) {
      const t = slice[i];
      if (t.type === 'ident' && (t.value === 'as' || t.value === 'satisfies')) {
        // Check top-level depth up to i
        let p = 0;
        let b = 0;
        let c = 0;
        for (let j = 0; j < i; j++) {
          const x = slice[j];
          if (x.type === 'punct') {
            if (x.value === '(') p++;
            else if (x.value === ')') p--;
            else if (x.value === '[') b++;
            else if (x.value === ']') b--;
            else if (x.value === '{') c++;
            else if (x.value === '}') c--;
          }
        }
        if (p === 0 && b === 0 && c === 0) {
          slice = slice.slice(0, i);
          changed = true;
          break;
        }
      }
    }
    // Strip trailing non-null assertion `!`
    if (slice.length > 1 && slice[slice.length - 1].type === 'punct' && slice[slice.length - 1].value === '!') {
      slice = slice.slice(0, -1);
      changed = true;
    }
  }
  return slice;
}

function makeStringVal(values, dynamic = false, raw = '', start = 0) {
  return {
    kind: 'string',
    values: uniquePreserveOrder(values.map((v) => String(v))),
    dynamic,
    raw,
    start,
  };
}

function makeArrayVal(elements, dynamic = false, raw = '', start = 0) {
  return {
    kind: 'array',
    elements,
    dynamic,
    raw,
    start,
  };
}

function makeObjectVal(entries, dynamic = false, raw = '', start = 0) {
  return {
    kind: 'object',
    entries,
    dynamic,
    raw,
    start,
  };
}

function makeDynamicVal(raw, start = 0) {
  return {
    kind: 'string',
    values: [],
    dynamic: true,
    raw,
    start,
  };
}

function mergeStaticValues(a, b) {
  if (!a) return b;
  if (!b) return a;
  if (a.kind === 'array' && b.kind === 'array') {
    return makeArrayVal([...a.elements, ...b.elements], a.dynamic || b.dynamic, a.raw || b.raw, a.start);
  }
  if (a.kind === 'object' && b.kind === 'object') {
    const merged = new Map(a.entries);
    for (const [k, v] of b.entries) {
      merged.set(k, mergeStaticValues(merged.get(k), v));
    }
    return makeObjectVal(merged, a.dynamic || b.dynamic, a.raw || b.raw, a.start);
  }
  const aVals = a.kind === 'string' ? a.values : [];
  const bVals = b.kind === 'string' ? b.values : [];
  return makeStringVal([...aVals, ...bVals], a.dynamic || b.dynamic, a.raw || b.raw, a.start);
}

function findTopLevelOperator(tokens, opValues) {
  let p = 0;
  let b = 0;
  let c = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'punct') {
      if (t.value === '(') p++;
      else if (t.value === ')') p = Math.max(0, p - 1);
      else if (t.value === '[') b++;
      else if (t.value === ']') b = Math.max(0, b - 1);
      else if (t.value === '{') c++;
      else if (t.value === '}') c = Math.max(0, c - 1);
      else if (p === 0 && b === 0 && c === 0 && opValues.includes(t.value)) {
        return i;
      }
    }
  }
  return -1;
}

function findTopLevelTernary(tokens) {
  let p = 0;
  let b = 0;
  let c = 0;
  let qIdx = -1;
  let qDepth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'punct') {
      if (t.value === '(') p++;
      else if (t.value === ')') p = Math.max(0, p - 1);
      else if (t.value === '[') b++;
      else if (t.value === ']') b = Math.max(0, b - 1);
      else if (t.value === '{') c++;
      else if (t.value === '}') c = Math.max(0, c - 1);
      else if (p === 0 && b === 0 && c === 0) {
        if (t.value === '?') {
          if (qIdx === -1) qIdx = i;
          qDepth++;
        } else if (t.value === ':' && qDepth > 0) {
          qDepth--;
          if (qDepth === 0) {
            return { qIdx, colonIdx: i };
          }
        }
      }
    }
  }
  return null;
}

function combineTemplate(tplToken, ctx, depth) {
  let combinations = [''];
  for (let i = 0; i < tplToken.quasis.length; i++) {
    const quasi = tplToken.quasis[i];
    combinations = combinations.map((prefix) => prefix + quasi);
    if (i < tplToken.expressions.length) {
      const exprObj = tplToken.expressions[i];
      const exprTokens = tokenizeJs(exprObj.raw);
      const val = evaluateExpr(exprTokens, exprObj.raw, ctx, depth + 1);
      let pieces;
      if (val.kind === 'string' && val.values.length > 0 && !val.dynamic) {
        pieces = val.values.slice(0, 12);
      } else if (val.kind === 'string' && val.values.length > 0 && val.dynamic) {
        pieces = [...val.values.slice(0, 8), '<dynamic>'];
      } else {
        pieces = ['<dynamic>'];
      }
      const next = [];
      for (const prefix of combinations) {
        for (const piece of pieces) {
          next.push(prefix + piece);
          if (next.length >= 24) break;
        }
        if (next.length >= 24) break;
      }
      combinations = next;
    }
  }
  return makeStringVal(combinations, false, tplToken.raw, tplToken.start);
}

function evaluateArrayTokens(tokens, openIdx, closeIdx, sourceText, ctx, depth) {
  const slices = splitTokensTopLevel(tokens, openIdx + 1, closeIdx, ',');
  const elements = [];
  let dynamic = false;

  for (const slice of slices) {
    if (slice.length === 0) continue;
    if (slice[0].type === 'punct' && slice[0].value === '...') {
      const spreadVal = evaluateExpr(slice.slice(1), sourceText, ctx, depth + 1);
      if (spreadVal.kind === 'array') {
        for (const el of spreadVal.elements) elements.push(el);
        if (spreadVal.dynamic) dynamic = true;
      } else if (spreadVal.kind === 'string' && spreadVal.values.length > 0 && !spreadVal.dynamic) {
        elements.push(spreadVal);
      } else {
        dynamic = true;
        elements.push(makeDynamicVal(tokensToRaw(slice, sourceText), slice[0].start));
      }
    } else {
      elements.push(evaluateExpr(slice, sourceText, ctx, depth + 1));
    }
  }

  return makeArrayVal(
    elements,
    dynamic,
    sourceText.slice(tokens[openIdx].start, tokens[closeIdx].end),
    tokens[openIdx].start,
  );
}

function evaluateObjectTokens(tokens, openIdx, closeIdx, sourceText, ctx, depth) {
  const slices = splitTokensTopLevel(tokens, openIdx + 1, closeIdx, ',');
  const entries = new Map();
  let dynamic = false;

  for (const slice of slices) {
    if (slice.length === 0) continue;
    if (slice[0].type === 'punct' && slice[0].value === '...') {
      const spreadVal = evaluateExpr(slice.slice(1), sourceText, ctx, depth + 1);
      if (spreadVal.kind === 'object') {
        for (const [k, v] of spreadVal.entries) entries.set(k, v);
        if (spreadVal.dynamic) dynamic = true;
      } else {
        dynamic = true;
      }
      continue;
    }
    const colonIdx = findTopLevelOperator(slice, [':']);
    if (colonIdx === -1) {
      // Shorthand property { foo }
      if (slice.length === 1 && slice[0].type === 'ident') {
        const key = slice[0].value;
        entries.set(key, evaluateExpr(slice, sourceText, ctx, depth + 1));
      }
      continue;
    }
    const keySlice = slice.slice(0, colonIdx);
    const valSlice = slice.slice(colonIdx + 1);
    let keyName = null;
    if (keySlice.length === 1 && (keySlice[0].type === 'ident' || keySlice[0].type === 'string' || keySlice[0].type === 'number')) {
      keyName = String(keySlice[0].value);
    } else {
      dynamic = true;
      continue;
    }
    entries.set(keyName, evaluateExpr(valSlice, sourceText, ctx, depth + 1));
  }

  return makeObjectVal(
    entries,
    dynamic,
    sourceText.slice(tokens[openIdx].start, tokens[closeIdx].end),
    tokens[openIdx].start,
  );
}

function joinArrayStaticValue(arrVal, sep, raw, start) {
  if (arrVal.kind !== 'array') {
    return makeDynamicVal(raw, start);
  }
  const parts = [];
  let hasDynamic = arrVal.dynamic;
  for (const el of arrVal.elements) {
    if (el.kind === 'string' && el.values.length > 0) {
      // Include all candidate values joined by separator so filter parser sees every branch!
      parts.push(el.values.join(sep));
      if (el.dynamic) hasDynamic = true;
    } else if (el.kind === 'array') {
      const sub = joinArrayStaticValue(el, sep, el.raw, el.start);
      if (sub.values.length > 0) parts.push(sub.values[0]);
      if (sub.dynamic) hasDynamic = true;
    } else {
      hasDynamic = true;
      parts.push('<dynamic>');
    }
  }
  return makeStringVal(parts.length > 0 ? [parts.join(sep)] : [], hasDynamic, raw, start);
}

function evaluateExpr(rawTokens, sourceText, ctx, depth = 0) {
  if (!rawTokens || rawTokens.length === 0) {
    return makeDynamicVal('', 0);
  }
  if (depth > 14) {
    return makeDynamicVal(tokensToRaw(rawTokens, sourceText), rawTokens[0].start);
  }

  const tokens = stripOuterParensAndTypeAssertions(rawTokens);
  if (tokens.length === 0) return makeDynamicVal('', 0);
  const start = tokens[0].start;
  const raw = tokensToRaw(tokens, sourceText);

  // Single token literals / identifiers
  if (tokens.length === 1) {
    const t = tokens[0];
    if (t.type === 'string') return makeStringVal([t.value], false, raw, start);
    if (t.type === 'number') return makeStringVal([t.value], false, raw, start);
    if (t.type === 'template') return combineTemplate(t, ctx, depth);
    if (t.type === 'ident') {
      if (t.value === 'undefined' || t.value === 'null' || t.value === 'true' || t.value === 'false') {
        return makeStringVal([t.value], false, raw, start);
      }
      const resolved = ctx.lookupBinding ? ctx.lookupBinding(t.value, t.start) : ctx.bindings.get(t.value);
      if (resolved) {
        return resolved;
      }
      return makeDynamicVal(raw, start);
    }
    return makeDynamicVal(raw, start);
  }

  // Ternary expression: cond ? a : b
  const ternary = findTopLevelTernary(tokens);
  if (ternary) {
    const leftVal = evaluateExpr(tokens.slice(ternary.qIdx + 1, ternary.colonIdx), sourceText, ctx, depth + 1);
    const rightVal = evaluateExpr(tokens.slice(ternary.colonIdx + 1), sourceText, ctx, depth + 1);
    return mergeStaticValues(leftVal, rightVal);
  }

  // Fallback operators: a ?? b or a || b
  const fallbackIdx = findTopLevelOperator(tokens, ['??', '||']);
  if (fallbackIdx !== -1) {
    const leftVal = evaluateExpr(tokens.slice(0, fallbackIdx), sourceText, ctx, depth + 1);
    const rightVal = evaluateExpr(tokens.slice(fallbackIdx + 1), sourceText, ctx, depth + 1);
    return mergeStaticValues(leftVal, rightVal);
  }

  // String concatenation with +
  const plusIdx = findTopLevelOperator(tokens, ['+']);
  if (plusIdx !== -1) {
    const leftVal = evaluateExpr(tokens.slice(0, plusIdx), sourceText, ctx, depth + 1);
    const rightVal = evaluateExpr(tokens.slice(plusIdx + 1), sourceText, ctx, depth + 1);
    const leftParts = leftVal.kind === 'string' && leftVal.values.length > 0 ? leftVal.values : ['<dynamic>'];
    const rightParts = rightVal.kind === 'string' && rightVal.values.length > 0 ? rightVal.values : ['<dynamic>'];
    const combined = [];
    for (const l of leftParts.slice(0, 8)) {
      for (const r of rightParts.slice(0, 8)) {
        combined.push(l + r);
      }
    }
    return makeStringVal(combined, false, raw, start);
  }

  // Array literal [...]
  if (tokens[0].type === 'punct' && tokens[0].value === '[') {
    const closeIdx = findMatchingClose(tokens, 0, '[', ']');
    if (closeIdx === tokens.length - 1) {
      return evaluateArrayTokens(tokens, 0, closeIdx, sourceText, ctx, depth);
    }
  }

  // Object literal {...}
  if (tokens[0].type === 'punct' && tokens[0].value === '{') {
    const closeIdx = findMatchingClose(tokens, 0, '{', '}');
    if (closeIdx === tokens.length - 1) {
      return evaluateObjectTokens(tokens, 0, closeIdx, sourceText, ctx, depth);
    }
  }

  // Method calls at the end: <receiver>.<method>(<args>)
  if (tokens[tokens.length - 1].type === 'punct' && tokens[tokens.length - 1].value === ')') {
    // Find matching '(' for the final ')'
    let depthP = 0;
    let openP = -1;
    for (let i = tokens.length - 1; i >= 0; i--) {
      const t = tokens[i];
      if (t.type === 'punct' && t.value === ')') depthP++;
      else if (t.type === 'punct' && t.value === '(') {
        depthP--;
        if (depthP === 0) {
          openP = i;
          break;
        }
      }
    }

    if (openP >= 2 && tokens[openP - 1].type === 'ident' && tokens[openP - 2].type === 'punct' && (tokens[openP - 2].value === '.' || tokens[openP - 2].value === '?.')) {
      const methodName = tokens[openP - 1].value;
      const recvTokens = tokens.slice(0, openP - 2);
      const argSlices = splitTokensTopLevel(tokens, openP + 1, tokens.length - 1, ',');
      const recvVal = evaluateExpr(recvTokens, sourceText, ctx, depth + 1);

      if (methodName === 'join') {
        let sep = ',';
        if (argSlices.length > 0) {
          const sepVal = evaluateExpr(argSlices[0], sourceText, ctx, depth + 1);
          if (sepVal.kind === 'string' && sepVal.values.length === 1 && !sepVal.dynamic) {
            sep = sepVal.values[0];
          }
        }
        return joinArrayStaticValue(recvVal, sep, raw, start);
      }
      if (methodName === 'filter') {
        // e.g. [...].filter(Boolean)
        return recvVal;
      }
      if (methodName === 'concat') {
        if (recvVal.kind === 'array') {
          const elems = [...recvVal.elements];
          let dyn = recvVal.dynamic;
          for (const argSlice of argSlices) {
            const argVal = evaluateExpr(argSlice, sourceText, ctx, depth + 1);
            if (argVal.kind === 'array') {
              elems.push(...argVal.elements);
              if (argVal.dynamic) dyn = true;
            } else {
              elems.push(argVal);
              if (argVal.dynamic) dyn = true;
            }
          }
          return makeArrayVal(elems, dyn, raw, start);
        }
      }
      if (methodName === 'trim' || methodName === 'toLowerCase' || methodName === 'toUpperCase') {
        if (recvVal.kind === 'string' && recvVal.values.length > 0) {
          const mapped = recvVal.values.map((v) =>
            methodName === 'trim' ? v.trim() : methodName === 'toLowerCase' ? v.toLowerCase() : v.toUpperCase(),
          );
          return makeStringVal(mapped, recvVal.dynamic, raw, start);
        }
      }
      if (methodName === 'toString' || methodName === 'toFixed') {
        return makeDynamicVal(raw, start);
      }
    }

    // Local function call: fn(...)
    if (openP === 1 && tokens[0].type === 'ident') {
      const fnName = tokens[0].value;
      if (fnName === 'String' || fnName === 'Number') {
        if (argSlicesOrSingle(tokens, openP) !== null) {
          const inner = evaluateExpr(tokens.slice(openP + 1, tokens.length - 1), sourceText, ctx, depth + 1);
          return inner;
        }
      }
      if (ctx.functions.has(fnName) && !ctx.visitingFunctions.has(fnName)) {
        ctx.visitingFunctions.add(fnName);
        const retVal = ctx.functions.get(fnName);
        ctx.visitingFunctions.delete(fnName);
        return retVal;
      }
    }
  }

  // Member lookup: OBJ[key] or OBJ.prop
  if (tokens[tokens.length - 1].type === 'punct' && tokens[tokens.length - 1].value === ']') {
    let depthB = 0;
    let openB = -1;
    for (let i = tokens.length - 1; i >= 0; i--) {
      const t = tokens[i];
      if (t.type === 'punct' && t.value === ']') depthB++;
      else if (t.type === 'punct' && t.value === '[') {
        depthB--;
        if (depthB === 0) {
          openB = i;
          break;
        }
      }
    }
    if (openB > 0) {
      const recvVal = evaluateExpr(tokens.slice(0, openB), sourceText, ctx, depth + 1);
      const keyVal = evaluateExpr(tokens.slice(openB + 1, tokens.length - 1), sourceText, ctx, depth + 1);
      if (recvVal.kind === 'object') {
        if (keyVal.kind === 'string' && !keyVal.dynamic && keyVal.values.length > 0) {
          let acc = null;
          for (const k of keyVal.values) {
            if (recvVal.entries.has(k)) {
              acc = mergeStaticValues(acc, recvVal.entries.get(k));
            }
          }
          if (acc) return acc;
        }
        // Dynamic key into a known static object map -> union of all static map values!
        if (!recvVal.dynamic && recvVal.entries.size > 0) {
          let acc = null;
          for (const v of recvVal.entries.values()) {
            acc = mergeStaticValues(acc, v);
          }
          if (acc) return acc;
        }
      }
    }
  }

  // Dot property lookup: OBJ.prop
  if (
    tokens.length >= 3 &&
    tokens[tokens.length - 1].type === 'ident' &&
    tokens[tokens.length - 2].type === 'punct' &&
    (tokens[tokens.length - 2].value === '.' || tokens[tokens.length - 2].value === '?.')
  ) {
    const prop = tokens[tokens.length - 1].value;
    const recvVal = evaluateExpr(tokens.slice(0, tokens.length - 2), sourceText, ctx, depth + 1);
    if (recvVal.kind === 'object' && recvVal.entries.has(prop)) {
      return recvVal.entries.get(prop);
    }
  }

  return makeDynamicVal(raw, start);
}

function argSlicesOrSingle(tokens, openP) {
  return openP + 1 < tokens.length - 1 ? tokens.slice(openP + 1, tokens.length - 1) : null;
}

function findStatementEnd(tokens, startIdx) {
  let p = 0;
  let b = 0;
  let c = 0;
  for (let i = startIdx; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'punct') {
      if (t.value === '(') p++;
      else if (t.value === ')') p = Math.max(0, p - 1);
      else if (t.value === '[') b++;
      else if (t.value === ']') b = Math.max(0, b - 1);
      else if (t.value === '{') c++;
      else if (t.value === '}') {
        if (c === 0 && p === 0 && b === 0) return i;
        c--;
        if (c === 0 && p === 0 && b === 0) {
          // If closing a brace block as part of an object literal, check next token
          const next = tokens[i + 1];
          if (!next || next.value === ';') return i + 1;
        }
      } else if (t.value === ';' && p === 0 && b === 0 && c === 0) {
        return i;
      }
    } else if (
      p === 0 &&
      b === 0 &&
      c === 0 &&
      i > startIdx &&
      t.type === 'ident' &&
      (t.value === 'const' ||
        t.value === 'let' ||
        t.value === 'var' ||
        t.value === 'function' ||
        t.value === 'return' ||
        t.value === 'if' ||
        t.value === 'for' ||
        t.value === 'while' ||
        t.value === 'export' ||
        t.value === 'import' ||
        t.value === 'await')
    ) {
      // ASI boundary heuristic (only when preceded by non-operator)
      const prev = tokens[i - 1];
      const prevIsValueEnd =
        prev.type === 'string' ||
        prev.type === 'number' ||
        prev.type === 'template' ||
        prev.type === 'ident' ||
        (prev.type === 'punct' && (prev.value === ')' || prev.value === ']' || prev.value === '}'));
      if (prevIsValueEnd && prev.value !== 'return' && prev.value !== 'await' && prev.value !== 'export') {
        return i;
      }
    }
  }
  return tokens.length;
}

function skipTypeAnnotation(tokens, idx) {
  // Skip `: TypeExpr` before `=` in `const x: string[] = ...`
  if (idx >= tokens.length || tokens[idx].type !== 'punct' || tokens[idx].value !== ':') {
    return idx;
  }
  let p = 0;
  let b = 0;
  let c = 0;
  let angle = 0;
  for (let i = idx + 1; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'punct') {
      if (t.value === '(') p++;
      else if (t.value === ')') p = Math.max(0, p - 1);
      else if (t.value === '[') b++;
      else if (t.value === ']') b = Math.max(0, b - 1);
      else if (t.value === '{') c++;
      else if (t.value === '}') c = Math.max(0, c - 1);
      else if (t.value === '<') angle++;
      else if (t.value === '>') angle = Math.max(0, angle - 1);
      else if (t.value === '=' && p === 0 && b === 0 && c === 0 && angle === 0) {
        return i;
      }
      else if (t.value === ';' && p === 0 && b === 0 && c === 0) {
        return i;
      }
    }
  }
  return idx;
}

function buildBraceBlocks(tokens, sourceLength) {
  const blocks = [{ id: 0, start: 0, end: sourceLength, parent: -1 }];
  const stack = [0];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'punct' && t.value === '{') {
      const id = blocks.length;
      const parent = stack[stack.length - 1];
      blocks.push({ id, start: t.start, end: sourceLength, parent });
      stack.push(id);
    } else if (t.type === 'punct' && t.value === '}') {
      if (stack.length > 1) {
        const id = stack.pop();
        blocks[id].end = t.end;
      }
    }
  }
  return blocks;
}

function findEnclosingBlockId(blocks, offset) {
  let best = 0;
  let bestSpan = Infinity;
  for (const blk of blocks) {
    if (offset >= blk.start && offset <= blk.end) {
      const span = blk.end - blk.start;
      if (span <= bestSpan) {
        best = blk.id;
        bestSpan = span;
      }
    }
  }
  return best;
}

function buildFileContext(tokens, sourceText) {
  const blocks = buildBraceBlocks(tokens, sourceText.length);
  const scopeBindings = new Map(); // blockId -> Map<name, StaticValue>

  const getScopeMap = (blockId) => {
    let map = scopeBindings.get(blockId);
    if (!map) {
      map = new Map();
      scopeBindings.set(blockId, map);
    }
    return map;
  };

  const setScopedBinding = (name, offset, val, mergeIfExists = true) => {
    const blockId = findEnclosingBlockId(blocks, offset);
    const map = getScopeMap(blockId);
    const existing = map.get(name);
    map.set(name, mergeIfExists && existing ? mergeStaticValues(existing, val) : val);
  };

  const findDeclaredScope = (name, offset) => {
    let blkId = findEnclosingBlockId(blocks, offset);
    while (blkId !== -1) {
      const map = scopeBindings.get(blkId);
      if (map && map.has(name)) return blkId;
      blkId = blocks[blkId].parent;
    }
    return -1;
  };

  const lookupBinding = (name, offset) => {
    const blkId = findDeclaredScope(name, offset);
    if (blkId !== -1) return scopeBindings.get(blkId).get(name);
    return undefined;
  };

  const ctx = {
    bindings: getScopeMap(0),
    lookupBinding,
    functions: new Map(),
    visitingFunctions: new Set(),
    ffmpegInstances: new Set(),
    localWrappers: new Map(), // fnName -> { argIndex, bodyStart, bodyEnd, exported }
    importsFfmpeg: false,
    importedBindings: new Map(), // localName -> { source, importedName }
  };

  // Pass 1: Imports & FFmpeg references
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'ident' && t.value === 'import') {
      // Find `from '...'`
      let fromIdx = -1;
      for (let j = i + 1; j < Math.min(tokens.length, i + 40); j++) {
        if (tokens[j].type === 'ident' && tokens[j].value === 'from' && tokens[j + 1]?.type === 'string') {
          fromIdx = j;
          break;
        }
        if (tokens[j].type === 'punct' && tokens[j].value === ';') break;
      }
      if (fromIdx !== -1) {
        const spec = tokens[fromIdx + 1].value;
        if (/ffmpeg/i.test(spec)) {
          ctx.importsFfmpeg = true;
        }
        // Collect named/default imports
        for (let j = i + 1; j < fromIdx; j++) {
          const tok = tokens[j];
          if (tok.type === 'ident' && tok.value !== 'type' && tok.value !== 'as') {
            if (tokens[j + 1]?.type === 'ident' && tokens[j + 1].value === 'as' && tokens[j + 2]?.type === 'ident') {
              ctx.importedBindings.set(tokens[j + 2].value, { source: spec, importedName: tok.value });
              j += 2;
            } else {
              ctx.importedBindings.set(tok.value, { source: spec, importedName: tok.value });
            }
          }
        }
      }
    }
  }

  // Pass 2: Collect lexically scoped variable bindings, ffmpeg instances, and array mutations (.push)
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];

    // Variable declarations: const/let/var name [: Type] = expr
    if (t.type === 'ident' && (t.value === 'const' || t.value === 'let' || t.value === 'var')) {
      const nameTok = tokens[i + 1];
      if (!nameTok || nameTok.type !== 'ident') continue;
      let eqIdx = i + 2;
      if (tokens[eqIdx]?.type === 'punct' && tokens[eqIdx].value === ':') {
        eqIdx = skipTypeAnnotation(tokens, eqIdx);
      }
      if (tokens[eqIdx]?.type !== 'punct' || tokens[eqIdx].value !== '=') continue;
      const rhsStart = eqIdx + 1;
      const stmtEnd = findStatementEnd(tokens, rhsStart);
      const rhsTokens = tokens.slice(rhsStart, stmtEnd);
      const rhsRaw = tokensToRaw(rhsTokens, sourceText);

      // Detect ffmpeg instance creation
      if (
        /\bnew\s+FFmpeg\b/.test(rhsRaw) ||
        /\b(?:createFFmpegCore|createFFmpeg|createCore|loadFfmpeg|loadFFmpeg|getFfmpeg|getFFmpeg|initFfmpeg|initFFmpeg)\s*\(/.test(
          rhsRaw,
        )
      ) {
        ctx.ffmpegInstances.add(nameTok.value);
        ctx.importsFfmpeg = true;
      }

      // Skip arrow/function expressions here (handled in function pass)
      const isFnExpr =
        (rhsTokens[0]?.type === 'ident' && (rhsTokens[0].value === 'function' || rhsTokens[0].value === 'async')) ||
        rhsTokens.some((rt) => rt.type === 'punct' && rt.value === '=>');
      if (!isFnExpr && rhsTokens.length > 0) {
        const val = evaluateExpr(rhsTokens, sourceText, ctx, 0);
        setScopedBinding(nameTok.value, nameTok.start, val, true);
      }
      continue;
    }

    // Reassignments: name = expr (not == or ===)
    if (
      t.type === 'ident' &&
      tokens[i + 1]?.type === 'punct' &&
      tokens[i + 1].value === '='
    ) {
      const declaredBlk = findDeclaredScope(t.value, t.start);
      if (declaredBlk !== -1) {
        const prev = tokens[i - 1];
        if (!prev || (prev.type === 'punct' && (prev.value === ';' || prev.value === '{' || prev.value === '}' || prev.value === ')'))) {
          const rhsStart = i + 2;
          const stmtEnd = findStatementEnd(tokens, rhsStart);
          const rhsTokens = tokens.slice(rhsStart, stmtEnd);
          if (rhsTokens.length > 0) {
            const val = evaluateExpr(rhsTokens, sourceText, ctx, 0);
            const map = getScopeMap(declaredBlk);
            map.set(t.value, mergeStaticValues(map.get(t.value), val));
          }
        }
      }
      continue;
    }

    // Array push mutations: name.push(a, b, ...)
    if (
      t.type === 'ident' &&
      tokens[i + 1]?.type === 'punct' &&
      tokens[i + 1].value === '.' &&
      tokens[i + 2]?.type === 'ident' &&
      tokens[i + 2].value === 'push' &&
      tokens[i + 3]?.type === 'punct' &&
      tokens[i + 3].value === '('
    ) {
      const closeP = findMatchingClose(tokens, i + 3, '(', ')');
      if (closeP !== -1) {
        const argSlices = splitTokensTopLevel(tokens, i + 4, closeP, ',');
        const declaredBlk = findDeclaredScope(t.value, t.start);
        const targetBlk = declaredBlk !== -1 ? declaredBlk : findEnclosingBlockId(blocks, t.start);
        const map = getScopeMap(targetBlk);
        const current = map.get(t.value);
        const elements = current && current.kind === 'array' ? [...current.elements] : [];
        let dyn = current && current.kind === 'array' ? current.dynamic : false;
        for (const slice of argSlices) {
          if (slice[0]?.type === 'punct' && slice[0].value === '...') {
            const spreadVal = evaluateExpr(slice.slice(1), sourceText, ctx, 0);
            if (spreadVal.kind === 'array') {
              elements.push(...spreadVal.elements);
              if (spreadVal.dynamic) dyn = true;
            } else {
              dyn = true;
              elements.push(makeDynamicVal(tokensToRaw(slice, sourceText), slice[0].start));
            }
          } else {
            elements.push(evaluateExpr(slice, sourceText, ctx, 0));
          }
        }
        map.set(t.value, makeArrayVal(elements, dyn, t.value, t.start));
      }
    }
  }

  // Pass 3: Collect local function declarations & const arrow functions (for return values AND ffmpeg wrappers)
  const recordFunction = (fnName, paramsOpenIdx, paramsCloseIdx, bodyOpenIdx, bodyCloseIdx, exported) => {
    const paramSlices = splitTokensTopLevel(tokens, paramsOpenIdx + 1, paramsCloseIdx, ',');
    const paramNames = paramSlices.map((ps) => {
      let idx = 0;
      if (ps[idx]?.type === 'punct' && ps[idx].value === '...') idx++;
      return ps[idx]?.type === 'ident' ? ps[idx].value : null;
    });

    const bodyTokens = tokens.slice(bodyOpenIdx + 1, bodyCloseIdx);
    const bodyText = sourceText.slice(tokens[bodyOpenIdx].start, tokens[bodyCloseIdx].end);

    // Detect if this function wraps an FFmpeg call forwarding one of its parameters
    for (let pIdx = 0; pIdx < paramNames.length; pIdx++) {
      const pName = paramNames[pIdx];
      if (!pName) continue;
      const forwardRe = new RegExp(
        `\\b(?:ffmpeg|core|ffmpegCore|ff|instance|module|${[...ctx.ffmpegInstances].join('|') || 'ffmpeg'})\\s*\\??\\.\\s*(?:exec|run|callMain)\\s*\\(\\s*(?:\\.\\.\\.\\s*)?${pName}\\b`,
      );
      if (forwardRe.test(bodyText)) {
        ctx.localWrappers.set(fnName, {
          argIndex: pIdx,
          bodyStart: tokens[bodyOpenIdx].start,
          bodyEnd: tokens[bodyCloseIdx].end,
          exported,
        });
        ctx.importsFfmpeg = true;
      }
    }

    // Also inspect simple return expressions for local pure helpers (e.g. buildFilterChain)
    // Pass 2 already populated lexically scoped bindings for the function body!
    let retAcc = null;
    for (let k = 0; k < bodyTokens.length; k++) {
      if (bodyTokens[k].type === 'ident' && bodyTokens[k].value === 'return') {
        const end = findStatementEnd(bodyTokens, k + 1);
        const exprSlice = bodyTokens.slice(k + 1, end);
        if (exprSlice.length > 0) {
          const v = evaluateExpr(exprSlice, sourceText, ctx, 0);
          retAcc = mergeStaticValues(retAcc, v);
        }
      }
    }
    if (retAcc) {
      ctx.functions.set(fnName, retAcc);
    }
  };

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    // function foo(...) { ... }
    if (t.type === 'ident' && t.value === 'function' && tokens[i + 1]?.type === 'ident') {
      const fnName = tokens[i + 1].value;
      const exported =
        (tokens[i - 1]?.type === 'ident' && tokens[i - 1].value === 'export') ||
        (tokens[i - 1]?.type === 'ident' &&
          tokens[i - 1].value === 'async' &&
          tokens[i - 2]?.type === 'ident' &&
          tokens[i - 2].value === 'export');
      let pOpen = i + 2;
      // Skip generic <T>
      if (tokens[pOpen]?.type === 'punct' && tokens[pOpen].value === '<') {
        while (pOpen < tokens.length && tokens[pOpen].value !== '>') pOpen++;
        pOpen++;
      }
      if (tokens[pOpen]?.type === 'punct' && tokens[pOpen].value === '(') {
        const pClose = findMatchingClose(tokens, pOpen, '(', ')');
        if (pClose !== -1) {
          let bOpen = pClose + 1;
          while (bOpen < tokens.length && !(tokens[bOpen].type === 'punct' && tokens[bOpen].value === '{')) {
            if (tokens[bOpen].type === 'punct' && tokens[bOpen].value === ';') {
              bOpen = -1;
              break;
            }
            bOpen++;
          }
          if (bOpen !== -1 && bOpen < tokens.length) {
            const bClose = findMatchingClose(tokens, bOpen, '{', '}');
            if (bClose !== -1) {
              recordFunction(fnName, pOpen, pClose, bOpen, bClose, exported);
            }
          }
        }
      }
      continue;
    }

    // const foo = [async] (...) => { ... }  OR  const foo = useCallback([async] (...) => { ... }, [...])
    if (t.type === 'ident' && (t.value === 'const' || t.value === 'let') && tokens[i + 1]?.type === 'ident') {
      const fnName = tokens[i + 1].value;
      const exported = tokens[i - 1]?.type === 'ident' && tokens[i - 1].value === 'export';
      let eqIdx = i + 2;
      if (tokens[eqIdx]?.type === 'punct' && tokens[eqIdx].value === ':') {
        eqIdx = skipTypeAnnotation(tokens, eqIdx);
      }
      if (tokens[eqIdx]?.type !== 'punct' || tokens[eqIdx].value !== '=') continue;
      let cursor = eqIdx + 1;
      // Unwrap React useCallback(...) if present
      if (tokens[cursor]?.type === 'ident' && tokens[cursor].value === 'useCallback' && tokens[cursor + 1]?.value === '(') {
        cursor += 2;
      }
      if (tokens[cursor]?.type === 'ident' && tokens[cursor].value === 'async') cursor++;
      if (tokens[cursor]?.type === 'punct' && tokens[cursor].value === '(') {
        const pClose = findMatchingClose(tokens, cursor, '(', ')');
        if (pClose !== -1) {
          let arrowIdx = pClose + 1;
          // Skip optional return type `: Promise<...>` before `=>`
          while (arrowIdx < tokens.length && !(tokens[arrowIdx].type === 'punct' && tokens[arrowIdx].value === '=>')) {
            if (tokens[arrowIdx].type === 'punct' && (tokens[arrowIdx].value === ';' || tokens[arrowIdx].value === '{')) {
              arrowIdx = -1;
              break;
            }
            arrowIdx++;
          }
          if (arrowIdx !== -1 && tokens[arrowIdx + 1]?.type === 'punct' && tokens[arrowIdx + 1].value === '{') {
            const bOpen = arrowIdx + 1;
            const bClose = findMatchingClose(tokens, bOpen, '{', '}');
            if (bClose !== -1) {
              recordFunction(fnName, cursor, pClose, bOpen, bClose, exported);
            }
          }
        }
      }
    }
  }

  return ctx;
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
  if (current.length > 0) tokens.push(current);
  return tokens;
}

export function parseFilterGraph(filterGraph) {
  const filters = [];
  let hasDynamicFilterName = false;
  if (!filterGraph) return { filters, hasDynamicFilterName };

  // Split by top-level `;` or `,` while respecting single quotes and backslash escapes.
  const segments = [];
  let current = '';
  let inSingleQuote = false;
  for (let i = 0; i < filterGraph.length; i++) {
    const ch = filterGraph[i];
    if (ch === '\\' && i + 1 < filterGraph.length) {
      current += ch + filterGraph[++i];
      continue;
    }
    if (ch === "'") {
      inSingleQuote = !inSingleQuote;
      current += ch;
      continue;
    }
    if (!inSingleQuote && (ch === ';' || ch === ',')) {
      segments.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current) segments.push(current);

  for (const rawSeg of segments) {
    const cleaned = rawSeg
      .trim()
      .replace(/^(?:\[[^\]]+\]\s*)+/, '')
      .replace(/(?:\s*\[[^\]]+\])+$/, '')
      .trim();
    if (!cleaned) continue;

    if (cleaned.startsWith('<dynamic>')) {
      hasDynamicFilterName = true;
      continue;
    }
    // Filter name may have optional `@instance` before `=` or end of segment.
    const match = /^([a-z][a-z0-9_]*)(?:@[a-z0-9_]+)?(?:\s*=|$)/i.exec(cleaned);
    if (match) {
      addUnique(filters, match[1].toLowerCase());
    } else if (cleaned.includes('<dynamic>')) {
      hasDynamicFilterName = true;
    }
  }

  return { filters, hasDynamicFilterName };
}

function extractExtensionFromCandidate(candidate) {
  if (!candidate) return null;
  const cleaned = candidate.trim();
  if (!cleaned || cleaned === '-') return null;
  // Strip query/fragment if any, extract trailing `.ext` even when prefix has `<dynamic>`.
  const match = /\.([a-z0-9]{1,8})$/i.exec(cleaned);
  return match ? match[1].toLowerCase() : null;
}

function looksLikeFfmpegArgsArray(val) {
  if (!val || val.kind !== 'array') return false;
  for (const el of val.elements) {
    if (el.kind === 'string') {
      for (const s of el.values) {
        if (
          s === '-i' ||
          s === '-af' ||
          s === '-filter:a' ||
          s === '-filter_complex' ||
          s === '-c:a' ||
          s === '-acodec' ||
          s === '-f' ||
          s === '-ar' ||
          s === '-ac' ||
          s === '-vn' ||
          s === '-map'
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

function analyzeEvaluatedArgs(argElements, meta) {
  const components = createEmptyComponentMap();
  const diagnostics = [];
  const dynamicArgs = [];
  let hasDynamicOrGenericInput = false;

  let sawInput = false;
  let pendingInputFormat = null;
  let explicitOutputFormat = false;
  let explicitOutputEncoder = false;
  let hasDynamicOutputEncoder = false;
  let hasDynamicOutputFormat = false;
  let isStreamCopy = false;
  let hasAudioProcessing = false;
  let hasTrim = false;
  const outputMuxers = [];

  const pushDiag = (severity, code, message, expr, hint, offset) => {
    const loc = offsetToLineCol(meta.lineStarts, offset ?? meta.callOffset);
    diagnostics.push({
      severity,
      code,
      message,
      file: meta.filePath,
      line: loc.line,
      column: loc.column,
      expression: expr,
      hint,
    });
  };

  let startIdx = 0;
  if (
    argElements.length > 0 &&
    argElements[0].kind === 'string' &&
    argElements[0].values.length === 1 &&
    argElements[0].values[0] === 'ffmpeg'
  ) {
    startIdx = 1;
  }

  for (let i = startIdx; i < argElements.length; i++) {
    const el = argElements[i];

    // If an array spread itself was dynamic (unresolved element in command array)
    if (el.dynamic && el.values.length === 0 && i === startIdx && argElements.length === 1) {
      dynamicArgs.push({ position: 'command', expression: el.raw });
      pushDiag(
        'error',
        'unresolved-dynamic-command',
        `Unresolved dynamic FFmpeg argument list "${el.raw}".`,
        el.raw,
        'Pass explicit component declarations (--filters, --muxers, --encoders, --demuxers) or a --manifest file, or pass --allow-dynamic to proceed with warnings.',
        el.start,
      );
      continue;
    }

    const staticFlag =
      el.kind === 'string' && !el.dynamic && el.values.length === 1 ? el.values[0] : null;

    if (staticFlag === '-i' && i + 1 < argElements.length) {
      sawInput = true;
      const inputEl = argElements[++i];
      if (inputEl.dynamic || inputEl.values.length === 0) {
        addUnique(components.protocols, 'file');
        hasDynamicOrGenericInput = true;
        dynamicArgs.push({ position: 'input', expression: inputEl.raw });
        pushDiag(
          'info',
          'dynamic-input-path',
          `Input path "${inputEl.raw}" is dynamic; keeping broad default audio demuxers and decoders unless explicitly narrowed.`,
          inputEl.raw,
          'Use --demuxers <csv> and/or --input-codecs <csv> if your application restricts accepted input formats.',
          inputEl.start,
        );
      } else {
        for (const candidate of inputEl.values) {
          if (candidate === '-' || candidate.startsWith('pipe:')) {
            addUnique(components.protocols, 'pipe');
            if (!pendingInputFormat) hasDynamicOrGenericInput = true;
          } else {
            addUnique(components.protocols, 'file');
            const ext = extractExtensionFromCandidate(candidate);
            if (ext && EXTENSION_TO_DEMUXER[ext]) {
              addUnique(components.demuxers, EXTENSION_TO_DEMUXER[ext]);
            } else if (!pendingInputFormat) {
              hasDynamicOrGenericInput = true;
            }
          }
        }
      }
      pendingInputFormat = null;
      continue;
    }

    if (staticFlag === '-protocol_whitelist' && i + 1 < argElements.length) {
      const valEl = argElements[++i];
      for (const candidate of valEl.values || []) {
        for (const proto of candidate.split(',')) {
          const trimmed = proto.trim().toLowerCase();
          if (trimmed && trimmed !== '<dynamic>') addUnique(components.protocols, trimmed);
        }
      }
      continue;
    }

    if (
      (staticFlag === '-af' ||
        staticFlag === '-filter:a' ||
        staticFlag === '-filter_complex') &&
      i + 1 < argElements.length
    ) {
      hasAudioProcessing = true;
      const filterEl = argElements[++i];
      let sawDynamicName = Boolean(filterEl.dynamic);
      for (const candidate of filterEl.values || []) {
        const parsed = parseFilterGraph(candidate);
        if (parsed.hasDynamicFilterName) sawDynamicName = true;
        for (const fname of parsed.filters) {
          if (Object.prototype.hasOwnProperty.call(UNSUPPORTED_EXTERNAL_FILTERS, fname)) {
            pushDiag(
              'error',
              'unsupported-external-filter',
              UNSUPPORTED_EXTERNAL_FILTERS[fname],
              filterEl.raw,
              'Replace the external filter with a native LGPL FFmpeg filter.',
              filterEl.start,
            );
          } else {
            addUnique(components.filters, fname);
            if (!KNOWN_NATIVE_AUDIO_FILTERS.has(fname)) {
              pushDiag(
                'warning',
                'unverified-filter',
                `Filter "${fname}" is not in the built-in native audio filter catalog; verify it exists in native LGPL FFmpeg n5.1.4.`,
                filterEl.raw,
                `Verify filter "${fname}" or adjust the filter graph.`,
                filterEl.start,
              );
            }
          }
        }
      }
      if (sawDynamicName) {
        dynamicArgs.push({ position: 'filter', expression: filterEl.raw });
        pushDiag(
          'error',
          'unresolved-dynamic-filter',
          `Unresolved dynamic audio filter expression "${filterEl.raw}".`,
          filterEl.raw,
          'Declare required filters explicitly with --filters <csv> or in a --manifest JSON file (or pass --allow-dynamic).',
          filterEl.start,
        );
      }
      continue;
    }

    if (staticFlag === '-f' && i + 1 < argElements.length) {
      const fmtEl = argElements[++i];
      if (fmtEl.dynamic || fmtEl.values.length === 0) {
        if (sawInput) {
          hasDynamicOutputFormat = true;
          dynamicArgs.push({ position: 'muxer', expression: fmtEl.raw });
          pushDiag(
            'error',
            'unresolved-dynamic-muxer',
            `Unresolved dynamic output format (-f "${fmtEl.raw}").`,
            fmtEl.raw,
            'Declare required output muxers explicitly with --muxers <csv> or in a --manifest JSON file (or pass --allow-dynamic).',
            fmtEl.start,
          );
        } else {
          hasDynamicOrGenericInput = true;
          dynamicArgs.push({ position: 'demuxer', expression: fmtEl.raw });
          pushDiag(
            'warning',
            'dynamic-input-format',
            `Dynamic input format (-f "${fmtEl.raw}"); keeping broad default audio demuxers.`,
            fmtEl.raw,
            'Add any non-standard input demuxers via --add-demuxers <csv> or --demuxers <csv>.',
            fmtEl.start,
          );
        }
      } else {
        for (const candidate of fmtEl.values) {
          if (candidate.includes('<dynamic>')) {
            if (sawInput) {
              hasDynamicOutputFormat = true;
              dynamicArgs.push({ position: 'muxer', expression: fmtEl.raw });
              pushDiag(
                'error',
                'unresolved-dynamic-muxer',
                `Unresolved dynamic output format (-f "${fmtEl.raw}").`,
                fmtEl.raw,
                'Declare required output muxers explicitly with --muxers <csv> or in a --manifest JSON file.',
                fmtEl.start,
              );
            } else {
              hasDynamicOrGenericInput = true;
            }
            continue;
          }
          if (sawInput) {
            const muxer = normalizeMuxerName(candidate);
            if (muxer) {
              explicitOutputFormat = true;
              addUnique(components.muxers, muxer);
              addUnique(outputMuxers, muxer);
            }
          } else {
            const demuxer = normalizeDemuxerName(candidate);
            if (demuxer) {
              pendingInputFormat = demuxer;
              addUnique(components.demuxers, demuxer);
            }
          }
        }
      }
      continue;
    }

    if (
      (staticFlag === '-c:a' ||
        staticFlag === '-acodec' ||
        staticFlag === '-codec:a' ||
        staticFlag === '-c') &&
      i + 1 < argElements.length
    ) {
      const codecEl = argElements[++i];
      if (codecEl.dynamic || codecEl.values.length === 0) {
        if (sawInput) {
          hasDynamicOutputEncoder = true;
          dynamicArgs.push({ position: 'encoder', expression: codecEl.raw });
          pushDiag(
            'error',
            'unresolved-dynamic-encoder',
            `Unresolved dynamic audio encoder (${staticFlag} "${codecEl.raw}").`,
            codecEl.raw,
            'Declare required encoders explicitly with --encoders <csv> or in a --manifest JSON file (or pass --allow-dynamic).',
            codecEl.start,
          );
        }
      } else {
        for (const candidate of codecEl.values) {
          const name = candidate.trim().toLowerCase();
          if (!name || name.includes('<dynamic>')) {
            if (sawInput) {
              hasDynamicOutputEncoder = true;
              dynamicArgs.push({ position: 'encoder', expression: codecEl.raw });
              pushDiag(
                'error',
                'unresolved-dynamic-encoder',
                `Unresolved dynamic audio encoder (${staticFlag} "${codecEl.raw}").`,
                codecEl.raw,
                'Declare required encoders explicitly with --encoders <csv> or in a --manifest JSON file.',
                codecEl.start,
              );
            }
            continue;
          }
          if (name === 'copy') {
            isStreamCopy = true;
            continue;
          }
          if (sawInput) {
            explicitOutputEncoder = true;
            if (Object.prototype.hasOwnProperty.call(UNSUPPORTED_EXTERNAL_ENCODERS, name)) {
              pushDiag(
                'error',
                'unsupported-external-encoder',
                UNSUPPORTED_EXTERNAL_ENCODERS[name],
                codecEl.raw,
                'Switch to a native LGPL FFmpeg audio encoder (e.g. aac, flac, opus, pcm_s16le, alac).',
                codecEl.start,
              );
            } else {
              addUnique(components.encoders, name);
            }
          } else {
            addUnique(components.decoders, name);
          }
        }
      }
      continue;
    }

    if (staticFlag === '-ar' || staticFlag === '-ac' || staticFlag === '-sample_fmt' || staticFlag === '-channel_layout') {
      hasAudioProcessing = true;
      if (i + 1 < argElements.length) i++;
      continue;
    }

    if (staticFlag === '-ss' || staticFlag === '-to' || staticFlag === '-t') {
      hasTrim = true;
      if (i + 1 < argElements.length) i++;
      continue;
    }

    if (
      (staticFlag === '-filter_complex_script' ||
        staticFlag === '-filter_script:a' ||
        staticFlag === '-filter_script') &&
      i + 1 < argElements.length
    ) {
      hasAudioProcessing = true;
      const scriptEl = argElements[++i];
      dynamicArgs.push({ position: 'filter', expression: scriptEl.raw });
      pushDiag(
        'error',
        'unresolved-dynamic-filter',
        `External filter script (${staticFlag} "${scriptEl.raw}") cannot be resolved statically.`,
        scriptEl.raw,
        'Declare required filters explicitly with --filters <csv> or in a --manifest JSON file (or pass --allow-dynamic).',
        scriptEl.start,
      );
      continue;
    }

    if (staticFlag && FFMPEG_VALUE_FLAGS.has(staticFlag)) {
      if (i + 1 < argElements.length) i++;
      continue;
    }

    if (staticFlag && (FFMPEG_ZERO_ARG_FLAGS.has(staticFlag) || staticFlag.startsWith('-'))) {
      if (staticFlag !== '-') continue;
    }

    // Dynamic spread or dynamic non-flag token inside the command array
    if (el.dynamic && el.values.length === 0) {
      if (sawInput && i === argElements.length - 1 && !explicitOutputFormat) {
        hasDynamicOutputFormat = true;
        dynamicArgs.push({ position: 'output', expression: el.raw });
        pushDiag(
          'error',
          'unresolved-dynamic-muxer',
          `Unresolved dynamic output target "${el.raw}" without a static -f muxer.`,
          el.raw,
          'Pass an explicit -f <format>, use a filename with a static extension (e.g. `${name}.wav`), or declare --muxers <csv> / --manifest.',
          el.start,
        );
      } else {
        dynamicArgs.push({ position: 'arg', expression: el.raw });
        pushDiag(
          'error',
          'unresolved-dynamic-arg',
          `Unresolved dynamic argument "${el.raw}" inside FFmpeg invocation.`,
          el.raw,
          'Replace the dynamic argument/spread with static flags, declare components via CLI flags / --manifest, or pass --allow-dynamic.',
          el.start,
        );
      }
      continue;
    }

    // Positional output target (after -i)
    if (sawInput) {
      let consumedOutput = false;
      for (const candidate of el.values || []) {
        if (candidate === '-' || candidate.startsWith('pipe:')) {
          addUnique(components.protocols, 'pipe');
          consumedOutput = true;
        } else if (!candidate.startsWith('-')) {
          addUnique(components.protocols, 'file');
          consumedOutput = true;
          const ext = extractExtensionFromCandidate(candidate);
          if (!explicitOutputFormat) {
            if (ext && EXTENSION_TO_MUXER[ext]) {
              const muxer = EXTENSION_TO_MUXER[ext];
              addUnique(components.muxers, muxer);
              addUnique(outputMuxers, muxer);
            } else if (!hasDynamicOutputFormat) {
              hasDynamicOutputFormat = true;
              dynamicArgs.push({ position: 'output', expression: el.raw });
              pushDiag(
                'error',
                'unresolved-dynamic-muxer',
                `Output target "${el.raw}" has no recognized container extension and no explicit -f muxer.`,
                el.raw,
                'Declare the output muxer with --muxers <csv> or specify -f <muxer> / a standard file extension.',
                el.start,
              );
            }
          }
        }
      }
      if (consumedOutput) {
        // Per-output options reset after an output target is consumed (supports multi-output commands).
        if (!explicitOutputEncoder && !isStreamCopy && !hasDynamicOutputEncoder) {
          for (const muxer of outputMuxers) {
            if (MUXER_DEFAULT_AUDIO_ENCODER[muxer]) {
              addUnique(components.encoders, MUXER_DEFAULT_AUDIO_ENCODER[muxer]);
            }
          }
        }
        outputMuxers.length = 0;
        explicitOutputFormat = false;
        explicitOutputEncoder = false;
        isStreamCopy = false;
      }
    }
  }

  // Derive default encoders for muxers when -c:a was omitted and not stream-copying
  if (!explicitOutputEncoder && !isStreamCopy && !hasDynamicOutputEncoder) {
    for (const muxer of outputMuxers) {
      if (MUXER_DEFAULT_AUDIO_ENCODER[muxer]) {
        addUnique(components.encoders, MUXER_DEFAULT_AUDIO_ENCODER[muxer]);
      }
    }
  }

  if (components.muxers.includes('null')) {
    addUnique(components.protocols, 'pipe');
  }

  if (hasAudioProcessing || components.filters.length > 0 || components.muxers.length > 0) {
    for (const f of CORE_AUDIO_GRAPH_FILTERS) {
      addUnique(components.filters, f);
    }
  }

  if (hasTrim) {
    addUnique(components.filters, 'atrim');
  }

  return {
    components,
    diagnostics,
    dynamicArgs,
    hasDynamicOrGenericInput,
  };
}

function isInsideLocalWrapper(offset, ctx) {
  for (const wrapper of ctx.localWrappers.values()) {
    if (offset >= wrapper.bodyStart && offset <= wrapper.bodyEnd) {
      return true;
    }
  }
  return false;
}

export function scanSourceText(sourceText, filePath = '<inline>', globalWrappers = new Set()) {
  const tokens = tokenizeJs(sourceText);
  const lineStarts = buildLineIndex(sourceText);
  const ctx = buildFileContext(tokens, sourceText);

  const components = createEmptyComponentMap();
  const diagnostics = [];
  const callSites = [];
  const hints = {
    extensions: [],
    mimeTypes: [],
    hasMediaRecorder: false,
    hasWildcardMediaAccept: false,
    hasDynamicOrGenericInput: false,
  };

  // Determine which imported names refer to exported FFmpeg wrappers from other scanned files
  const activeWrapperNames = new Set(ctx.localWrappers.keys());
  for (const [localName, imp] of ctx.importedBindings.entries()) {
    if (globalWrappers.has(imp.importedName)) {
      activeWrapperNames.add(localName);
      ctx.importsFfmpeg = true;
    }
  }

  // Extract call sites
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type !== 'punct' || t.value !== '(') continue;

    const closeP = findMatchingClose(tokens, i, '(', ')');
    if (closeP === -1) continue;

    // Identify callee before `(`
    let calleeName = null;
    let receiverName = null;
    let callKind = null;
    let callStartOffset = t.start;

    if (
      i >= 3 &&
      tokens[i - 1].type === 'ident' &&
      tokens[i - 2].type === 'punct' &&
      (tokens[i - 2].value === '.' || tokens[i - 2].value === '?.') &&
      tokens[i - 3].type === 'ident'
    ) {
      const method = tokens[i - 1].value;
      // Walk dotted receiver chain (e.g. `ffmpegRef.current.exec(...)`, `this.ffmpeg.exec(...)`)
      const recvChain = [tokens[i - 3].value];
      let chainCursor = i - 3;
      while (
        chainCursor >= 2 &&
        tokens[chainCursor - 1].type === 'punct' &&
        (tokens[chainCursor - 1].value === '.' || tokens[chainCursor - 1].value === '?.') &&
        tokens[chainCursor - 2].type === 'ident'
      ) {
        recvChain.unshift(tokens[chainCursor - 2].value);
        chainCursor -= 2;
      }
      const recv = tokens[i - 3].value;
      const chainText = recvChain.join('.');
      receiverName = chainText;
      calleeName = `${chainText}.${method}`;
      callStartOffset = tokens[chainCursor].start;

      const chainMatchesFfmpeg = recvChain.some(
        (seg) => ctx.ffmpegInstances.has(seg) || /ffmpeg/i.test(seg),
      );

      if (method === 'exec' || method === 'run' || method === 'callMain') {
        const isKnownRecv =
          chainMatchesFfmpeg ||
          ((recv === 'core' || recv === 'ff' || recv === 'instance') && ctx.importsFfmpeg);
        const argSlices = splitTokensTopLevel(tokens, i + 1, closeP, ',');
        const firstEval = argSlices.length > 0 ? evaluateExpr(argSlices[0], sourceText, ctx, 0) : null;
        const looksLikeFlags =
          looksLikeFfmpegArgsArray(firstEval) ||
          (firstEval?.kind === 'string' &&
            firstEval.values.some((v) => v === '-i' || v === '-y' || v === '-f' || v === '-hide_banner'));

        if (isKnownRecv || looksLikeFlags) {
          callKind = 'method';
        }
      } else if (method === 'writeFile') {
        const isKnownRecv =
          recv === 'FS' ||
          chainMatchesFfmpeg ||
          ctx.importsFfmpeg;
        if (isKnownRecv) {
          const argSlices = splitTokensTopLevel(tokens, i + 1, closeP, ',');
          if (argSlices.length > 0) {
            const nameVal = evaluateExpr(argSlices[0], sourceText, ctx, 0);
            for (const cand of nameVal.values || []) {
              const ext = extractExtensionFromCandidate(cand);
              if (ext && EXTENSION_TO_DEMUXER[ext]) {
                addUnique(hints.extensions, ext);
                addUnique(components.demuxers, EXTENSION_TO_DEMUXER[ext]);
              }
            }
          }
        }
      }
    } else if (i >= 1 && tokens[i - 1].type === 'ident') {
      // Skip function/method declarations (e.g. `function runFfmpeg(args: string[]) { ... }`)
      const prev2 = tokens[i - 2];
      if (prev2 && prev2.type === 'ident' && (prev2.value === 'function' || prev2.value === 'class')) {
        continue;
      }
      const nextAfterClose = tokens[closeP + 1];
      if (nextAfterClose && nextAfterClose.type === 'punct' && (nextAfterClose.value === '{' || nextAfterClose.value === '=>')) {
        continue;
      }
      if (nextAfterClose && nextAfterClose.type === 'punct' && nextAfterClose.value === ':') {
        // Could be a method declaration with return type `runFfmpeg(args: string[]): Promise<void> {`
        // (Only skip if preceded by async/public/private/protected/static or at statement start)
        if (
          prev2 &&
          prev2.type === 'ident' &&
          (prev2.value === 'async' ||
            prev2.value === 'public' ||
            prev2.value === 'private' ||
            prev2.value === 'protected' ||
            prev2.value === 'static')
        ) {
          continue;
        }
      }

      const fn = tokens[i - 1].value;
      calleeName = fn;
      callStartOffset = tokens[i - 1].start;

      if (
        activeWrapperNames.has(fn) ||
        /^(?:run|exec|invoke|call)Ffmpeg$/i.test(fn) ||
        /^ffmpeg(?:Exec|Run)$/i.test(fn)
      ) {
        callKind = 'wrapper';
      } else if (
        fn === 'spawn' ||
        fn === 'spawnSync' ||
        fn === 'execFile' ||
        fn === 'execFileSync' ||
        fn === 'exec' ||
        fn === 'execSync'
      ) {
        const argSlices = splitTokensTopLevel(tokens, i + 1, closeP, ',');
        if (argSlices.length > 0) {
          const firstVal = evaluateExpr(argSlices[0], sourceText, ctx, 0);
          if (
            firstVal.kind === 'string' &&
            firstVal.values.some((v) => /(?:^|\/)ffmpeg(?:\.exe)?(?:\s|$)/.test(v.trim()))
          ) {
            callKind = fn === 'exec' || fn === 'execSync' ? 'shell-exec' : 'child-process';
          }
        }
      }
    }

    if (!callKind) continue;

    // Skip internal forwarding calls inside a local FFmpeg wrapper function body
    if (callKind === 'method' && isInsideLocalWrapper(callStartOffset, ctx)) {
      continue;
    }

    const argSlices = splitTokensTopLevel(tokens, i + 1, closeP, ',');
    if (argSlices.length === 0) continue;

    let argElements = null;
    let isDynamicWholeCommand = false;
    let rawCommandExpr = '';

    if (callKind === 'shell-exec') {
      const cmdVal = evaluateExpr(argSlices[0], sourceText, ctx, 0);
      if (cmdVal.dynamic && cmdVal.values.length === 0) {
        isDynamicWholeCommand = true;
        rawCommandExpr = cmdVal.raw;
      } else {
        argElements = [];
        for (const cmdStr of cmdVal.values) {
          const split = splitShellArgs(cmdStr);
          for (const piece of split) {
            argElements.push(makeStringVal([piece], piece.includes('<dynamic>'), piece, argSlices[0][0].start));
          }
        }
      }
    } else if (callKind === 'child-process') {
      if (argSlices.length >= 2) {
        const argsVal = evaluateExpr(argSlices[1], sourceText, ctx, 0);
        if (argsVal.kind === 'array') {
          argElements = argsVal.elements;
          if (argsVal.dynamic && argElements.length === 0) {
            isDynamicWholeCommand = true;
            rawCommandExpr = argsVal.raw;
          }
        } else {
          isDynamicWholeCommand = true;
          rawCommandExpr = argsVal.raw;
        }
      } else {
        continue;
      }
    } else {
      const wrapperMeta = ctx.localWrappers.get(calleeName);
      const targetArgIndex = wrapperMeta ? wrapperMeta.argIndex : 0;
      if (targetArgIndex >= argSlices.length) continue;

      const firstVal = evaluateExpr(argSlices[targetArgIndex], sourceText, ctx, 0);
      if (firstVal.kind === 'array') {
        argElements = firstVal.elements;
        if (firstVal.dynamic && argElements.length === 0) {
          isDynamicWholeCommand = true;
          rawCommandExpr = firstVal.raw;
        }
      } else if (
        argSlices.length > 1 &&
        firstVal.kind === 'string' &&
        !firstVal.dynamic &&
        firstVal.values.some((v) => v.startsWith('-'))
      ) {
        // Variadic invocation style: core.exec('-i', 'input', ..., 'output.wav')
        argElements = argSlices.map((sl) => evaluateExpr(sl, sourceText, ctx, 0));
      } else if (
        callKind === 'method' &&
        receiverName &&
        !receiverName.split('.').some((seg) => ctx.ffmpegInstances.has(seg) || /ffmpeg/i.test(seg))
      ) {
        // Not a confirmed FFmpeg instance and first arg isn't flags/array -> skip
        continue;
      } else {
        isDynamicWholeCommand = true;
        rawCommandExpr = firstVal.raw || tokensToRaw(argSlices[targetArgIndex], sourceText);
      }
    }

    const loc = offsetToLineCol(lineStarts, callStartOffset);

    if (isDynamicWholeCommand) {
      diagnostics.push({
        severity: 'error',
        code: 'unresolved-dynamic-command',
        message: `Unresolved dynamic FFmpeg argument list "${rawCommandExpr}" in ${calleeName}(...).`,
        file: filePath,
        line: loc.line,
        column: loc.column,
        expression: rawCommandExpr,
        hint: 'Pass explicit declarations (--filters, --muxers, --encoders, --demuxers) or a --manifest file, or pass --allow-dynamic.',
      });
      callSites.push({
        file: filePath,
        line: loc.line,
        column: loc.column,
        callee: calleeName,
        args: [`<dynamic:${rawCommandExpr}>`],
        resolvedComponents: createEmptyComponentMap(),
        dynamicArgs: [{ position: 'command', expression: rawCommandExpr }],
      });
      hints.hasDynamicOrGenericInput = true;
      continue;
    }

    const evaluated = analyzeEvaluatedArgs(argElements, {
      filePath,
      lineStarts,
      callOffset: callStartOffset,
    });

    if (evaluated.hasDynamicOrGenericInput) {
      hints.hasDynamicOrGenericInput = true;
    }
    for (const cat of COMPONENT_CATEGORIES) {
      for (const item of evaluated.components[cat]) {
        addUnique(components[cat], item);
      }
    }
    for (const d of evaluated.diagnostics) {
      diagnostics.push(d);
    }

    callSites.push({
      file: filePath,
      line: loc.line,
      column: loc.column,
      callee: calleeName,
      args: argElements.map((el) =>
        el.kind === 'string' && el.values.length === 1 && !el.dynamic
          ? el.values[0]
          : el.kind === 'string' && el.values.length > 1 && !el.dynamic
            ? el.values.join('|')
            : `<expr:${el.raw}>`,
      ),
      resolvedComponents: evaluated.components,
      dynamicArgs: evaluated.dynamicArgs,
    });
  }

  // Extract input container hints (accept="...", audio MIME types, MediaRecorder)
  const isAudioRelevantFile =
    callSites.length > 0 ||
    ctx.importsFfmpeg ||
    /\bMediaRecorder\b/.test(sourceText) ||
    /accept\s*=\s*["'][^"']*(?:audio\/|\.(?:wav|mp3|m4a|flac|ogg|aac|aiff?|webm|opus|caf|w64))/i.test(
      sourceText,
    );

  if (isAudioRelevantFile) {
    // 1. HTML/JSX accept="..." attributes
    const acceptRe = /accept\s*=\s*["']([^"']+)["']/g;
    let m;
    while ((m = acceptRe.exec(sourceText)) !== null) {
      for (const rawPart of m[1].split(',')) {
        const part = rawPart.trim().toLowerCase();
        if (!part) continue;
        if (part === 'audio/*' || part === 'video/*' || part === '*/*') {
          hints.hasWildcardMediaAccept = true;
        } else if (part.startsWith('.')) {
          const ext = part.slice(1);
          if (EXTENSION_TO_DEMUXER[ext]) {
            addUnique(hints.extensions, ext);
            addUnique(components.demuxers, EXTENSION_TO_DEMUXER[ext]);
          }
        } else if (MIME_TO_DEMUXER[part]) {
          addUnique(hints.mimeTypes, part);
          addUnique(components.demuxers, MIME_TO_DEMUXER[part]);
        }
      }
    }

    // 2. Regex file extension lists like /\.(wav|aif|aiff)$/i
    const extRegex = /\\\.\(([a-z0-9|]+)\)\$/gi;
    while ((m = extRegex.exec(sourceText)) !== null) {
      for (const ext of m[1].toLowerCase().split('|')) {
        if (EXTENSION_TO_DEMUXER[ext]) {
          addUnique(hints.extensions, ext);
          addUnique(components.demuxers, EXTENSION_TO_DEMUXER[ext]);
        }
      }
    }

    // 3. MIME string literals in token stream (comments already excluded!)
    for (const tok of tokens) {
      if (tok.type === 'string') {
        const lower = tok.value.trim().toLowerCase().split(';')[0].trim();
        if (MIME_TO_DEMUXER[lower]) {
          addUnique(hints.mimeTypes, lower);
          addUnique(components.demuxers, MIME_TO_DEMUXER[lower]);
        }
      }
    }

    // 4. MediaRecorder usage (Chrome/Firefox WebM/Ogg, Safari MP4)
    if (/\bMediaRecorder\b/.test(sourceText)) {
      hints.hasMediaRecorder = true;
      addUnique(components.demuxers, 'matroska');
      addUnique(components.demuxers, 'ogg');
      addUnique(components.demuxers, 'mov');
    }
  }

  const exportedWrappers = [];
  for (const [name, info] of ctx.localWrappers.entries()) {
    if (info.exported) exportedWrappers.push(name);
  }

  return {
    file: filePath,
    matched: callSites.length > 0 || hints.extensions.length > 0 || hints.mimeTypes.length > 0 || hints.hasMediaRecorder,
    hasCallSites: callSites.length > 0,
    components,
    diagnostics,
    callSites,
    hints,
    exportedWrappers,
  };
}

export function scanTargets(targets, options = {}) {
  const files = collectSourceFiles(targets, options);
  const fileContents = new Map();
  const globalWrappers = new Set();

  // Pass 1: discover exported FFmpeg wrapper functions across the scanned codebase
  for (const file of files) {
    const content = fs.readFileSync(file.absolutePath, 'utf8');
    fileContents.set(file.absolutePath, content);
    if (/ffmpeg|createCore|createFFmpeg|callMain/i.test(content)) {
      const tokens = tokenizeJs(content);
      const ctx = buildFileContext(tokens, content);
      for (const [name, info] of ctx.localWrappers.entries()) {
        if (info.exported) globalWrappers.add(name);
      }
    }
  }

  // Pass 2: scan every file with knowledge of exported wrappers
  const components = createEmptyComponentMap();
  const diagnostics = [];
  const callSites = [];
  const matchedFiles = [];
  let hasDynamicOrGenericInput = false;
  let hasWildcardMediaAccept = false;
  let hasMediaRecorder = false;

  for (const file of files) {
    const content = fileContents.get(file.absolutePath);
    const result = scanSourceText(content, file.relativePath, globalWrappers);
    if (result.matched) {
      matchedFiles.push(file.relativePath);
    }
    if (result.hints.hasDynamicOrGenericInput) hasDynamicOrGenericInput = true;
    if (result.hints.hasWildcardMediaAccept) hasWildcardMediaAccept = true;
    if (result.hints.hasMediaRecorder) hasMediaRecorder = true;

    for (const cat of COMPONENT_CATEGORIES) {
      for (const item of result.components[cat]) {
        addUnique(components[cat], item);
      }
    }
    diagnostics.push(...result.diagnostics);
    callSites.push(...result.callSites);
  }

  return {
    targets: targets.map((t) => path.resolve(t)),
    scannedFiles: files.map((f) => f.relativePath),
    matchedFiles,
    callSites,
    components,
    diagnostics,
    flags: {
      hasDynamicOrGenericInput,
      hasWildcardMediaAccept,
      hasMediaRecorder,
    },
  };
}
