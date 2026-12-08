#!/usr/bin/env bash
# Build the optimized, single-threaded, audio-only LGPL ffmpeg.wasm core for
# Fire Lit AI (shared default, mastering, or voice-clone profile).
#
# Intended to run INSIDE the official Linux AMD64 Emscripten SDK 3.1.40 container:
#   emscripten/emsdk:3.1.40@sha256:c1e807a6e03ac5bd5b37bae2ace3c46c08579e2ddeb951037a3b8dac7067f2cc
#
# Usage:
#   bash build.sh [--profile <shared|mastering|voice-clone>] [--input-codecs <csv>] <output-dir>
#   bash build.sh --plan <plan.json> <output-dir>
#   bash build.sh --flags-file <configure-flags.txt> <output-dir>
#   bash build.sh --list-profiles
#   bash build.sh --list-input-codecs
#   bash build.sh --print-flags [--profile <shared|mastering|voice-clone>] [--input-codecs <csv>]
#   bash build.sh --print-flags --plan <plan.json>
#   bash build.sh --print-flags --flags-file <configure-flags.txt>
#
# Environment variables:
#   FFMPEG_PROFILE       Profile to build when --profile is omitted (default: shared)
#   FFMPEG_INPUT_CODECS  Opt-in comma-separated input decoder allowlist when --input-codecs is omitted
#   OUT_DIR              Output directory when positional <output-dir> is omitted
#
# Outputs:
#   <output-dir>/ffmpeg-core.esm.js
#   <output-dir>/ffmpeg-core.wasm

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly PROFILES_SCRIPT="${SCRIPT_DIR}/profiles.mjs"

# Pinned upstream commits
readonly FFMPEG_WASM_COMMIT="71aa99d37c02a7b4c435275ca9ef50e612f6efa1"
readonly FFMPEG_COMMIT="4729204c17f756e186d622060088371d10b34f7e"
readonly EMSDK_IMAGE="emscripten/emsdk:3.1.40@sha256:c1e807a6e03ac5bd5b37bae2ace3c46c08579e2ddeb951037a3b8dac7067f2cc"

readonly FFMPEG_WASM_ARCHIVE_URL="https://codeload.github.com/ffmpegwasm/ffmpeg.wasm/tar.gz/${FFMPEG_WASM_COMMIT}"
readonly FFMPEG_ARCHIVE_URL="https://codeload.github.com/FFmpeg/FFmpeg/tar.gz/${FFMPEG_COMMIT}"

usage() {
  cat >&2 <<EOF
Usage:
  $0 [--profile <shared|mastering|voice-clone>] [--input-codecs <csv>] <output-dir>
  $0 --plan <plan.json> <output-dir>
  $0 --flags-file <configure-flags.txt> <output-dir>
  $0 --list-profiles
  $0 --list-input-codecs
  $0 --print-flags [--profile <shared|mastering|voice-clone>] [--input-codecs <csv>]
  $0 --print-flags --plan <plan.json>
  $0 --print-flags --flags-file <configure-flags.txt>

Options:
  --profile <name>        Select named build profile (default: \${FFMPEG_PROFILE:-shared})
  --input-codecs <csv>    Opt-in allowlist of native audio decoders/families (e.g. aac,alac)
                          Independent of output/profile; preserves required parser deps
  --plan <plan.json>      Build directly from a generated plan.json (independent of named profiles)
  --flags-file <file>     Build directly from generated --enable-* flags file (one flag per line)
  --list-profiles         List available profiles and component counts
  --list-input-codecs     List supported --input-codecs decoders, wildcards, and families
  --print-flags           Print resolved FFmpeg ./configure flags and exit
  -h, --help              Show this help
EOF
}

PROFILE="${FFMPEG_PROFILE:-shared}"
PROFILE_CLI_SET=0
INPUT_CODECS_SET=0
INPUT_CODECS_CLI_SET=0
INPUT_CODECS=""
if [[ -n "${FFMPEG_INPUT_CODECS+x}" ]]; then
  INPUT_CODECS_SET=1
  INPUT_CODECS="$FFMPEG_INPUT_CODECS"
fi
PLAN_FILE=""
FLAGS_FILE=""
OUT_DIR="${OUT_DIR:-}"
ACTION="build"
POSITIONAL_OUT_SET=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --profile)
      if [[ $# -lt 2 ]]; then
        echo "Error: --profile requires a value." >&2
        usage
        exit 1
      fi
      PROFILE="$2"
      PROFILE_CLI_SET=1
      shift 2
      ;;
    --profile=*)
      PROFILE="${1#*=}"
      PROFILE_CLI_SET=1
      shift
      ;;
    --input-codecs)
      if [[ $# -lt 2 ]]; then
        echo "Error: --input-codecs requires a non-empty value." >&2
        usage
        exit 1
      fi
      INPUT_CODECS_SET=1
      INPUT_CODECS_CLI_SET=1
      INPUT_CODECS="$2"
      shift 2
      ;;
    --input-codecs=*)
      INPUT_CODECS_SET=1
      INPUT_CODECS_CLI_SET=1
      INPUT_CODECS="${1#*=}"
      shift
      ;;
    --plan)
      if [[ $# -lt 2 ]]; then
        echo "Error: --plan requires a file path." >&2
        usage
        exit 1
      fi
      PLAN_FILE="$2"
      shift 2
      ;;
    --plan=*)
      PLAN_FILE="${1#*=}"
      shift
      ;;
    --flags-file)
      if [[ $# -lt 2 ]]; then
        echo "Error: --flags-file requires a file path." >&2
        usage
        exit 1
      fi
      FLAGS_FILE="$2"
      shift 2
      ;;
    --flags-file=*)
      FLAGS_FILE="${1#*=}"
      shift
      ;;
    --list-profiles)
      ACTION="list-profiles"
      shift
      ;;
    --list-input-codecs)
      ACTION="list-input-codecs"
      shift
      ;;
    --print-flags)
      ACTION="print-flags"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    --)
      shift
      while [[ $# -gt 0 ]]; do
        if [[ "$POSITIONAL_OUT_SET" -eq 1 ]]; then
          echo "Error: unexpected argument '$1'." >&2
          usage
          exit 1
        fi
        OUT_DIR="$1"
        POSITIONAL_OUT_SET=1
        shift
      done
      ;;
    -*)
      echo "Error: unknown option '$1'." >&2
      usage
      exit 1
      ;;
    *)
      if [[ "$POSITIONAL_OUT_SET" -eq 1 ]]; then
        echo "Error: unexpected argument '$1'." >&2
        usage
        exit 1
      fi
      OUT_DIR="$1"
      POSITIONAL_OUT_SET=1
      shift
      ;;
  esac
done

validate_component_flag() {
  local flag="$1"
  if [[ "$flag" =~ ^--enable-(protocol|demuxer|muxer|encoder|decoder|parser|filter)=[a-z0-9_]+$ ]]; then
    return 0
  fi
  if [[ "$flag" == "--enable-decoder=pcm_*" || "$flag" == "--enable-decoder=adpcm_*" ]]; then
    return 0
  fi
  echo "Error: invalid component configure flag '${flag}'." >&2
  exit 1
}

if [[ -n "$PLAN_FILE" && -n "$FLAGS_FILE" ]]; then
  echo "Error: --plan and --flags-file cannot be used together." >&2
  exit 1
fi

if [[ -n "$PLAN_FILE" || -n "$FLAGS_FILE" ]]; then
  if [[ "$PROFILE_CLI_SET" -eq 1 || "$INPUT_CODECS_CLI_SET" -eq 1 ]]; then
    echo "Error: --plan and --flags-file are independent of --profile and --input-codecs; do not combine them." >&2
    exit 1
  fi
fi

if [[ "$ACTION" == "list-profiles" || "$ACTION" == "list-input-codecs" ]]; then
  if [[ ! -f "$PROFILES_SCRIPT" ]]; then
    echo "Error: missing profile definitions at ${PROFILES_SCRIPT}." >&2
    exit 1
  fi
  if ! command -v node >/dev/null 2>&1; then
    echo "Error: required tool 'node' not found in PATH." >&2
    exit 1
  fi
  if [[ "$ACTION" == "list-profiles" ]]; then
    if [[ "$INPUT_CODECS_SET" -eq 1 ]]; then
      node "$PROFILES_SCRIPT" list "--input-codecs=${INPUT_CODECS}"
    else
      node "$PROFILES_SCRIPT" list
    fi
    exit 0
  fi
  node "$PROFILES_SCRIPT" codecs
  exit 0
fi

PROFILE_FLAGS=()
BUILD_SOURCE_LABEL=""

if [[ -n "$FLAGS_FILE" ]]; then
  if [[ ! -f "$FLAGS_FILE" ]]; then
    echo "Error: flags file not found: ${FLAGS_FILE}." >&2
    exit 1
  fi
  while IFS= read -r raw_line || [[ -n "$raw_line" ]]; do
    line="${raw_line#"${raw_line%%[![:space:]]*}"}"
    line="${line%"${line##*[![:space:]]}"}"
    if [[ -z "$line" || "$line" == \#* ]]; then
      continue
    fi
    validate_component_flag "$line"
    PROFILE_FLAGS+=("$line")
  done < "$FLAGS_FILE"
  if [[ "${#PROFILE_FLAGS[@]}" -eq 0 ]]; then
    echo "Error: flags file '${FLAGS_FILE}' contained no component flags." >&2
    exit 1
  fi
  BUILD_SOURCE_LABEL="flags-file: ${FLAGS_FILE}"
elif [[ -n "$PLAN_FILE" ]]; then
  if [[ ! -f "$PLAN_FILE" ]]; then
    echo "Error: plan file not found: ${PLAN_FILE}." >&2
    exit 1
  fi
  if ! command -v node >/dev/null 2>&1; then
    echo "Error: required tool 'node' not found in PATH." >&2
    exit 1
  fi
  PLAN_FLAGS_RAW="$(node -e '
    const fs = require("fs");
    const planPath = process.argv[1];
    const plan = JSON.parse(fs.readFileSync(planPath, "utf8"));
    if (!plan || plan.schemaVersion !== 1 || !plan.components) {
      throw new Error("Invalid plan.json (expected schemaVersion 1 with components).");
    }
    if (plan.summary && plan.summary.hasErrors) {
      throw new Error("Plan contains unresolved errors; resolve diagnostics before building.");
    }
    const prefixes = {
      protocols: "--enable-protocol=",
      demuxers: "--enable-demuxer=",
      muxers: "--enable-muxer=",
      encoders: "--enable-encoder=",
      decoders: "--enable-decoder=",
      parsers: "--enable-parser=",
      filters: "--enable-filter=",
    };
    const out = [];
    for (const [cat, prefix] of Object.entries(prefixes)) {
      const items = Array.isArray(plan.components[cat]) ? plan.components[cat] : [];
      for (const item of items) {
        out.push(prefix + String(item).trim().toLowerCase());
      }
    }
    if (out.length === 0) {
      throw new Error("Plan resolved zero FFmpeg component flags.");
    }
    process.stdout.write(out.join("\n") + "\n");
  ' "$PLAN_FILE")"
  while IFS= read -r flag; do
    if [[ -n "$flag" ]]; then
      validate_component_flag "$flag"
      PROFILE_FLAGS+=("$flag")
    fi
  done <<< "$PLAN_FLAGS_RAW"
  if [[ "${#PROFILE_FLAGS[@]}" -eq 0 ]]; then
    echo "Error: plan '${PLAN_FILE}' resolved no component flags." >&2
    exit 1
  fi
  BUILD_SOURCE_LABEL="plan: ${PLAN_FILE}"
else
  if [[ ! -f "$PROFILES_SCRIPT" ]]; then
    echo "Error: missing profile definitions at ${PROFILES_SCRIPT}." >&2
    exit 1
  fi
  if ! command -v node >/dev/null 2>&1; then
    echo "Error: required tool 'node' not found in PATH." >&2
    exit 1
  fi
  # Resolve profile-specific --enable-* flags deterministically from profiles.mjs.
  if [[ "$INPUT_CODECS_SET" -eq 1 ]]; then
    PROFILE_FLAGS_RAW="$(node "$PROFILES_SCRIPT" flags "$PROFILE" "--input-codecs=${INPUT_CODECS}")"
  else
    PROFILE_FLAGS_RAW="$(node "$PROFILES_SCRIPT" flags "$PROFILE")"
  fi
  while IFS= read -r flag; do
    if [[ -n "$flag" ]]; then
      PROFILE_FLAGS+=("$flag")
    fi
  done <<< "$PROFILE_FLAGS_RAW"
  BUILD_SOURCE_LABEL="${PROFILE}"
  if [[ "$INPUT_CODECS_SET" -eq 1 ]]; then
    BUILD_SOURCE_LABEL="${PROFILE}, input-codecs: ${INPUT_CODECS}"
  fi
fi

# Match upstream ffmpeg.wasm production single-threaded compiler flags.
EXTRA_CFLAGS="${EXTRA_CFLAGS:--O3 -msimd128}"
CFLAGS_STR="${CFLAGS:-} ${EXTRA_CFLAGS}"
CFLAGS_STR="${CFLAGS_STR# }"
CXXFLAGS_STR="${CXXFLAGS:-$CFLAGS_STR}"
LDFLAGS_STR="${LDFLAGS:-} ${CFLAGS_STR} ${EXTRA_LDFLAGS:-}"

FFMPEG_CONF_FLAGS=(
  # Cross-compilation & Emscripten toolchain (matches upstream build/ffmpeg.sh)
  --target-os=none
  --arch=x86_32
  --enable-cross-compile
  --disable-asm
  --disable-stripping
  --disable-programs
  --disable-doc
  --disable-debug
  --disable-runtime-cpudetect
  --disable-autodetect
  --nm=emnm
  --ar=emar
  --ranlib=emranlib
  --cc=emcc
  --cxx=em++
  --objcc=emcc
  --dep-cc=emcc
  --extra-cflags="$CFLAGS_STR"
  --extra-cxxflags="$CXXFLAGS_STR"

  # Single-threaded build (no SharedArrayBuffer / COOP-COEP required)
  --disable-pthreads
  --disable-w32threads
  --disable-os2threads

  # Strip all unused subsystems, external libs, and GPL/video libraries
  --disable-everything
  --disable-avdevice
  --disable-postproc
  --disable-network
  --disable-iconv
  --disable-zlib
  --disable-bzlib
  --disable-lzma
  --disable-sdl2
  --disable-vulkan

  # Selected profile components (protocols, demuxers, muxers, encoders, decoders, parsers, filters)
  "${PROFILE_FLAGS[@]}"
)

if [[ "$ACTION" == "print-flags" ]]; then
  printf '%s\n' "${FFMPEG_CONF_FLAGS[@]}"
  exit 0
fi

if [[ -z "$OUT_DIR" ]]; then
  usage
  exit 1
fi

mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"

if ! command -v emcc >/dev/null 2>&1; then
  if [[ -f /emsdk/emsdk_env.sh ]]; then
    # shellcheck disable=SC1091
    source /emsdk/emsdk_env.sh >/dev/null
  else
    echo "Error: emcc not found. Run this script inside ${EMSDK_IMAGE}." >&2
    exit 1
  fi
fi

for cmd in curl tar make node emconfigure emmake emcc; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Error: required tool '$cmd' not found in PATH." >&2
    exit 1
  fi
done

PROFILE_LABEL="${BUILD_SOURCE_LABEL}"

echo "==> Emscripten toolchain (${PROFILE_LABEL}):"
emcc --version

WORK_DIR="$(mktemp -d /tmp/firelit-ffmpeg-build.XXXXXX)"
KEEP_WORK_DIR="${KEEP_WORK_DIR:-0}"
cleanup() {
  if [[ "$KEEP_WORK_DIR" != "1" && -d "$WORK_DIR" ]]; then
    rm -rf "$WORK_DIR"
  fi
}
trap cleanup EXIT

FFMPEG_DIR="$WORK_DIR/ffmpeg"
UPSTREAM_DIR="$WORK_DIR/ffmpeg-wasm"
STAGE_DIR="$WORK_DIR/stage"
mkdir -p "$FFMPEG_DIR" "$UPSTREAM_DIR" "$STAGE_DIR"

fetch_tarball() {
  local url="$1"
  local dest="$2"
  local archive="$WORK_DIR/$(basename "$dest").tar.gz"
  echo "==> Downloading ${url}"
  curl -fsSL --retry 3 --retry-delay 2 "$url" -o "$archive"
  tar -xzf "$archive" --strip-components=1 -C "$dest"
  rm -f "$archive"
}

if [[ -n "${FFMPEG_SRC_DIR:-}" && -d "${FFMPEG_SRC_DIR}" ]]; then
  echo "==> Copying local FFmpeg source from ${FFMPEG_SRC_DIR}"
  cp -a "${FFMPEG_SRC_DIR}/." "$FFMPEG_DIR/"
else
  fetch_tarball "$FFMPEG_ARCHIVE_URL" "$FFMPEG_DIR"
fi

if [[ -n "${FFMPEG_WASM_SRC_DIR:-}" && -d "${FFMPEG_WASM_SRC_DIR}" ]]; then
  echo "==> Copying local ffmpeg.wasm source from ${FFMPEG_WASM_SRC_DIR}"
  cp -a "${FFMPEG_WASM_SRC_DIR}/." "$UPSTREAM_DIR/"
else
  fetch_tarball "$FFMPEG_WASM_ARCHIVE_URL" "$UPSTREAM_DIR"
fi

# Verify upstream patched fftools and Emscripten bindings are present.
for required in \
  "$UPSTREAM_DIR/src/bind/ffmpeg/bind.js" \
  "$UPSTREAM_DIR/src/bind/ffmpeg/export.js" \
  "$UPSTREAM_DIR/src/bind/ffmpeg/export-runtime.js" \
  "$UPSTREAM_DIR/src/fftools/ffmpeg.c" \
  "$UPSTREAM_DIR/src/fftools/ffprobe.c"; do
  if [[ ! -f "$required" ]]; then
    echo "Error: missing expected upstream file: $required" >&2
    exit 1
  fi
done

JOBS="${JOBS:-$(nproc 2>/dev/null || echo 4)}"

cd "$FFMPEG_DIR"

echo "==> Configuring FFmpeg (profile: ${PROFILE_LABEL}, audio-only native LGPL, single-threaded)..."
emconfigure ./configure "${FFMPEG_CONF_FLAGS[@]}"

# configure can exit successfully when a requested filter has missing dependencies.
for flag in "${PROFILE_FLAGS[@]}"; do
  case "$flag" in
    # configure adds these endpoints directly to libavfilter/filter_list.c.
    --enable-filter=abuffer|--enable-filter=abuffersink)
      symbol=ff_asrc_abuffer
      [[ "$flag" == --enable-filter=abuffersink ]] && symbol=ff_asink_abuffer
      grep -qw "$symbol" libavfilter/filter_list.c || { echo "Missing endpoint $symbol" >&2; exit 1; }
      ;;
    --enable-filter=*)
      filter_name="${flag#*=}"
      macro_name="$(printf '%s' "$filter_name" | tr '[:lower:]' '[:upper:]')"
      if ! grep -Eq "^#define CONFIG_${macro_name}_FILTER 1$" config.h config_components.h 2>/dev/null; then
        echo "Error: FFmpeg configure did not enable requested filter '$filter_name'." >&2
        exit 1
      fi
      ;;
  esac
done

echo "==> Building FFmpeg static libraries with -j${JOBS}..."
emmake make -j"$JOBS"

# Install upstream patched fftools and Emscripten JS bindings in the exact layout expected by upstream.
mkdir -p "$FFMPEG_DIR/src"
cp -a "$UPSTREAM_DIR/src/bind" "$FFMPEG_DIR/src/bind"
cp -a "$UPSTREAM_DIR/src/fftools" "$FFMPEG_DIR/src/fftools"

EXPORT_NAME="createFFmpegCore"
EXPORTED_FUNCTIONS="$(node src/bind/ffmpeg/export.js)"
EXPORTED_RUNTIME_METHODS="$(node src/bind/ffmpeg/export-runtime.js)"

# Split LDFLAGS into array safely for emcc invocation.
read -r -a LDFLAGS_ARR <<< "$LDFLAGS_STR"

echo "==> Linking ffmpeg-core.esm.js and ffmpeg-core.wasm..."
EMCC_FLAGS=(
  -I.
  -I./src/fftools
  -Llibavfilter
  -Llibavformat
  -Llibavcodec
  -Llibswscale
  -Llibswresample
  -Llibavutil
  -Wno-deprecated-declarations
  "${LDFLAGS_ARR[@]}"
  -sENVIRONMENT=worker
  -sWASM_BIGINT
  -sMODULARIZE
  -sEXPORT_ES6
  -sINITIAL_MEMORY=32MB
  -sALLOW_MEMORY_GROWTH
  -sEXPORT_NAME="$EXPORT_NAME"
  -sEXPORTED_FUNCTIONS="$EXPORTED_FUNCTIONS"
  -sEXPORTED_RUNTIME_METHODS="$EXPORTED_RUNTIME_METHODS"
  -lworkerfs.js
  --pre-js src/bind/ffmpeg/bind.js
  src/fftools/cmdutils.c
  src/fftools/ffmpeg.c
  src/fftools/ffmpeg_filter.c
  src/fftools/ffmpeg_hw.c
  src/fftools/ffmpeg_mux.c
  src/fftools/ffmpeg_opt.c
  src/fftools/opt_common.c
  src/fftools/ffprobe.c
  -lavfilter
  -lavformat
  -lavcodec
  -lswscale
  -lswresample
  -lavutil
  -o "$STAGE_DIR/ffmpeg-core.js"
)

emcc "${EMCC_FLAGS[@]}"

if [[ ! -f "$STAGE_DIR/ffmpeg-core.js" || ! -f "$STAGE_DIR/ffmpeg-core.wasm" ]]; then
  echo "Error: expected outputs ffmpeg-core.js and ffmpeg-core.wasm were not generated." >&2
  exit 1
fi

cp -f "$STAGE_DIR/ffmpeg-core.js" "$OUT_DIR/ffmpeg-core.esm.js"
cp -f "$STAGE_DIR/ffmpeg-core.wasm" "$OUT_DIR/ffmpeg-core.wasm"

echo "==> Build complete:"
ls -lh "$OUT_DIR/ffmpeg-core.esm.js" "$OUT_DIR/ffmpeg-core.wasm"
if command -v sha256sum >/dev/null 2>&1; then
  sha256sum "$OUT_DIR/ffmpeg-core.esm.js" "$OUT_DIR/ffmpeg-core.wasm"
fi
