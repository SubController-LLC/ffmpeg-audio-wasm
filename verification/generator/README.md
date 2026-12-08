# Run the generator against two small apps

Each app contains the FFmpeg command it runs. Generate its core from that same source, serve the repository locally, then click the conversion button. You can listen to the result and see whether the decoded PCM matches the reference hash obtained with the stock core.

From the repository root, with Docker running:

```sh
node bin/ffmpeg-audio-wasm.mjs generate verification/generator/volume --out verification/generator/volume/generated
node bin/ffmpeg-audio-wasm.mjs generate verification/generator/echo --out verification/generator/echo/generated
python3 -m http.server 8000 --bind 127.0.0.1
```

| App | Fixture and processing | Reference output |
| --- | --- | --- |
| [Volume](http://localhost:8000/verification/generator/volume/) | Halve the volume of a stereo WAV and resample to mono at 24 kHz | 48,000 PCM bytes |
| [Echo](http://localhost:8000/verification/generator/echo/) | Decode an MP4 audio track, apply the aecho filter and write mono WAV at 24 kHz | 52,032 PCM bytes |

The fixtures and reference hashes are checked in. Edit a command and regenerate its core to experiment. The displayed comparison still uses the original reference until you update it. To consume a generated package in another local project, run `npm install /absolute/path/to/generated` there.
