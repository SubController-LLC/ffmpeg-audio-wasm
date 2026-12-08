const inputs = ['stereo.wav', 'pcm24.wav', 'silence.wav', 'legacy.wav', 'recording.webm', 'phone.mp4'];

function pcm(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let format;
  for (let pos = 12; pos + 8 <= bytes.length;) {
    const tag = String.fromCharCode(...bytes.subarray(pos, pos + 4));
    const size = view.getUint32(pos + 4, true);
    pos += 8;
    if (pos + size > bytes.length) throw Error('Truncated WAV');
    if (tag === 'fmt ') {
      format = [view.getUint16(pos, true), view.getUint16(pos + 2, true),
        view.getUint32(pos + 4, true), view.getUint16(pos + 14, true)];
    }
    if (tag === 'data' && format) return {format, data: bytes.subarray(pos, pos + size)};
    pos += size + size % 2;
  }
  throw Error('Missing PCM data');
}

self.onmessage = async ({data: {coreURL, profile}}) => {
  try {
    const {default: createCore} = await import(coreURL);
    const core = await createCore();
    const results = {};
    for (const name of inputs) {
      const response = await fetch('./fixtures/' + name);
      if (!response.ok) throw Error('Missing fixture ' + name);
      core.FS.writeFile(name, new Uint8Array(await response.arrayBuffer()));
      const jobs = [];
      if (profile !== 'mastering') jobs.push(['voice', ['-ss', '0.100', '-to', '0.700', '-ar', '24000', '-ac', '1']]);
      if (profile !== 'voice-clone' && name.endsWith('.wav')) {
        jobs.push(['master', ['-af', 'highpass=f=30,equalizer=f=320:t=o:w=1:g=-1.2,acompressor=ratio=2', '-ar', '48000']]);
      }
      for (const [mode, args] of jobs) {
        core.reset();
        if (core.exec('-i', name, ...args, 'output.wav') !== 0) throw Error('FFmpeg failed for ' + name);
        const {format, data} = pcm(core.FS.readFile('output.wav'));
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
        const hash = Array.from(digest, n => n.toString(16).padStart(2, '0')).join('');
        results[mode + '/' + name] = {format, bytes: data.length, sha256: hash};
        core.FS.unlink('output.wav');
      }
      core.FS.unlink(name);
    }
    self.postMessage({results});
  } catch (error) {
    self.postMessage({error: String(error)});
  }
};
