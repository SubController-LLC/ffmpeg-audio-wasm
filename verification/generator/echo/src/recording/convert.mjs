export async function convert(ffmpeg) {
  return ffmpeg.exec(['-i', 'input.mp4', '-af', 'aecho=0.8:0.9:60:0.4', '-ar', '24000', '-ac', '1', '-c:a', 'pcm_s16le', 'output.wav']);
}
