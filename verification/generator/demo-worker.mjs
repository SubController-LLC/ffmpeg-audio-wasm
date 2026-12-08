import {convert as volume} from './volume/src/audio/convert.mjs';
import {convert as echo} from './echo/src/recording/convert.mjs';

self.onmessage = async ({data: {variant, core}}) => {
  try {
    const expected = (await (await fetch('./expected.json')).json())[variant];
    const response = await fetch('../fixtures/' + expected.fixture);
    if (!response.ok) throw Error('Fixture unavailable: ' + expected.fixture);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const ffmpeg = await (await import(core)).default();
    const ext = expected.fixture.split('.').pop();
    ffmpeg.FS.writeFile('input.' + ext, bytes);
    const convert = variant === 'volume' ? volume : echo;
    if (await convert({exec: args => ffmpeg.exec(...args)}) !== 0) throw Error('FFmpeg conversion failed');

    const wav = ffmpeg.FS.readFile('output.wav');
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    let format;
    for (let start = 12; start + 8 <= wav.length;) {
      const tag = String.fromCharCode(...wav.subarray(start, start + 4));
      const length = view.getUint32(start + 4, true);
      start += 8;
      if (start + length > wav.length) throw Error('Truncated WAV output');
      if (tag === 'fmt ') format = [view.getUint16(start, true), view.getUint16(start + 2, true),
        view.getUint32(start + 4, true), view.getUint16(start + 14, true)];
      if (tag === 'data') {
        const digest = await crypto.subtle.digest('SHA-256', wav.subarray(start, start + length));
        const hash = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
        if (hash !== expected.hash || length !== expected.bytes || JSON.stringify(format) !== JSON.stringify(expected.format)) {
          throw Error('PCM differs from the reference core');
        }
        self.postMessage({wav, message: 'PASS: output PCM matches the reference.'}, [wav.buffer]);
        return;
      }
      start += length + length % 2;
    }
    throw Error('Missing PCM data');
  } catch (error) {
    self.postMessage({error: String(error)});
  }
};
