import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { appLogin, appLogout, appLookupFilm, appMovieCandidate, appSignature, appStatus, JavDbAppAuthError } from './javdb-app-api';
import { addAccount } from './javdb-accounts';
import { JavDbRateLimitError } from './adult-metadata';

const dirs: string[] = [];
async function tempProfile() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'javdb-app-'));
  dirs.push(dir);
  vi.stubEnv('LIBRETV_METADATA_DIR', dir);
  return dir;
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

beforeEach(() => vi.stubEnv('JAVDB_APP_REQUEST_GAP_MS', '0'));

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

describe('JavDB APP-API', () => {
  it('jdsignature 按 ts.d2.md5(ts+d1) 生成', async () => {
    const { createHash } = await import('node:crypto');
    const ts = 1_700_000_000;
    const expected = `${ts}.lpw6vgqzsp.${createHash('md5').update(String(ts) + '71cf27bb3c0bcdf207b64abecddc970098c7421ee7203b9cdae54478478a199e7d5a6e1a57691123c1a931c057842fb73ba3b3c83bcd69c17ccf174081e3d8aa').digest('hex')}`;
    expect(appSignature(ts)).toBe(expected);
  });

  it('详情映射为候选：番号、封面、标签、演员、时长', () => {
    const candidate = appMovieCandidate({
      id: 7, number: 'SSIS-589', title: '标题', origin_title: 'Original',
      cover_url: 'https://c.example/a.jpg', release_date: '2024-01-02', duration: 130, score: '4.5',
      summary: '简介', maker_name: 'Maker', series_name: 'Series',
      tags: [{ id: 1, name: '标签一' }, '标签二'], actors: [{ id: 2, name: '演员' }],
    }, '7');
    expect(candidate).toMatchObject({
      id: 'javdb:SSIS-589', provider: 'javdb', number: 'SSIS-589', title: '标题', cover: 'https://c.example/a.jpg',
      date: '2024-01-02', year: '2024', duration: '130 分钟', studio: 'Maker', series: 'Series', score: 4.5,
      cast: ['演员'], tags: ['标签一', '标签二'], tagSource: 'JavDB',
    });
  });

  it('用 token 检索并核对番号后取详情', async () => {
    const dir = await tempProfile();
    await writeFile(path.join(dir, 'javdb-app.json'), JSON.stringify({ token: 'x'.repeat(40), username: 'u', savedAt: 0 }));
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).includes('/api/v2/search')) return json({ success: 1, data: { movies: [{ id: 'abc', number: 'SSIS-589', title: '命中' }], current_page: 1 } });
      if (String(url).includes('/api/v4/movies/abc')) return json({ success: 1, data: { movie: { id: 'abc', number: 'SSIS-589', title: '命中', tags: ['标签'], actors: [{ name: '演员' }] } } });
      return json({ success: 0, action: 'NotFound' }, 404);
    }));
    const candidate = await appLookupFilm('SSIS-589');
    expect(candidate).toMatchObject({ number: 'SSIS-589', title: '命中', tags: ['标签'], cast: ['演员'] });
  });

  it('无 token 时用账号库自动登录，跳过失败账号', async () => {
    const dir = await tempProfile();
    await writeFile(path.join(dir, 'javdb-accounts.json'), JSON.stringify({ version: 1, accounts: [
      { id: '1', username: 'first', password: 'bad', addedAt: 0 },
      { id: '2', username: 'second', password: 'good', addedAt: 1 },
    ] }));
    let sessions = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const href = String(url);
      if (href.includes('/api/v1/sessions')) {
        sessions += 1;
        const user = new URLSearchParams(String(init?.body || '')).get('username');
        return user === 'second'
          ? json({ success: 1, data: { token: 't'.repeat(40) } })
          : json({ success: 0, action: 'InvalidPassword', message: '密码错误' });
      }
      if (href.includes('/api/v2/search')) {
        expect((init?.headers as Record<string, string>)?.authorization).toBe('Bearer ' + 't'.repeat(40));
        return json({ success: 1, data: { movies: [{ id: 'abc', number: 'SSIS-589', title: '命中' }] } });
      }
      if (href.includes('/api/v4/movies/abc')) return json({ success: 1, data: { movie: { id: 'abc', number: 'SSIS-589', title: '命中' } } });
      return json({}, 404);
    }));
    const candidate = await appLookupFilm('SSIS-589');
    expect(candidate?.number).toBe('SSIS-589');
    expect(sessions).toBe(2);
  });

  it('串行间隔：两次请求之间至少等待配置的间隔', async () => {
    vi.stubEnv('JAVDB_APP_REQUEST_GAP_MS', '30');
    const dir = await tempProfile();
    await writeFile(path.join(dir, 'javdb-app.json'), JSON.stringify({ token: 'x'.repeat(40), username: 'u', savedAt: 0 }));
    const times: number[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      times.push(Date.now());
      if (String(url).includes('/api/v2/search')) return json({ success: 1, data: { movies: [{ id: 'abc', number: 'SSIS-589', title: '命中' }] } });
      if (String(url).includes('/api/v4/movies/abc')) return json({ success: 1, data: { movie: { id: 'abc', number: 'SSIS-589', title: '命中' } } });
      return json({}, 404);
    }));
    await appLookupFilm('SSIS-589');
    expect(times).toHaveLength(2);
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(25);
  });

  it('未登录时搜索抛鉴权错误；登录后写入 token', async () => {
    const dir = await tempProfile();
    vi.stubGlobal('fetch', vi.fn(async () => json({ success: 0, action: 'JWTVerificationError', message: '请登录' })));
    await expect(appLookupFilm('SSIS-589')).rejects.toBeInstanceOf(JavDbAppAuthError);

    vi.stubGlobal('fetch', vi.fn(async () => json({ success: 1, data: { token: 'a'.repeat(40) } })));
    const status = await appLogin('user', 'pass');
    expect(status.configured).toBe(true);
    const stored = JSON.parse(await readFile(path.join(dir, 'javdb-app.json'), 'utf8'));
    expect(stored.token).toBe('a'.repeat(40));
    await expect(appStatus()).resolves.toMatchObject({ configured: true, username: 'user' });
  });

  it('退出后保留账号，持久暂停自动登录，直到用户再次登录成功', async () => {
    const dir = await tempProfile();
    await addAccount('fixture', 'secret');
    const fetchApp = vi.fn(async () => json({ success: 1, data: { token: 'x'.repeat(40) } }));
    vi.stubGlobal('fetch', fetchApp);
    await appLogin('fixture', 'secret');
    await appLogout();
    expect(JSON.parse(await readFile(path.join(dir, 'javdb-app.json'), 'utf8'))).toEqual({ signedOut: true });
    await expect(appStatus()).resolves.toEqual({ configured: false, signedOut: true });
    await expect(appLookupFilm('SSIS-589')).rejects.toBeInstanceOf(JavDbAppAuthError);
    expect(fetchApp).toHaveBeenCalledTimes(1);

    fetchApp.mockResolvedValueOnce(json({ success: 0, action: 'InvalidPassword' }));
    await expect(appLogin('fixture', 'wrong')).rejects.toBeInstanceOf(JavDbAppAuthError);
    await expect(appLookupFilm('SSIS-589')).rejects.toBeInstanceOf(JavDbAppAuthError);
    expect(fetchApp).toHaveBeenCalledTimes(2);
    await expect(appLogin('fixture', 'secret')).resolves.toMatchObject({ configured: true });
  });

  it('退出使已发出的登录结果失效', async () => {
    await tempProfile();
    const response = Promise.withResolvers<Response>();
    const requested = Promise.withResolvers<void>();
    vi.stubGlobal('fetch', vi.fn(() => {
      requested.resolve();
      return response.promise;
    }));
    const login = appLogin('fixture', 'secret');
    const invalidated = expect(login).rejects.toBeInstanceOf(JavDbAppAuthError);
    await requested.promise;
    await appLogout();
    response.resolve(json({ success: 1, data: { token: 'x'.repeat(40) } }));
    await invalidated;
    await expect(appStatus()).resolves.toEqual({ configured: false, signedOut: true });
  });

  it('登录遇到 403 或 429 时阻止换账号、换域名及已排队请求，直到冷却结束', async () => {
    await tempProfile();
    await addAccount('first', 'secret');
    await addAccount('second', 'secret');
    let now = Math.floor(Date.now() / 1000) * 1000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const fetchApp = vi.fn<() => Promise<Response>>();
    vi.stubGlobal('fetch', fetchApp);
    for (const status of [403, 429]) {
      fetchApp.mockClear();
      const requested = Promise.withResolvers<void>();
      const response = Promise.withResolvers<Response>();
      fetchApp.mockImplementationOnce(() => {
        requested.resolve();
        return response.promise;
      });
      const lookup = appLookupFilm('SSIS-589');
      const limited = expect(lookup).rejects.toMatchObject({ retryAt: now + 600_000 });
      await requested.promise;
      const queued = expect(appLogin('second', 'secret')).rejects.toBeInstanceOf(JavDbRateLimitError);
      const retryAfter = status === 403 ? '600' : new Date(now + 600_000).toUTCString();
      response.resolve(new Response(null, { status, headers: { 'Retry-After': retryAfter } }));
      await Promise.all([limited, queued]);
      expect(fetchApp).toHaveBeenCalledTimes(1);
      await expect(appLogin('first', 'secret')).rejects.toBeInstanceOf(JavDbRateLimitError);
      expect(fetchApp).toHaveBeenCalledTimes(1);
      now += 601_000;
    }
    fetchApp.mockResolvedValueOnce(json({ success: 1, data: { token: 'x'.repeat(40) } }));
    await expect(appLogin('first', 'secret')).resolves.toMatchObject({ configured: true });
    expect(fetchApp).toHaveBeenCalledTimes(2);
  });
});
