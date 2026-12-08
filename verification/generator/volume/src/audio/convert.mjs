export async function convert(ffmpeg) {
  return ffmpeg.exec(['-i', 'input.wav', '-af', 'volume=0.5', '-ar', '24000', '-ac', '1', '-c:a', 'pcm_s16le', 'output.wav']);
}
