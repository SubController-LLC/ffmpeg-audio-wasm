# Generate an audio FFmpeg Wasm package for your app

Scan the FFmpeg commands in your JavaScript or TypeScript app and compile a standalone npm package with the demuxers, encoders and filters those commands need. The generated package runs in a browser worker. Planning needs Node.js 18+; compilation uses Docker or a local Emscripten toolchain.

```sh
npx @subcontroller/ffmpeg-audio-wasm generate ./src --out ./generated/audio-core
npm install ./generated/audio-core
```

For example, an MP4-to-WAV command using `-af aecho=0.8:0.9:60:0.4` selects the MOV/MP4 demuxer, the echo filter and PCM WAV output. Input decoders stay broad to handle user uploads. Add `--input-codecs aac` when the application guarantees AAC input. For commands assembled at runtime the plan reports unresolved dependencies so you can declare them explicitly.

[Run the volume and echo test apps](verification/generator/README.md) to see how changing application code changes the resulting package.

## Dynamic core generator CLI

Generate a custom audio-only FFmpeg WebAssembly core and standalone installable npm package for **any** JS/TS application — without relying on hardcoded profiles.

The CLI recursively scans an arbitrary app directory (or file list) for FFmpeg call sites (`@ffmpeg/ffmpeg`, `@subcontroller/ffmpeg-audio-wasm` / `createCore().exec(...)`, custom wrapper helpers, `child_process` FFmpeg calls, `FS.writeFile`, `accept` attributes, MIME literals, and `MediaRecorder`), derives required FFmpeg components (`protocols`, `demuxers`, `muxers`, `encoders`, `decoders`, `parsers`, `filters`), and compiles a reproducible core using generated `./configure` flags inside the pinned Emscripten container.

### Two-stage workflow (plan-only -> plan-to-build)

Separating planning from compilation lets you inspect and verify `plan.json` locally or in CI without Docker, then run the reproducible build on a Docker or Emscripten GitHub Actions runner:

```sh
# 1. Plan-only (no Docker required): scan app and write plan.json + configure-flags.txt
npx @subcontroller/ffmpeg-audio-wasm plan ./path/to/my-app --out ./generated-core

# Or print the machine-readable plan directly to stdout
npx @subcontroller/ffmpeg-audio-wasm plan ./path/to/my-app --json > plan.json

# 2. Plan-to-build (Docker or inside emscripten/emsdk container): compile Wasm + standalone npm package
npx @subcontroller/ffmpeg-audio-wasm build --plan ./generated-core/plan.json --out ./generated-core
```

You can also run both steps in one command (`generate`), or stop after planning with `--plan-only`:

```sh
npx @subcontroller/ffmpeg-audio-wasm generate ./path/to/my-app --out ./generated-core
npx @subcontroller/ffmpeg-audio-wasm generate ./path/to/my-app --out ./generated-core --plan-only
```

### Runtime selection (`--runtime` / `--in-container`)

- `--runtime auto` (default): runs `build.sh` directly when `emcc` or `/emsdk/emsdk_env.sh` is present (e.g. a GitHub Actions job with `container: emscripten/emsdk:3.1.40@...`); otherwise invokes `docker run --rm --platform linux/amd64 ...` with the pinned Emscripten image.
- `--runtime docker`: always build inside the pinned Emscripten Docker container.
- `--in-container` (alias for `--runtime local`): invoke `build.sh --flags-file ...` directly inside an Emscripten container or CI runner.
- `--dry-run`: writes the standalone package scaffold (`package.json`, `plan.json`, `configure-flags.txt`, `licenses/`, `example/`, `README.md`) and prints the exact build command without running Docker/Emscripten.
- Safety: the scanner never executes project code, refuses to overwrite non-empty user directories or target source directories (unless `--force` is passed for a non-overlapping directory), and does not write partial plan files when unresolved dynamic-expression errors occur.

You can also pass a generated plan or flags file directly to [build.sh](build.sh) (independent of named profiles):

```sh
bash build.sh --plan ./plan.json --print-flags
bash build.sh --flags-file ./configure-flags.txt --print-flags
bash build.sh --plan ./plan.json ./dist
```

### Broad default input coverage vs explicit narrowing

- **Input decoders & parsers:** By default (`inputCodecPolicy: "broad"`), the generator includes the full native LGPL audio decoder suite (`pcm_*`, `adpcm_*`, `aac`, `alac`, `mp3`, `opus`, `vorbis`, `flac`, `ac3`, `eac3`, legacy RIFF/WAVE/AIFF/QuickTime codecs) and their required parsers so unknown user uploads do not silently fail. Pass `--input-codecs <csv>` (e.g. `--input-codecs aac,opus,pcm`) to narrow decoders and automatically retain only their parser dependencies.
- **Input demuxers:** Derived from static `-i` extensions, `-f` input flags, `writeFile(...)` filenames, `accept="..."` attributes, MIME strings, and `MediaRecorder`. When any input path is dynamic or extensionless (e.g. `-i inputFileName`), the generator conservatively includes broad default audio demuxers unless explicitly narrowed with `--demuxers <csv>`.

### Conservative handling of unknown dynamic expressions

Static builders such as template literals with numeric parameters (`` `loudnorm=I=${target}` ``), local array builders (`filters.push(...)` + `.join(',')`), ternaries, object codec maps, and cross-file wrapper helpers are resolved automatically.

When an FFmpeg filter graph, encoder, muxer, or command array cannot be statically determined, the planner emits actionable `file:line:col` diagnostics and exits non-zero by default rather than silently producing a broken core. Resolve dynamic call sites explicitly via CLI flags or a `--manifest` JSON file:

```sh
npx @subcontroller/ffmpeg-audio-wasm plan ./path/to/my-app \
  --filters loudnorm,acompressor,alimiter \
  --encoders pcm_s16le,pcm_s24le \
  --muxers wav,null \
  --plan-out ./plan.json
```

Or pass `--manifest ffmpeg-core.manifest.json`:

```json
{
  "packageName": "@myorg/my-app-ffmpeg-core",
  "packageVersion": "0.1.0",
  "inputCodecs": "aac,opus,pcm",
  "declarations": {
    "filters": ["loudnorm", "equalizer"],
    "muxers": ["wav"],
    "encoders": ["pcm_s16le"]
  }
}
```

Use `--allow-dynamic` to downgrade unresolved dynamic-expression errors to warnings while preserving all diagnostics in `plan.json`.

### Standalone package output layout

`build` / `generate` writes a self-contained, zero-dependency, LGPL-compliant ESM npm package ready for `npm install ./generated-core` or `npm pack`:

```text
generated-core/
  package.json          # Exports ".", "./ffmpeg-core.esm.js", "./ffmpeg-core.wasm", "./plan.json"
  plan.json             # Machine-readable plan (schemaVersion 1, sha256 fingerprint, diagnostics)
  configure-flags.txt   # Exact generated --enable-* configure flags
  README.md             # Generated summary of included components & toolchain pins
  LICENSE               # LGPL-2.1-or-later
  licenses/             # Third-party notices and upstream license texts
  example/convert-worker.js
  dist/
    ffmpeg-core.esm.js
    ffmpeg-core.wasm
    build-info.json     # Output artifact byte sizes and SHA-256 checksums
```

## Prebuilt core

The package also includes the shared Fire Lit audio core for existing integrations.

## Install with npm

```sh
npm install @subcontroller/ffmpeg-audio-wasm
```

To install the tagged GitHub version directly, run `npm install github:SubController-LLC/ffmpeg-audio-wasm#v0.3.0`.

To use the core without a bundler, copy the installed worker and both runtime assets into your public directory:

```sh
mkdir -p public/ffmpeg-audio
cp -R node_modules/@subcontroller/ffmpeg-audio-wasm/{dist,example,licenses} public/ffmpeg-audio/
```

Create a module worker at `/ffmpeg-audio/example/convert-worker.js` and send it a browser File as shown below. Both core files are included in the npm package. Serve the Wasm with the MIME type `application/wasm` and enable Brotli on the server for smaller downloads.

## Use the prebuilt core from a checkout

Run `node unpack.mjs` with Node.js 18 or later. It verifies both assets and writes them to `dist/`. Serve this directory over HTTP alongside `example/`, with the Wasm served as `application/wasm`. The included worker extracts the first audio track and returns a mono 16 kHz PCM WAV.

From a page at the project root, pass the File selected by a file input:

```js
const worker = new Worker('./example/convert-worker.js', { type: 'module' });
worker.onmessage = ({ data }) => {
  worker.terminate();
  if (data.error) throw new Error(data.error);
  const audio = document.querySelector('audio');
  const url = URL.createObjectURL(new Blob([data.wav], { type: 'audio/wav' }));
  audio.src = url;
  // Revoke the URL when the preview is removed.
};
worker.postMessage(fileInput.files[0]);
```

## Included formats

Inputs include WAV, AIFF, MP3, FLAC, Ogg, WebM and MP4/MOV audio (including legacy RIFF/WAVE, AIFF-C and QuickTime codecs). Support depends on the codec inside the container. Outputs include PCM WAV (16-bit, 24-bit, 32-bit integer or float) and the null sink for analysis. Filters include loudnorm, equalizer, acompressor, highpass, alimiter, volume, atrim and resampling. MP3 and AAC are supported for decoding only. See [profiles.mjs](profiles.mjs) for the full component lists.

## Build profiles

[build.sh](build.sh) supports three reproducible profiles defined in [profiles.mjs](profiles.mjs):

- `shared` (default): union of `mastering` and `voice-clone`; matches the default prebuilt core.
- `mastering`: Fire Lit AI Mastering — WAV/AIFF containers (with legacy RIFF/WAVE and AIFF-C codecs), `wav` + `null` muxers, PCM WAV encoders, and the mastering filter chain (`highpass`, `equalizer`, `acompressor`, `loudnorm`, `volume`, `alimiter`).
- `voice-clone`: Fire Lit AI Voice Clone — browser recordings and audio/video uploads (`wav`, `w64`, `aiff`, `caf`, `matroska`, `mov`, `mp3`, `ogg`, `flac`, `aac` + legacy codecs), `wav` muxer, `pcm_s16le` encoder, and trim/resample graph filters without mastering DSP.

Select a profile with `--profile <name>` or `FFMPEG_PROFILE=<name>` (omitting both builds `shared`):

```sh
# Inspect available profiles or resolved ./configure flags locally
bash build.sh --list-profiles
bash build.sh --print-flags --profile mastering

# Build the default shared core inside the pinned Emscripten container
docker run --rm --platform linux/amd64 -v "$PWD:/work" -w /work \
  emscripten/emsdk:3.1.40@sha256:c1e807a6e03ac5bd5b37bae2ace3c46c08579e2ddeb951037a3b8dac7067f2cc \
  bash build.sh /work/dist

# Build a specialized profile (mastering or voice-clone)
docker run --rm --platform linux/amd64 -v "$PWD:/work" -w /work \
  emscripten/emsdk:3.1.40@sha256:c1e807a6e03ac5bd5b37bae2ace3c46c08579e2ddeb951037a3b8dac7067f2cc \
  bash build.sh --profile voice-clone /work/dist-voice
```

### Opt-in input codec allowlist (`--input-codecs`)

By default each profile keeps the input codecs used by its supported containers. The voice-clone and shared profiles include both AAC and ALAC in MP4/MOV. The mastering profile accepts WAV and AIFF/AIFF-C. To build a smaller core with an explicit allowlist of native audio decoders, pass `--input-codecs <csv>` (or `FFMPEG_INPUT_CODECS=<csv>`). It applies independently of the selected profile's demuxers, muxers, encoders, and filters, and automatically retains only the parser dependencies needed by the chosen decoders:

```sh
# Example: voice-clone build narrowed to AAC input decoding (+ aac parser, PCM WAV output intact)
docker run --rm --platform linux/amd64 -v "$PWD:/work" -w /work \
  emscripten/emsdk:3.1.40@sha256:c1e807a6e03ac5bd5b37bae2ace3c46c08579e2ddeb951037a3b8dac7067f2cc \
  bash build.sh --profile voice-clone --input-codecs aac /work/dist-voice-aac

# Inspect supported decoders, wildcards, families, or resolved flags
bash build.sh --list-input-codecs
bash build.sh --print-flags --profile voice-clone --input-codecs aac,alac
```

Allowed `--input-codecs` tokens (comma-separated, non-empty):

- Exact native LGPL audio decoder names (e.g. `aac`, `alac`, `mp3`, `opus`, `vorbis`, `flac`, `pcm_s16le`, `adpcm_ima_wav`, `wmav2`, `amrnb`, `mace3`).
- Supported wildcards: `pcm_*`, `adpcm_*`.
- Documented families: `pcm` (`pcm_*`), `adpcm` (`adpcm_*`), `amr` (`amrnb`, `amrwb`), `mace` (`mace3`, `mace6`), `mpeg` (`mp1*`, `mp2*`, `mp3*`), `wma` (`wmalossless`, `wmapro`, `wmav1`, `wmav2`, `wmavoice`).

Unknown names, unsupported wildcards (such as `*` or `aac*`), and empty values are rejected.

Edit [profiles.mjs](profiles.mjs) to adjust components for a profile. To verify profile coverage against source commands and probed audio fixtures, run [analyze-profiles.mjs](analyze-profiles.mjs):

```sh
node analyze-profiles.mjs \
  --repo /path/to/fire-lit-ai-hp --ref origin/main \
  --fixtures /path/to/fixtures \
  --check
```

Source analysis reports the FFmpeg features it can identify in command arguments and source literals. Dynamic commands and the codecs in future uploads still require an explicit input policy and representative fixtures. The analyzer checks the selected build profile; a scan alone does not change its decoder list.

See [browser PCM verification](verification/README.md) to check synthetic audio against the published core.

## License

The build and example are distributed under LGPL-2.1-or-later. The FFmpeg core and included upstream components retain their respective licenses. See [LICENSE](LICENSE), [third-party notices](licenses/NOTICE.txt), and the exact upstream revisions in [build.sh](build.sh).
