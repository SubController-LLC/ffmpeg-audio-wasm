"""Generate deterministic stereo PCM. Compressed fixtures use the host FFmpeg."""
import pathlib
import subprocess
import wave

out = pathlib.Path(__file__).parent / "fixtures"
out.mkdir(exist_ok=True)
rate = 24000
for name, width in [("stereo", 2), ("pcm24", 3), ("silence", 2)]:
    data = bytearray()
    for frame in range(rate):
        for period in (131, 79):
            triangle = abs(2 * (frame % period) - period)
            value = (triangle * 24000 // period - 12000) * (1 + frame // 12000)
            if name == "silence":
                value = 0
            data.extend((value << (8 * (width - 2))).to_bytes(width, "little", signed=True))
    with wave.open(str(out / (name + ".wav")), "wb") as f:
        f.setparams((2, width, rate, 0, "NONE", ""))
        f.writeframes(data)

for name, codec in [("legacy.wav", "adpcm_ima_wav"), ("recording.webm", "libopus"), ("phone.mp4", "aac")]:
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(out / "stereo.wav"),
                    "-map_metadata", "-1", "-c:a", codec, str(out / name)], check=True)
