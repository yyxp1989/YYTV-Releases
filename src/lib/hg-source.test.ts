import { describe, expect, it } from 'vitest';
import { hgChannelsToCategories, hgPayloadFromPackage, isAdultHgCatalog, isHgPackage, isHgSource, parseHgPackage, parseHgPackageText } from './hg-source';

function packageFixture(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    manifest: {
      schemaVersion: 1,
      id: 'com.hghubx.huangguo',
      name: '黄果短剧',
      version: '1.0.8',
      apiVersion: '1',
      network: { origins: ['https://huangguoai.com'], mediaOrigins: ['https://huangguoai.com'], publishOrigins: [] },
      catalog: { channels: [{ id: 'ai-duanju', label: 'AI短剧', kind: 'video' }, { id: 'posts', label: '吃瓜', kind: 'post' }] },
      media: { imageDecrypt: { algorithm: 'aes-128-cbc', key: 'f5d965df75336270', iv: '97b60394abc2fbe1' } },
      links: { videoIdPathPattern: '^/video/(\\d+)/?$' },
      capabilities: { search: true, playback: { hls: true, mp4: true } },
    },
    code: 'module.exports = { init() { return { ok: true }; } };',
    updateUrls: ['https://cdn.jsdelivr.net/npm/hghg-src@latest/hg.json'],
    ...overrides,
  };
}

describe('hg.json 插件包解析', () => {
  it('识别并规范化 HGhub 插件包', () => {
    const parsed = parseHgPackage(packageFixture());
    expect(parsed?.meta).toMatchObject({
      id: 'com.hghubx.huangguo', name: '黄果短剧', version: '1.0.8', apiVersion: '1',
      origin: 'https://huangguoai.com',
    });
    expect(parsed?.meta.channels).toEqual([
      { id: 'ai-duanju', label: 'AI短剧', kind: 'video' },
      { id: 'posts', label: '吃瓜', kind: 'post' },
    ]);
    expect(parsed?.meta.imageDecrypt).toEqual({ algorithm: 'aes-128-cbc', key: 'f5d965df75336270', iv: '97b60394abc2fbe1' });
    expect(parsed?.meta.videoIdPattern).toBe('^/video/(\\d+)/?$');
  });

  it('拒绝非 hg 包、非 https origin、空 code', () => {
    expect(isHgPackage({ sources: [] })).toBe(false);
    expect(parseHgPackage(packageFixture({ schemaVersion: 2 }))).toBeNull();
    expect(parseHgPackage(packageFixture({ code: '' }))).toBeNull();
    const insecure = packageFixture();
    (insecure.manifest.network as { origins: string[] }).origins = ['http://huangguoai.com'];
    expect(parseHgPackage(insecure)).toBeNull();
  });

  it('文本解析只接受 JSON', () => {
    expect(parseHgPackageText('not json')).toBeNull();
    expect(parseHgPackageText(JSON.stringify(packageFixture()))?.meta.name).toBe('黄果短剧');
  });

  it('转成单条点播源：url 取导入地址，缺省用 updateUrls', () => {
    const fromUrl = hgPayloadFromPackage(JSON.stringify(packageFixture()), 'https://fastly.jsdelivr.net/npm/hghg-src@latest/hg.json');
    expect(fromUrl?.sources).toHaveLength(1);
    expect(fromUrl?.sources[0].url).toBe('https://fastly.jsdelivr.net/npm/hghg-src@latest/hg.json');
    expect(fromUrl?.sources[0].hg?.origin).toBe('https://huangguoai.com');
    const fromDeclared = hgPayloadFromPackage(JSON.stringify(packageFixture()));
    expect(fromDeclared?.sources[0].url).toBe('https://cdn.jsdelivr.net/npm/hghg-src@latest/hg.json');
  });

  it('isHgSource 只认带 https origin 的源', () => {
    expect(isHgSource({ key: 'k', name: 'n', url: 'https://x/hg.json', hg: { origin: 'https://a.com' } as never })).toBe(true);
    expect(isHgSource({ key: 'k', name: 'n', url: 'https://x/hg.json' })).toBe(false);
  });

  it('当前黄果包把成人视频频道和原创都归入 H 分页', () => {
    const fixture = packageFixture();
    fixture.manifest.catalog.channels = [
      { id: 'ai-duanju', label: 'AI成人短剧', kind: 'video' },
      { id: 'original', label: '原创', kind: 'video' },
      { id: 'posts', label: '吃瓜', kind: 'post' },
    ];
    const meta = parseHgPackage(fixture)!.meta;
    expect(isAdultHgCatalog(meta)).toBe(true);
    expect(hgChannelsToCategories(meta).map(({ typeId, kind }) => [typeId, kind]))
      .toEqual([['ai-duanju', 'adult'], ['original', 'adult']]);
  });

  it('普通频道映射为剧集，帖子不属于点播目录', () => {
    const parsed = parseHgPackage(packageFixture());
    expect(parsed).not.toBeNull();
    expect(hgChannelsToCategories(parsed!.meta)).toEqual([
      { name: 'AI短剧', typeId: 'ai-duanju', kind: 'tv' },
    ]);
  });
});
