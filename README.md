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

Inputs include WAV, AIFF, MP3, FLAC, Ogg, WebM and MP4/MOV audio. Support depends on the codec inside the container. Outputs include PCM WAV (16-bit, 24-bit, 32-bit integer or float) and the null sink for analysis. Filters include loudnorm, equalizer, acompressor, highpass, alimiter, volume, atrim and resampling. MP3 and AAC are supported for decoding only. See the component list in [build.sh](build.sh) for the full profile.

## Rebuild or customize

Edit the enable flags in [build.sh](build.sh) to change the included codecs, containers or filters. Run this from the repository root:

```sh
docker run --rm --platform linux/amd64 -v "$PWD:/work" -w /work \
  emscripten/emsdk:3.1.40@sha256:c1e807a6e03ac5bd5b37bae2ace3c46c08579e2ddeb951037a3b8dac7067f2cc \
  bash build.sh /work/dist
```

## License

The build and example are distributed under LGPL-2.1-or-later. The FFmpeg core and included upstream components retain their respective licenses. See [LICENSE](LICENSE), [third-party notices](licenses/NOTICE.txt), and the exact upstream revisions in [build.sh](build.sh).
