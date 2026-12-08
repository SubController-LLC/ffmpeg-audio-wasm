# Compare your browser core with version 0.1.0

The six fixtures contain synthetic audio. They cover stereo PCM16, PCM24, silence, IMA ADPCM in WAV, Opus in WebM, and AAC in MP4. The reference in `expected.json` records the channel count, sample rate, bit depth, PCM payload length, and SHA-256 of the PCM data from the published 0.1.0 core. This skips WAV container metadata. Use the checked-in samples for repeatable checks. To generate fresh fixtures, run `python3 verification/generate.py` with native FFmpeg installed. Different encoder versions can change compressed samples.

1. From the project root run `node unpack.mjs`, then `python3 -m http.server 8000 --bind 127.0.0.1`.
2. Open `http://localhost:8000/verification/`. A matching shared core reports 10 passing conversions.
3. Build a second core into a separate directory such as `dist-mastering/`. Open `http://localhost:8000/verification/?profile=mastering&core=../dist-mastering/ffmpeg-core.esm.js` to compare its four WAV conversions. Use `profile=voice-clone` for the six reference-audio conversions. Keep the JS and Wasm files side by side.

The browser reruns the selected commands in a module worker and verifies every PCM sample through its digest. These small fixtures supplement the larger Fire Lit AI format and filter comparison.

## Fire Lit AI measurements

The December 8, 2026 comparison used the commands from Fire Lit AI commit `d9d0933570dabd137ad223a586e227a4721bbb61` and the npm 0.1.0 core as reference. Size is the sum of the JavaScript loader and Wasm, each compressed separately at Brotli quality 9. The larger comparison included the site's mastering demo, legacy WAV and AIFF-C, browser recordings, and MP4/MOV audio tracks.

| Build | Compressed bytes | Matching processing cases |
| --- | ---: | ---: |
| Published 0.1.0 reference | 1,534,857 | 50 reference outputs |
| Mastering | 1,369,439 | 26/26 |
| Voice clone | 1,514,150 | 24/24 |
| Shared | 1,534,370 | 50/50 |
| Voice clone with explicit AAC input | 528,546 | 4/4 AAC cases |

Each match checks the entire output PCM payload and its format. The two-pass mastering tests also compared the first-pass input loudness reading. ALAC in M4A decoded with the broad voice profile and failed with the expected missing-decoder error on the AAC-only build. Voice clone cases cover reference preprocessing up to WAV export.
