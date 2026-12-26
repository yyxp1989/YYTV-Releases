import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const manifest = JSON.parse(await fs.readFile(path.join(root, 'desktop/ocr/manifest.json'), 'utf8'));
const out = path.join(root, '.desktop/book-ocr'); await fs.mkdir(out, { recursive: true });
for (const item of manifest.assets) {
  const file = path.join(out, item.name), valid = data => data.length === item.bytes && crypto.createHash('sha256').update(data).digest('hex') === item.sha256;
  let cached; try { cached = await fs.readFile(file); } catch {}
  if (cached && valid(cached)) continue;
  let data;
  if (item.local) data = await fs.readFile(path.join(root, item.local));
  else {
    const response = await fetch(item.url, { signal: AbortSignal.timeout(120000) }); if (!response.ok) throw Error('OCR model download failed');
    const chunks = []; let size = 0; const reader = response.body.getReader();
    try { while (true) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > item.bytes) throw Error('OCR model too large'); chunks.push(value); } } finally { await reader.cancel().catch(() => {}); }
    data = Buffer.concat(chunks);
  }
  if (!valid(data)) throw Error('OCR asset checksum mismatch: ' + item.name);
  await fs.writeFile(file + '.part', data); await fs.rename(file + '.part', file);
}
for (const name of ['LICENSE-ddddocr.txt', 'LICENSE-onnxruntime.txt', 'ThirdPartyNotices-onnxruntime.txt']) await fs.copyFile(path.join(root, 'desktop/ocr', name), path.join(out, name));
console.log('Local book verification models prepared and checked.');
