import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import type { InferenceSession } from 'onnxruntime-node';
import manifest from '../../../desktop/ocr/manifest.json';
import { captchaVariants } from './captcha-preprocessing';
import { selectCaptchaCandidate, type CaptchaCandidate } from './captcha-candidates';
const models = new Map<string, Promise<{ session: InferenceSession; chars: string[] }>>();
let tail: Promise<unknown> = Promise.resolve();
async function model(beta: boolean) {
  const root = process.env.LIBRETV_BOOK_OCR_DIR || path.join(process.cwd(), '.desktop/book-ocr'), name = beta ? 'common.onnx' : 'common_old.onnx', charset = beta ? 'charset-beta.json' : 'charset-old.json', key = root + '/' + name;
  if (!models.has(key)) models.set(key, (async () => {
    const assets = await Promise.all([name, charset].map(async file => { const data = await fs.readFile(path.join(root, file)); const item = manifest.assets.find(a => a.name === file)!; if (data.length !== item.bytes || crypto.createHash('sha256').update(data).digest('hex') !== item.sha256) throw new Error('本地验证码模型校验失败'); return data; }));
    const ort = await import('onnxruntime-node');
    const session = await ort.InferenceSession.create(assets[0], { executionProviders: ['cpu'], intraOpNumThreads: 2, interOpNumThreads: 1, logSeverityLevel: 3 });
    return { session, chars: JSON.parse(assets[1].toString()) as string[] };
  })());
  try { return await models.get(key)!; } catch { models.delete(key); throw new Error('本地验证码识别暂不可用，请手动输入'); }
}
export async function recognizeCaptcha(png: Buffer, length: number, characters: string, signal: AbortSignal) {
  const task = tail.catch(() => {}).then(async () => {
    signal.throwIfAborted(); const ort = await import('onnxruntime-node'), allowed = new Set(characters);
    const metadata = await sharp(png).metadata();
    if (!metadata.width || !metadata.height || metadata.width / metadata.height * 64 > 2048) throw new Error('验证码比例无效');
    const candidates: CaptchaCandidate[] = [], variants = await captchaVariants(png);
    for (const beta of [false, true]) {
      const { session, chars } = await model(beta);
      for (const prepared of variants) {
        signal.throwIfAborted(); const meta = await sharp(prepared).metadata();
        const height = 64, width = Math.max(1, Math.floor(meta.width! * height / meta.height!));
        if (width > 2048) throw new Error('验证码比例无效');
        const data = await sharp(prepared).resize(width, height).greyscale().raw().toBuffer();
        const result = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', Float32Array.from(data, v => v / 127.5 - 1), [1, 1, height, width]) });
        const output = result[session.outputNames[0]], values = output.data as Float32Array, count = output.dims.at(-1)!;
        let text = '', last = 0; const scores: number[] = [];
        for (let t = 0; t < values.length / count; t++) {
          let best = 0, max = -Infinity;
          for (let c = 0; c < count; c++) if ((!c || allowed.has(chars[c])) && values[t * count + c] > max) { max = values[t * count + c]; best = c; }
          if (best && best !== last) { text += chars[best]; let sum = 0; for (let c = 0; c < count; c++) sum += Math.exp(values[t * count + c] - max); scores.push(1 / sum); }
          last = best;
        }
        if (text.length === length && scores.length) candidates.push({ text, model: beta ? 'beta' : 'old', score: Math.min(...scores) });
      }
    }
    signal.throwIfAborted(); return selectCaptchaCandidate(candidates);
  });
  tail = task.catch(() => {}); return task;
}
