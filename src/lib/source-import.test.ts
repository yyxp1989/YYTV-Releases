import { describe, expect, it } from 'vitest';
import { planSourceImport } from './source-import';
import { parseSourceListText, readSourceListText } from './source-list-input';
const state = () => ({ customAPIs: [{ key: 'manual', name: '原有名称', url: 'https://example.com/api', preferred: false }],
  envSources: [], selectedKeys: [], yellowFilter: true, liveSubscriptions: [], liveEnvSources: [], liveSelectedUrls: [],
  sourcePreferences: { 'https://example.com/api': false }, history: [{ title: '原记录', position: 120 }], follows: [{ title: '关注' }] });
describe('local source import', () => {
  it('merges canonical URLs without replacing stable keys, enable opt-outs or priority, and leaves unrelated data unchanged', () => {
    const before = state(), snapshot = JSON.stringify(before);
    const result = planSourceImport(before, { sources: [
      { name: '改名', url: 'https://EXAMPLE.com:443/api/', preferred: true },
      { name: '新源', url: 'https://new.example/api', preferred: true },
      { name: '新源重复', url: 'https://new.example/api/' },
      { name: '停用源', url: 'https://disabled.example/api', enabled: false },
      { name: '成人源', url: 'https://adult.example/api', isAdult: true },
    ], liveSources: [] });
    expect(result).toMatchObject({ vodCount: 3, duplicates: 2, liveCount: 0 });
    expect(result.patch.customAPIs[0]).toEqual(before.customAPIs[0]);
    expect(result.patch.selectedKeys).toEqual([result.patch.customAPIs[1].key, result.patch.customAPIs[3].key]);
    expect(result.patch).not.toHaveProperty('sourcePreferences'); expect(result.patch).not.toHaveProperty('history'); expect(result.patch).not.toHaveProperty('follows');
    expect(JSON.stringify(before)).toBe(snapshot);
    expect(planSourceImport({ ...before, ...result.patch }, { sources: result.patch.customAPIs, liveSources: [] }).vodCount).toBe(0);
  });
  it('imports live sources once without re-enabling previously disabled URLs', () => {
    const before = { ...state(), liveSubscriptions: [{ url: 'https://live.example/a.m3u', fromSubscriptions: [] }] };
    const result = planSourceImport(before, { sources: [], liveSources: [
      { name: '重复', url: 'https://LIVE.example:443/a.m3u' }, { name: '新直播', url: 'https://live.example/b.m3u' },
    ] });
    expect(result).toMatchObject({ liveCount: 1, duplicates: 1 });
    expect(result.patch.liveSelectedUrls).toEqual(['https://live.example/b.m3u']);
    expect(result.patch.liveSubscriptions[0]).toEqual(before.liveSubscriptions[0]);
  });
  it('keeps a new disabled live source disabled', () => {
    const result = planSourceImport(state(), { sources: [], liveSources: [
      { name: '停用直播', url: 'https://live.example/off.m3u', enabled: false },
    ] });
    expect(result.patch.liveSelectedUrls).toEqual([]);
    expect(result.patch.liveSubscriptions).toEqual([{ name: '停用直播', url: 'https://live.example/off.m3u', fromSubscriptions: [] }]);
  });
  it('parses standard source JSON but rejects arbitrary config backups and no usable items', async () => {
    expect((await parseSourceListText('{"sources":[{"name":"示例","url":"https://example.com/api"}]}')).sources).toHaveLength(1);
    await expect(parseSourceListText('{"name":"YYTV-Settings","data":{}}')).rejects.toThrow();
    await expect(parseSourceListText('{"sources":[{"name":"内网","url":"http://127.0.0.1/api"}]}')).rejects.toThrow();
  });
  it('bounds streamed bodies without Content-Length and rejects broken UTF-8', async () => {
    await expect(readSourceListText(new Response('x'.repeat(2 * 1024 * 1024 + 1)))).rejects.toThrow('2 MB');
    await expect(readSourceListText(new Response(new Uint8Array([0xff, 0xfe])))).rejects.toThrow();
  });
  it('retains a malformed legacy live entry without blocking valid additions or reusing deleted source IDs', () => {
    const before = { ...state(), liveSubscriptions: [{ url: 'legacy-invalid-url', fromSubscriptions: [] }] };
    const payload = { sources: [{ name: '新源', url: 'https://new.example/api' }], liveSources: [{ name: '新直播', url: 'https://live.example/list.m3u' }] };
    const plan = planSourceImport(before, payload);
    expect(plan.patch.liveSubscriptions[0].url).toBe('legacy-invalid-url');
    expect(plan.liveCount).toBe(1);
    expect(planSourceImport(before, payload).patch.customAPIs[1].key).not.toBe(plan.patch.customAPIs[1].key);
  });
});
