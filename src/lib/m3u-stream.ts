import { createInterface } from 'node:readline';
import { parseM3u, resolveM3uChannel, type ExtinfContext } from './m3u-parser';
import { runMediaTool } from './native-media-tool';
import type { LiveChannel } from './types';

type Row = { name: string } | { url: string; context: ExtinfContext | null };

export async function parseM3uResponse(response: Response, baseUrl: string, signal: AbortSignal) {
  const body = response.body;
  if (!body || !process.env.LIBRETV_MEDIA_TOOLS_BIN) {
    const text = await response.text();
    return { name: text.match(/^#PLAYLIST:(.+)$/m)?.[1].trim() || undefined, channels: parseM3u(text, baseUrl), bytes: Buffer.byteLength(text) };
  }
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
  timeout.throwIfAborted();
  const reader = body.getReader();
  const cancelRead = () => { void reader.cancel().catch(() => {}); };
  timeout.addEventListener('abort', cancelRead, { once: true });
  let bytes = 0;
  async function* requestBody() {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        bytes += value.byteLength;
        yield value;
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  }
  try {
    const parsed = await runMediaTool(['playlist'], requestBody(), async output => {
      const lines = createInterface({ input: output, crlfDelay: Infinity });
      const seen = new Set<string>();
      const channels: LiveChannel[] = [];
      let name: string | undefined;
      try {
        for await (const line of lines) {
          const rows = JSON.parse(line) as Row[];
          for (const row of rows) {
            if ('name' in row) name = row.name || undefined;
            else {
              const channel = resolveM3uChannel(row.url, row.context, seen, baseUrl);
              if (channel) channels.push(channel);
            }
          }
        }
      } finally {
        cancelRead();
        lines.close();
      }
      return { name, channels };
    }, timeout);
    if (!parsed) throw new Error('直播订阅解析器不可用');
    return { ...parsed, bytes };
  } finally {
    timeout.removeEventListener('abort', cancelRead);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
