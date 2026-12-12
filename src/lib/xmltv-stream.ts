import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import type { EpgProgram } from './types';
import { decodeXmlText, parseXmltv } from './xmltv';

const MAX_INPUT_BYTES = 512 * 1024 * 1024;
const MAX_RESULT_BYTES = 64 * 1024 * 1024;

export async function parseXmltvBody(body: ReadableStream<Uint8Array>, windowMs: number,
  signal: AbortSignal, now = Date.now()) {
  const source = Readable.fromWeb(body as NodeReadableStream<Uint8Array>, { signal });
  let inputBytes = 0;
  async function* limited() {
    for await (const chunk of source) {
      inputBytes += chunk.byteLength;
      if (inputBytes > MAX_INPUT_BYTES) throw Error('节目单文件超出大小限制');
      yield chunk as Buffer;
    }
  }

  const executable = process.env.LIBRETV_XMLTV_BIN;
  if (!executable) {
    const chunks: Buffer[] = [];
    for await (const chunk of limited()) chunks.push(chunk);
    return { programmes: parseXmltv(Buffer.concat(chunks, inputBytes), windowMs, now), cacheBytes: inputBytes * 2 };
  }

  const child = spawn(executable, [String(now), String(windowMs)], { stdio: ['pipe', 'pipe', 'pipe'], signal });
  let diagnostic = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-512); });
  const exit = new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => {
      if (code === 0) resolve();
      else reject(Error(diagnostic.trim() || '节目单解析已中断'));
    });
  });

  let resultBytes = 0;
  const readProgrammes = async () => {
    const programmes = new Map<string, EpgProgram[]>();
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    try {
      for await (const line of lines) {
        resultBytes += Buffer.byteLength(line) + 1;
        if (resultBytes > MAX_RESULT_BYTES) throw Error('节目单索引超出大小限制');
        const program = JSON.parse(line) as EpgProgram;
        program.channelId = program.channelId.trim();
        program.title = decodeXmlText(program.title);
        if (!program.channelId || !program.title) continue;
        if (program.desc !== undefined) program.desc = decodeXmlText(program.desc);
        const entries = programmes.get(program.channelId);
        if (entries) entries.push(program);
        else programmes.set(program.channelId, [program]);
      }
    } finally { lines.close(); }
    for (const entries of programmes.values()) entries.sort((a, b) => a.start - b.start);
    return programmes;
  };

  const read = readProgrammes();
  const write = pipeline(limited(), child.stdin, { signal });
  try {
    const [programmes] = await Promise.all([read, write, exit]);
    return { programmes, cacheBytes: Math.max(inputBytes, resultBytes) * 2 };
  } catch (error) {
    child.kill();
    source.destroy();
    await Promise.allSettled([read, write, exit]);
    signal.throwIfAborted();
    if ((error as NodeJS.ErrnoException).code === 'EPIPE' && diagnostic) throw Error(diagnostic.trim());
    throw error;
  }
}
