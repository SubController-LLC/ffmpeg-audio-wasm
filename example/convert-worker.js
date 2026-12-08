import createCore from '../dist/ffmpeg-core.esm.js';

// Start a fresh worker for each conversion and terminate it after the reply.
self.onmessage = async ({ data: file }) => {
  try {
    const core = await createCore();
    core.FS.writeFile('input', new Uint8Array(await file.arrayBuffer()));
    const status = core.exec('-i', 'input', '-map', '0:a:0', '-vn', '-ar', '16000',
      '-ac', '1', '-c:a', 'pcm_s16le', 'output.wav');
    if (status !== 0) throw new Error('Could not decode the first audio track');
    const wav = core.FS.readFile('output.wav');
    self.postMessage({ wav }, [wav.buffer]);
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
