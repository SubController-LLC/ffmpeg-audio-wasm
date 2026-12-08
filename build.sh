#!/usr/bin/env bash
# Build the optimized, single-threaded, audio-only LGPL ffmpeg.wasm core shared by
# Fire Lit AI Mastering and Voice Clone.
#
# Intended to run INSIDE the official Linux AMD64 Emscripten SDK 3.1.40 container:
#   emscripten/emsdk:3.1.40@sha256:c1e807a6e03ac5bd5b37bae2ace3c46c08579e2ddeb951037a3b8dac7067f2cc
#
# Usage:
#   bash build.sh <output-dir>
#
# Outputs:
#   <output-dir>/ffmpeg-core.esm.js
#   <output-dir>/ffmpeg-core.wasm

set -euo pipefail

# Pinned upstream commits
readonly FFMPEG_WASM_COMMIT="71aa99d37c02a7b4c435275ca9ef50e612f6efa1"
readonly FFMPEG_COMMIT="4729204c17f756e186d622060088371d10b34f7e"
readonly EMSDK_IMAGE="emscripten/emsdk:3.1.40@sha256:c1e807a6e03ac5bd5b37bae2ace3c46c08579e2ddeb951037a3b8dac7067f2cc"

readonly FFMPEG_WASM_ARCHIVE_URL="https://codeload.github.com/ffmpegwasm/ffmpeg.wasm/tar.gz/${FFMPEG_WASM_COMMIT}"
readonly FFMPEG_ARCHIVE_URL="https://codeload.github.com/FFmpeg/FFmpeg/tar.gz/${FFMPEG_COMMIT}"

OUT_DIR="${1:-${OUT_DIR:-}}"
if [[ -z "$OUT_DIR" ]]; then
  echo "Usage: $0 <output-dir>" >&2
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

echo "==> Emscripten toolchain:"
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

# Match upstream ffmpeg.wasm production single-threaded compiler flags.
EXTRA_CFLAGS="${EXTRA_CFLAGS:--O3 -msimd128}"
CFLAGS_STR="${CFLAGS:-} ${EXTRA_CFLAGS}"
CFLAGS_STR="${CFLAGS_STR# }"
CXXFLAGS_STR="${CXXFLAGS:-$CFLAGS_STR}"
LDFLAGS_STR="${LDFLAGS:-} ${CFLAGS_STR} ${EXTRA_LDFLAGS:-}"

JOBS="${JOBS:-$(nproc 2>/dev/null || echo 4)}"

cd "$FFMPEG_DIR"

echo "==> Configuring FFmpeg (audio-only native LGPL, single-threaded)..."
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

  # MEMFS file I/O (+ pipe safety)
  --enable-protocol=file
  --enable-protocol=pipe

  # Demuxers for Mastering (WAV/AIFF) and Voice Clone (recordings + uploads)
  --enable-demuxer=wav
  --enable-demuxer=w64
  --enable-demuxer=aiff
  --enable-demuxer=caf
  --enable-demuxer=matroska
  --enable-demuxer=mov
  --enable-demuxer=mp3
  --enable-demuxer=ogg
  --enable-demuxer=flac
  --enable-demuxer=aac

  # Muxers: WAV output (Mastering + Voice Clone) and null sink (Mastering pass 1)
  --enable-muxer=wav
  --enable-muxer=null

  # Encoders: PCM WAV output (pcm_s16le is default for wav & null muxers)
  --enable-encoder=pcm_s16le
  --enable-encoder=pcm_s24le
  --enable-encoder=pcm_s32le
  --enable-encoder=pcm_f32le

  # Native LGPL audio decoders (no external libraries)
  --enable-decoder='pcm_*'
  --enable-decoder='adpcm_*'
  --enable-decoder=opus
  --enable-decoder=vorbis
  --enable-decoder=flac
  --enable-decoder=aac
  --enable-decoder=aac_latm
  --enable-decoder=alac
  --enable-decoder=mp3
  --enable-decoder=mp3float
  --enable-decoder=mp3adu
  --enable-decoder=mp3adufloat
  --enable-decoder=mp3on4
  --enable-decoder=mp3on4float
  --enable-decoder=mp2
  --enable-decoder=mp2float
  --enable-decoder=mp1
  --enable-decoder=mp1float
  --enable-decoder=ac3
  --enable-decoder=eac3
  --enable-decoder=gsm
  --enable-decoder=gsm_ms
  # Additional audio codecs permitted inside RIFF/WAVE, AIFF-C and QuickTime.
  --enable-decoder=acelp_kelvin,amrnb,amrwb,atrac3,dca,dfpwm,dvaudio,evrc,g723_1,g729
  --enable-decoder=iac,ilbc,imc,mace3,mace6,metasound,msnsiren,nellymoser,on2avc
  --enable-decoder=qcelp,qdm2,qdmc,sdx2_dpcm,sipr,sonic,speex,truehd,truespeech
  --enable-decoder=wmalossless,wmapro,wmav1,wmav2,wmavoice,xan_dpcm,xma1,xma2

  # Native audio parsers
  --enable-parser=aac
  --enable-parser=aac_latm
  --enable-parser=ac3
  --enable-parser=flac
  --enable-parser=gsm
  --enable-parser=mpegaudio
  --enable-parser=dca,g729,mlp
  --enable-parser=opus
  --enable-parser=vorbis

  # Audio filters: Mastering chain + Voice Clone trim/resample + FFmpeg auto-inserted graph filters
  --enable-filter=abuffer
  --enable-filter=abuffersink
  --enable-filter=aformat
  --enable-filter=aresample
  --enable-filter=atrim
  --enable-filter=anull
  --enable-filter=afifo
  --enable-filter=asetnsamples
  --enable-filter=highpass
  --enable-filter=equalizer
  --enable-filter=acompressor
  --enable-filter=loudnorm
  --enable-filter=volume
  --enable-filter=alimiter
)

emconfigure ./configure "${FFMPEG_CONF_FLAGS[@]}"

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
