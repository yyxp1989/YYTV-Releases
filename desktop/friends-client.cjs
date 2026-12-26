const { FriendsSession, TOKEN } = require('./friends-session.cjs');

const NETWORK_ERROR = '网络或服务连接异常，请稍后再试或联系开发者';
const PUBLIC_ACTIONS = new Set(['password-login', 'account-recover', 'account-register']);
const ACTIONS = new Set([
  ...PUBLIC_ACTIONS, 'status', 'logout', 'home', 'presence', 'profile', 'profile-update', 'devices', 'device-remove', 'account-begin',
  'friend-lookup', 'friend-request', 'friend-square', 'friend-auto', 'friend-alias', 'friend-remove', 'friend-block', 'friend-unblock',
  'circle-create', 'circle-update', 'circle-preview', 'circle-join', 'circle-info', 'circle-invite', 'circle-revoke-invite',
  'circle-invite-friend', 'circle-offer-respond', 'circle-review', 'circle-preference', 'circle-role', 'circle-transfer',
  'circle-remove', 'circle-leave', 'circle-delete', 'circle-rank',
  'achievement-state', 'achievement-profile', 'achievement-evidence', 'achievement-update',
  'share-index', 'share-edit', 'share-remove', 'feed', 'share', 'thread', 'note', 'note-delete', 'read', 'react', 'finished', 'finished-auto', 'finished-remove', 'recent-read',
]);

function serviceOrigin(value) {
  const url = typeof value === 'string' && URL.parse(value);
  if (!url || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
  if (url.protocol === 'https:' || url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname)) return url.origin;
  return null;
}

function friendsEndpoint(packaged, override) {
  return packaged ? 'https://connect.aicgart.win' : serviceOrigin(override);
}

async function limitedJson(response) {
  if (!response.body || Number(response.headers.get('content-length')) > 1_000_000) throw new Error('好友服务返回的数据过大');
  const reader = response.body.getReader();
  const parts = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 1_000_000) throw new Error('好友服务返回的数据过大');
      parts.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}

class FriendsClient {
  constructor({ origin, directory, legacyFile, fetch }) {
    this.origin = serviceOrigin(origin);
    this.session = new FriendsSession({ directory, origin: this.origin, legacyFile });
    this.fetch = fetch;
    this.token = null;
    this.signedOut = false;
    this.expired = false;
    this.ready = null;
    this.sessionChange = Promise.resolve();
  }

  async load() {
    const { token, signedOut, expired = false } = await this.session.load();
    this.expired = expired;
    this.token = token;
    this.signedOut = signedOut;
  }

  async save(token, expired = false) {
    try {
      await this.session.save(token, expired);
    } catch {
      throw new Error('无法保存本机好友登录状态，请检查资料目录后重试');
    }
    this.token = token;
    this.signedOut = !token;
    this.expired = expired;
  }

  async request(action, input, token) {
    // Older clients can only render film and series cards.
    const withLibrary = ['status', 'feed', 'share-index'].includes(action);
    const body = JSON.stringify(withLibrary ? { ...input, includeBooks: true } : input);
    if (Buffer.byteLength(body) > 32 * 1024) throw new Error('发送的内容过长');
    let response, data;
    try {
      response = await this.fetch(this.origin + '/v1/' + action, {
        method: 'POST', redirect: 'error', credentials: 'omit',
        headers: { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) },
        body, signal: AbortSignal.timeout(8000),
      });
      data = await limitedJson(response);
    } catch {
      throw new Error(NETWORK_ERROR);
    }
    if ((response.status >= 500 || response.status === 408) &&
        ['account-register', 'password-login', 'status', 'account-begin', 'retire-temporary'].includes(action)) {
      throw new Error(NETWORK_ERROR);
    }
    if (!response.ok) throw Object.assign(new Error(typeof data?.error === 'string'
      ? data.error.slice(0, 120) : '好友服务暂不可用'), { status: response.status });
    return data;
  }

  async retireTemporary(token) {
    const { retired } = await this.request('retire-temporary', {}, token);
    if (retired === true) await this.save(null);
    return retired === true;
  }

  async call(action, input = {}) {
    if (!ACTIONS.has(action) || !input || typeof input !== 'object' || Array.isArray(input)) throw new Error('无效的好友操作');
    if (!this.origin) {
      if (action === 'status') return { configured: false, account: null, unread: 0 };
      if (action === 'finished-auto') return { ok: true };
      throw new Error('好友服务尚未配置');
    }
    await (this.ready ??= this.load().catch(() => {
      this.ready = null;
      throw new Error('无法读取本机好友登录状态，请检查资料目录后重试');
    }));
    if (action === 'account-register' || action === 'password-login' || action === 'logout') {
      const pending = this.sessionChange.then(async () => {
        const previous = this.token;
        if (action === 'logout') {
          await this.save(null);
          if (previous) await this.request(action, {}, previous).catch(() => {});
          return { ok: true };
        }
        const registering = action === 'account-register';
        let data;
        try {
          if (registering && previous) {
            // Preserve pre-migration accounts with existing relationships.
            const current = await this.request('status', {}, previous);
            if (current.setup !== false) throw Object.assign(new Error('已有登录账号，请刷新后再试'), { status: 403 });
            if (!await this.retireTemporary(previous)) {
              await this.request('account-begin', { email: input.email, password: input.password }, previous);
              data = { account: current.account, token: previous };
            }
          }
          if (!data) {
            data = await this.request(action, { ...input, device: 'Mac' });
          }
        } catch (error) {
          if (registering && error.status === 409) throw new Error('该邮箱已注册，请直接登录');
          throw error;
        }
        if (!TOKEN.test(data?.token || '') || typeof data.account?.id !== 'string') throw new Error(NETWORK_ERROR);
        try {
          const verified = await this.request('status', {}, data.token);
          if (verified.setup !== true || verified.account?.id !== data.account.id) {
            throw new Error('登录账号未通过服务端确认，请重新登录');
          }
          data.account = verified.account;
          if (data.token !== previous) await this.save(data.token);
        } catch (error) {
          if (previous !== data.token) void this.request('logout', {}, data.token).catch(() => {});
          if (registering && error.message !== NETWORK_ERROR) throw new Error('账号已注册，登录未完成。' + error.message);
          throw error;
        }
        if (previous && previous !== data.token) void this.request('logout', {}, previous).catch(() => {});
        return { account: data.account };
      });
      this.sessionChange = pending.catch(() => {});
      return pending;
    }
    await this.sessionChange;
    const token = this.token;
    if (PUBLIC_ACTIONS.has(action)) return this.request(action, input);
    if (!token && action === 'status') return { configured: true, account: null, unread: 0, signedOut: this.signedOut, ...(this.expired && { expired: true }) };
    if (!token && action === 'presence') return { ok:true };
    if (!token && action === 'finished-auto') return { ok: true };
    if (!token) throw new Error('请登录 YYTV 账号');
    try {
      if (action === 'presence' && input.title) {
        const profile = await this.request('profile', {}, token);
        if (!profile.email || profile.watching !== true || this.token !== token) return { ok:true };
      }
      if (action === 'finished-auto') {
        const status = await this.request('status', {}, token);
        if (!status.setup || !status.auto || this.token !== token) return { ok: true };
      }
      const data = await this.request(action, input, token);
      if (this.token !== token) throw new Error('当前登录已变化');
      if (action !== 'status') return data;
      if (data.setup === false && data.account?.id) {
        const cleanup = this.sessionChange.then(async () => {
          if (this.token !== token) throw new Error('当前登录已变化');
          return this.retireTemporary(token);
        });
        this.sessionChange = cleanup.catch(() => {});
        if (await cleanup) return { configured: true, account: null, unread: 0, signedOut: true };
      }
      const unread = Math.max(0, data.unread - (data.unreadBy?.circles || 0));
      return { ...data, unread, configured: true };
    } catch (error) {
      if (error.status !== 401 || this.token !== token) throw error;
      const update = this.sessionChange.then(async () => {
        if (this.token === token) await this.save(null, true);
      });
      this.sessionChange = update.catch(() => {});
      await update;
      if (action === 'status') return { configured: true, account: null, unread: 0, signedOut: true, expired: true };
      throw error;
    }
  }
}
module.exports = { FriendsClient, serviceOrigin, friendsEndpoint };
