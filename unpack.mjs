import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { brotliDecompressSync } from 'node:zlib';
import { resolve } from 'node:path';

const hashes = {
  'ffmpeg-core.esm.js': '49223165a2a958ffb72594b450d9d7bb6ed38bc871b399b32499ddebfab39515',
  'ffmpeg-core.wasm': '3483e2d04e74fabe99894f2f0350d649f2fb14b854eb48611000508ee697b082',
};
const dest = resolve(process.argv[2] ?? 'dist');
await mkdir(dest, { recursive: true });
for (const [name, expected] of Object.entries(hashes)) {
  const packed = await readFile(new URL('./prebuilt/' + name + '.br', import.meta.url));
  const bytes = brotliDecompressSync(packed);
  if (createHash('sha256').update(bytes).digest('hex') !== expected) {
    throw new Error('Checksum mismatch for ' + name);
  }
  await writeFile(resolve(dest, name), bytes);
  console.log(name, bytes.length, 'bytes');
}
