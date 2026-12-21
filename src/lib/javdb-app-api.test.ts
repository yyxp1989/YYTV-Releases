import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { appAnimeRanking, appLogin, appLogout, appLookupFilm, appMovieCandidate, appMovieRanking, appRankMovieDetails, appSignature, appStatus, fetchAppCaptcha, JavDbAppAuthError } from './javdb-app-api';
import { addAccount } from './javdb-accounts';
import { JavDbRateLimitError } from './adult-metadata';
import { resetAdultProviderCache } from './adult-metadata-cache';
import { JavDbMetadataMemo } from './javdb-metadata-memo';
import { lookupAdultMetadata } from './adult-metadata-providers';
import { POST as postAppLogin } from '@/app/api/javdb-app/route';
import { POST as postAppCaptcha } from '@/app/api/javdb-app/captcha/route';

vi.mock('@/lib/api-guard', async original => ({
  ...await original<typeof import('@/lib/api-guard')>(),
  guardRequest: () => null,
}));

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

  it('用榜单 ID 获取无番号动漫详情，跳过番号搜索', async () => {
    const dir = await tempProfile();
    await writeFile(path.join(dir, 'javdb-app.json'), JSON.stringify({ token: 'x'.repeat(40), savedAt: 0 }));
    const upstream = vi.fn(async (url: string) => {
      expect(new URL(url).pathname).toBe('/api/v4/movies/rank-84');
      return json({ success: 1, data: { movie: { title: '榜单样例', release_date: '2026-08-27' } } });
    });
    vi.stubGlobal('fetch', upstream);
    expect(await appRankMovieDetails('rank-84', new AbortController().signal)).toMatchObject({
      id: 'javdb:rank-84', title: '榜单样例', date: '2026-08-27',
    });
    expect(upstream).toHaveBeenCalledTimes(1);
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

  it('榜单、源库和标签任务复用同一份完整详情，并隔离登录会话', async () => {
    const dir = await tempProfile();
    const session = (token: string) => writeFile(path.join(dir, 'javdb-app.json'), JSON.stringify({ token: token.repeat(40), savedAt: 0 }));
    await session('x');
    const row = { id: 'shared', number: 'TEST-220', title: '完整资料' };
    const movie = { ...row, origin_title: '原名', release_date: '2024-06-01', cover_url: 'https://images.example/cover.jpg',
      duration: 32, maker_name: '片商', series_name: '系列', score: 4.5, tags: ['样本标签'],
      actors: [{ name: '演员' }], summary: '简介', episodes: 2 };
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const target = new URL(url);
      calls.push(target.pathname);
      if (target.pathname === '/api/v1/rankings/playback' || target.pathname === '/api/v2/search')
        return json({ success: 1, data: { movies: [row] } });
      expect(target.pathname).toBe('/api/v4/movies/shared');
      return json({ success: 1, data: { movie } });
    }));
    const signal = AbortSignal.timeout(5000);
    await appMovieRanking('weekly', signal);
    const [film, details, tags] = await Promise.all([
      appLookupFilm('TEST-220', signal), appRankMovieDetails('shared', signal),
      lookupAdultMetadata({ section: 'movie', mode: 'tags', number: 'TEST-220' }, signal, false, 'app'),
    ]);
    expect(film).toEqual(details);
    expect(film).toMatchObject({ number: 'TEST-220', title: '完整资料', aliases: ['原名'], cover: movie.cover_url, synopsis: '简介',
      date: '2024-06-01', year: '2024', duration: '32 分钟', episodes: 2, studio: '片商', series: '系列', score: 4.5,
      cast: ['演员'], tags: ['样本标签'] });
    expect(tags.tags).toEqual(['样本标签']);
    expect(calls).toEqual(['/api/v1/rankings/playback', '/api/v4/movies/shared']);
    await session('y');
    expect(await appLookupFilm('TEST-220', signal)).toEqual(film);
    expect(calls.slice(2)).toEqual(['/api/v2/search', '/api/v4/movies/shared']);
    resetAdultProviderCache('movie');
    expect(await appLookupFilm('TEST-220', signal)).toEqual(film);
    expect(calls.slice(4)).toEqual(['/api/v2/search', '/api/v4/movies/shared']);
  });

  it('合并并发的同词搜索和详情，取消一个任务时另一个任务继续', async () => {
    const dir = await tempProfile();
    await writeFile(path.join(dir, 'javdb-app.json'), JSON.stringify({ token: 'x'.repeat(40), savedAt: 0 }));
    const searchStarted = Promise.withResolvers<void>();
    const searchResponse = Promise.withResolvers<Response>();
    const upstream = vi.fn(async (url: string) => {
      if (new URL(url).pathname === '/api/v2/search') {
        searchStarted.resolve();
        return searchResponse.promise;
      }
      return json({ success: 1, data: { movie: { number: 'TEST-221', title: '样本影片' } } });
    });
    vi.stubGlobal('fetch', upstream);
    const read = vi.spyOn(JavDbMetadataMemo.prototype, 'read');
    const controller = new AbortController();
    const first = expect(appLookupFilm('TEST-221', controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    const second = appLookupFilm('TEST-221', AbortSignal.timeout(5000));
    await searchStarted.promise;
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    controller.abort();
    await first;
    searchResponse.resolve(json({ success: 1, data: { movies: [{ id: 'sample', number: 'TEST-221' }] } }));
    expect(await second).toMatchObject({ number: 'TEST-221' });
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it('启动检查和榜单在会话缺失或过期时都不会自动登入已保存账号', async () => {
    const dir = await tempProfile();
    await addAccount('fixture', 'secret');
    const upstream = vi.fn();
    vi.stubGlobal('fetch', upstream);
    const signal = AbortSignal.timeout(5000);
    const status = () => postAppLogin(new Request('https://yytv.example/api/javdb-app', {
      method: 'POST', body: JSON.stringify({ ensure: true }),
    }));
    expect(await (await status()).json()).toEqual({ configured: false });
    await expect(appMovieRanking('weekly', signal)).rejects.toBeInstanceOf(JavDbAppAuthError);
    await expect(appAnimeRanking(signal)).rejects.toBeInstanceOf(JavDbAppAuthError);
    const expired = 'header.' + Buffer.from(JSON.stringify({ exp: 1 })).toString('base64url') + '.signature';
    await writeFile(path.join(dir, 'javdb-app.json'), JSON.stringify({ token: expired, savedAt: 0, username: 'fixture' }));
    expect(await (await status()).json()).toMatchObject({ configured: false });
    await expect(appLookupFilm('SSIS-589', signal)).rejects.toThrow('JavDB 登录已过期');
    expect(upstream).not.toHaveBeenCalled();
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

  it('APP-API 榜单：高评价影片榜与动漫发布时间倒序', async () => {
    const dir = await tempProfile();
    await writeFile(path.join(dir, 'javdb-app.json'), JSON.stringify({ token: 'x'.repeat(40), username: 'u', savedAt: 0 }));
    const requested: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      requested.push(String(url));
      if (String(url).includes('/api/v1/rankings/playback')) {
        return json({ success: 1, data: { movies: [
          { id: 'a1', number: 'SSIS-589', title: '高评价样本', cover_url: 'https://c.example/1.jpg', release_date: '2024-01-01' },
        ] } });
      }
      if (String(url).includes('/api/v1/movies/tags')) {
        return json({ success: 1, data: { movies: [{ id: 'a2', number: 'GLOD-158', title: '动漫样本', thumb_url: 'https://c.example/2.jpg' }] } });
      }
      return json({}, 404);
    }));
    const movie = await appMovieRanking('weekly', new AbortController().signal);
    expect(movie).toMatchObject({ origin: 'JavDB 高评价', period: '周榜' });
    expect(movie.entries[0]).toMatchObject({ id: 'a1', number: 'SSIS-589', title: '高评价样本', cover: 'https://c.example/1.jpg', date: '2024-01-01', position: 1 });
    const anime = await appAnimeRanking(new AbortController().signal);
    expect(anime).toMatchObject({ origin: 'JavDB 动漫', period: '最新发布' });
    expect(anime.entries[0]).toMatchObject({ number: 'GLOD-158', title: '动漫样本' });
    expect(requested.some(url => url.includes('filter_by=high_score') && url.includes('period=weekly'))).toBe(true);
    expect(requested.some(url => url.includes('sort_by=release') && url.includes('order_by=desc'))).toBe(true);
  });

  it('按页读取动漫榜，继续页只在上游返回满页时提供', async () => {
    const dir = await tempProfile();
    await writeFile(path.join(dir, 'javdb-app.json'), JSON.stringify({ token: 'x'.repeat(40), savedAt: 0 }));
    const calls: number[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const params = new URL(url).searchParams;
      const page = Number(params.get('page'));
      calls.push(page);
      expect(params.get('limit')).toBe('48');
      const movies = Array.from({ length: page === 13 ? 48 : 8 }, (_, i) => ({ id: `${page}-${i}`, title: '样例' }));
      return json({ success: 1, data: { movies, current_page: page } });
    }));
    const signal = new AbortController().signal;
    expect(await appAnimeRanking(signal, 13)).toMatchObject({ nextPage: 14 });
    const last = await appAnimeRanking(signal, 14);
    expect(last.entries).toHaveLength(8);
    expect(last.nextPage).toBeUndefined();
    expect(calls).toEqual([13, 14]);
  });

  it('显式登入指定账号会切换已有会话，按本地账号 ID 关联邮箱登录', async () => {
    await tempProfile();
    const first = (await addAccount('first', 'pass'))!.account;
    const second = (await addAccount('second@example.test', 'pass'))!.account;
    const usernames: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      expect(new URL(url).pathname).toBe('/api/v1/sessions');
      const username = new URLSearchParams(String(init?.body)).get('username') || '';
      usernames.push(username);
      return json({ success: true, data: { token: 't'.repeat(40), user: { username: username.split('@')[0] } } });
    }));
    const login = async (accountId: string) => postAppLogin(new Request('https://yytv.example/api/javdb-app', {
      method: 'POST', body: JSON.stringify({ loginSaved: true, accountId }),
    }));
    expect(await (await login(first.id)).json()).toMatchObject({ accountId: first.id, configured: true });
    expect(await (await login(second.id)).json()).toMatchObject({ accountId: second.id, username: 'second', configured: true });
    expect((await login('removed-account')).status).toBe(428);
    expect(await appStatus()).toMatchObject({ accountId: second.id, configured: true });
    expect(usernames).toEqual(['first', 'second@example.test']);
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

  it('APP-API 登录：取图形验证码，并在提交时带上 captcha/captcha_key', async () => {
    await tempProfile();
    const seen: { url: string; body: string }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      seen.push({ url: String(url), body: String(init?.body || '') });
      if (String(url).includes('/api/v1/auth/captcha')) {
        return json({ success: 1, data: { captcha_type: 'image', captcha_key: 'k'.repeat(32), image: 'R0lGOD', expires_in: 300 } });
      }
      if (String(url).includes('/api/v1/sessions')) return json({ success: 1, data: { token: 't'.repeat(40), user: { username: 'u' } } });
      return json({}, 404);
    }));
    const captcha = await fetchAppCaptcha();
    expect(captcha).toMatchObject({ captchaType: 'image', captchaKey: 'k'.repeat(32), image: 'R0lGOD', expiresIn: 300 });
    await appLogin('user', 'pass', undefined, { code: 'ab12', key: captcha.captchaKey });
    const loginBody = new URLSearchParams(seen.find(item => item.url.includes('/api/v1/sessions'))?.body || '');
    expect(loginBody.get('captcha')).toBe('ab12');
    expect(loginBody.get('captcha_key')).toBe('k'.repeat(32));
    expect(loginBody.get('username')).toBe('user');
    expect(seen.filter(item => item.url.includes('/api/v1/sessions'))).toHaveLength(1);
  });

  it('验证码由备用主机发放时，即使主站恢复，登录也只提交给发放主机', async () => {
    await tempProfile();
    const now = vi.spyOn(Date, 'now');
    const startedAt = Date.now();
    const captchaHosts: string[] = [];
    const loginHosts: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = new URL(input);
      if (url.pathname.endsWith('/auth/captcha')) {
        captchaHosts.push(url.origin);
        if (captchaHosts.length === 1) throw new Error('主站连接失败');
        return json({ success: 1, data: { captcha_key: 'mirror-key', image: 'R0lGOD', expires_in: 300 } });
      }
      loginHosts.push(url.origin);
      return json({ success: 1, data: { token: 't'.repeat(40) } });
    }));
    const captcha = await fetchAppCaptcha();
    now.mockReturnValue(startedAt + 61_000);
    await appLogin('user', 'pass', undefined, { code: 'ab12', key: captcha.captchaKey });
    expect(loginHosts).toEqual([captchaHosts[1]]);
  });

  it('验证码失效时在本机提示换图，避免发送无效的登录请求', async () => {
    await tempProfile();
    const now = vi.spyOn(Date, 'now');
    const startedAt = Date.now();
    const upstream = vi.fn(async () => json({ success: 1, data: { captcha_key: 'expiring-key', image: 'R0lGOD', expires_in: 1 } }));
    vi.stubGlobal('fetch', upstream);
    const captcha = await fetchAppCaptcha();
    now.mockReturnValue(startedAt + 2000);
    await expect(appLogin('user', 'pass', undefined, { code: 'ab12', key: captcha.captchaKey })).rejects.toThrow('验证码已失效');
    expect(upstream).toHaveBeenCalledTimes(1);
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

  it('后台检查尊重退出状态，已保存账号只能由用户重新登录', async () => {
    await tempProfile();
    await addAccount('fixture', 'secret');
    await addAccount('backup', 'secret');
    await appLogout();
    const post = (body: object) => postAppLogin(new Request('https://yytv.example/api/javdb-app', {
      method: 'POST', body: JSON.stringify(body),
    }));
    const fetchApp = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
    vi.stubGlobal('fetch', fetchApp);
    expect(await (await post({ ensure: true })).json()).toEqual({ configured: false, signedOut: true });
    expect(fetchApp).not.toHaveBeenCalled();
    const issueCaptcha = async (key: string) => {
      fetchApp.mockResolvedValueOnce(json({ success: 1, data: { captcha_key: key, image: 'R0lGOD' } }));
      const response = await postAppCaptcha(new Request('https://yytv.example/api/javdb-app/captcha', { method: 'POST' }));
      expect(await response.json()).toMatchObject({ captchaKey: key });
    };
    await issueCaptcha('first-fixture-key');
    fetchApp.mockResolvedValueOnce(json({ success: 0, action: 'InvalidCaptcha' }));
    expect((await post({ loginSaved: true, captcha: 'wrong', captchaKey: 'first-fixture-key' })).status).toBe(400);
    expect(fetchApp).toHaveBeenCalledTimes(2);
    expect(await (await post({ ensure: true })).json()).toEqual({ configured: false, signedOut: true });
    await issueCaptcha('second-fixture-key');
    fetchApp.mockImplementationOnce(async (_url, init) => {
      expect(new URLSearchParams(String(init?.body)).get('captcha')).toBe('ok');
      return json({ success: 1, data: { token: 'x'.repeat(40) } });
    });
    expect(await (await post({ loginSaved: true, captcha: 'ok', captchaKey: 'second-fixture-key' })).json())
      .toMatchObject({ configured: true, username: 'fixture' });
    expect(fetchApp).toHaveBeenCalledTimes(4);
  });

  it('无保存账号时后台返回未配置，手动登录提示添加 JavDB 账号', async () => {
    await tempProfile();
    const fetchApp = vi.fn();
    vi.stubGlobal('fetch', fetchApp);
    const post = (body: object) => postAppLogin(new Request('https://yytv.example/api/javdb-app', {
      method: 'POST', body: JSON.stringify(body),
    }));
    const background = await post({ ensure: true });
    expect(background.status).toBe(200);
    expect(await background.json()).toEqual({ configured: false });
    const manual = await post({ loginSaved: true });
    expect(manual.status).toBe(428);
    expect(await manual.json()).toEqual({ error: '尚未添加 JavDB 账号' });
    expect(fetchApp).not.toHaveBeenCalled();
  });

  it('JavDB 拒绝已保存的密码时，返回 JavDB 专用的登录提示状态', async () => {
    await tempProfile();
    const saved = (await addAccount('fixture', 'secret'))!.account;
    vi.stubGlobal('fetch', vi.fn(async () => json({ success: 0, action: 'InvalidPassword', message: 'JavDB 密码错误' })));
    const response = await postAppLogin(new Request('https://yytv.example/api/javdb-app', {
      method: 'POST', body: JSON.stringify({ loginSaved: true, accountId: saved.id }),
    }));
    expect(response.status).toBe(428);
    expect(await response.json()).toEqual({ error: 'JavDB 密码错误' });
  });

  it('动漫在 APP 登录后可用片名补全，并排除同名的不同年份或集数', async () => {
    const dir = await tempProfile();
    await writeFile(path.join(dir, 'javdb-app.json'), JSON.stringify({ token: 'x'.repeat(40), savedAt: 0 }));
    const calls: string[] = [];
    const fixtures = [
      { id: 'otherYear', number: 'TEST-104', title: '樣本動畫', release_date: '2020-04-11', episodes: 2 },
      { id: 'otherCut', number: 'TEST-105', title: '樣本動畫', release_date: '2024-04-11', episodes: 4 },
      { id: 'matched', number: 'TEST-106', title: '樣本動畫', release_date: '2024-06-01', episodes: 2,
        duration: 32, maker_name: '片商', series_name: '系列', score: 4.5, tags: ['样本标签'] },
      { id: 'another', number: 'TEST-107', title: '其他动画', release_date: '2024-04-11', episodes: 2 },
    ];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + 'x'.repeat(40));
      const target = new URL(url);
      calls.push(target.pathname);
      if (target.pathname === '/api/v2/search') return json({ success: 1, data: { movies: fixtures } });
      const movie = fixtures.find(row => target.pathname === '/api/v4/movies/' + row.id);
      if (!movie) throw new Error('unexpected fixture request');
      return json({ success: 1, data: { movie } });
    }));
    const signal = AbortSignal.timeout(5000);
    const input = { section: 'anime', title: '样本动画', year: '2024', episodes: 2, mode: 'auto' } as const;
    expect((await lookupAdultMetadata(input, signal, false, 'app')).matched).toMatchObject({
      number: 'TEST-106', date: '2024-06-01', duration: '32 分钟', episodes: 2, studio: '片商', series: '系列', score: 4.5,
      tags: ['样本标签'],
    });
    expect(calls).toEqual(['/api/v2/search', '/api/v4/movies/matched']);
    const manual = await lookupAdultMetadata({ section: 'anime', title: 'TEST-106', mode: 'manual' }, signal, false, 'app');
    expect(manual.candidates.map(candidate => candidate.number)).toEqual(['TEST-106']);
    expect(calls.slice(2)).toEqual(['/api/v2/search']);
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
      const lookup = appLogin('first', 'secret');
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
