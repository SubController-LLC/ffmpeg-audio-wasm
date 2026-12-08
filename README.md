# Audio-only FFmpeg for the browser

Extract the audio track from a phone video, convert a browser recording to WAV, or normalize loudness locally. This single-threaded ffmpeg.wasm core includes audio decoders, filters and WAV output. It runs inside a browser worker without cross-origin isolation.

The JavaScript and Wasm together take **1.53 MB at Brotli quality 9**. The original general-purpose core measured 8.40 MB under the same compression settings. Actual network transfer depends on your server’s compression settings.

## Install with npm

```sh
npm install @subcontroller/ffmpeg-audio-wasm
```

To install the tagged GitHub version directly, run `npm install github:SubController-LLC/ffmpeg-audio-wasm#v0.1.0`.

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
