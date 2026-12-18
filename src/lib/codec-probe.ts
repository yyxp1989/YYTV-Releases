import { parseMp4VideoResolution, parseTsVideoResolution, type MediaResolution } from './codec-parse';
import { runMediaTool } from './native-media-tool';

export async function inspectResolution(bytes: Uint8Array, container: 'mp4' | 'ts', signal: AbortSignal) {
  try {
    const native = await runMediaTool(['inspect', container], [bytes], async output => {
      let result = '';
      for await (const chunk of output) {
        result += chunk;
        if (result.length > 256) throw Error('媒体探测结果无效');
      }
      return JSON.parse(result) as MediaResolution | null;
    }, signal);
    if (native) return native;
  } catch { signal.throwIfAborted(); }
  return container === 'mp4' ? parseMp4VideoResolution(bytes) : parseTsVideoResolution(bytes);
}
