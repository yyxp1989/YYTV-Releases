import { describe, expect, it } from 'vitest';
import { parseSourceListText } from './source-list-input';

function hgPackage() {
  return JSON.stringify({
    schemaVersion: 1,
    manifest: {
      schemaVersion: 1, id: 'com.hghubx.huangguo', name: '黄果短剧', version: '1.0.9', apiVersion: '1',
      network: { origins: ['https://huangguoai.com'], mediaOrigins: ['https://huangguoai.com'], publishOrigins: [] },
      catalog: { channels: [{ id: 'ai-duanju', label: 'AI短剧', kind: 'video' }] },
    },
    code: 'module.exports = {};',
    updateUrls: ['https://cdn.jsdelivr.net/npm/hghg-src@latest/hg.json'],
  });
}

describe('hg.json 导入', () => {
  it('作为单条 hg 点播源导入，并保留插件描述', async () => {
    const payload = await parseSourceListText(hgPackage(), { sourceUrl: 'https://fastly.jsdelivr.net/npm/hghg-src@latest/hg.json' });
    expect(payload.name).toBe('黄果短剧');
    expect(payload.sources).toHaveLength(1);
    expect(payload.sources[0]).toMatchObject({
      name: '黄果短剧',
      url: 'https://fastly.jsdelivr.net/npm/hghg-src@latest/hg.json',
      hg: { id: 'com.hghubx.huangguo', origin: 'https://huangguoai.com', version: '1.0.9' },
    });
    expect(payload.liveSources).toEqual([]);
  });

  it('缺少 updateUrls 时用导入地址作为源地址', async () => {
    const raw = JSON.parse(hgPackage());
    delete raw.updateUrls;
    const payload = await parseSourceListText(JSON.stringify(raw), { sourceUrl: 'https://example.com/hg.json' });
    expect(payload.sources[0].url).toBe('https://example.com/hg.json');
  });
});
