import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';

export async function runMediaTool<T>(args: string[], input: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
  read: (output: NodeJS.ReadableStream) => Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  const bin = process.env.LIBRETV_MEDIA_TOOLS_BIN;
  if (!bin) return undefined;
  signal.throwIfAborted();
  const child = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'], signal });
  let diagnostic = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', data => { diagnostic = (diagnostic + data).slice(-512); });
  const exit = new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve() : reject(Error(diagnostic.trim() || '媒体助手处理失败')));
  });
  const readOutput = read(child.stdout);
  const write = pipeline(input, child.stdin, { signal });
  try {
    const [result] = await Promise.all([readOutput, write, exit]);
    return result;
  } catch (error) {
    child.kill();
    await Promise.allSettled([readOutput, write, exit]);
    signal.throwIfAborted();
    throw error;
  }
}
