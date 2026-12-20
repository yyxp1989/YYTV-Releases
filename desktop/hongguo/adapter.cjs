const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { Script } = require('node:vm');
const { inspectZip } = require('../update-manifest.cjs');
const { groups } = require('./rankings.json');
const { createDanmakuFrameGate } = require('./danmaku-frame.cjs');
const { coreMediaRecovery, coreRecoveryQualityIndices, createPlaybackHealthMonitor, playbackHealthRecovery } = require('./playback-health.cjs');
const { PROTOCOL } = require('../hongguo-bridge.cjs');

const run = promisify(execFile);
const diskFs = process.versions.electron ? require('original-fs').promises : fs;
const APP = '红果短剧.app';
const SIGNER = 'anchor apple generic and identifier "io.github.jackotom.hongguo-drama-mac" and certificate leaf[subject.OU] = "P68PJVP59P"';
const ADAPTER_REVISION = 77;

function isReservationSessionExpired(value) {
  if (!value || typeof value !== 'object') return false;
  const http = Number(value.status ?? value.response?.status);
  if (http === 401) return true;
  if (http >= 400 && http !== 403) return false;
  const data = value.data ?? value.response?.data;
  const codes = [value.code, value.status_code, value.error_code, data?.code, data?.status_code, data?.error_code];
  const explicitCode = codes.some(code => /^(?:401|(?:COOKIE|SESSION|LOGIN|ACCOUNT)(?:_IS)?_(?:EXPIRE[D]?|INVALID)|(?:NOT_LOGGED_IN|LOGIN_REQUIRED))$/i.test(String(code ?? '').trim()));
  if (explicitCode) return true;
  if (value.code != null && String(value.code).trim() === '0') return false;
  return [value.message, value.msg, value.description, value.status_msg, data?.message, data?.description, data?.error_msg]
    .some(message => typeof message === 'string' && /HTTP\s*401\b|(?:会话|登录态|登录状态|登录凭证|账号|cookie).{0,14}(?:过期|失效|无效|未通过.{0,6}验证|expired|invalid)|(?:expired|invalid)[_\s-]+(?:cookie|session)\b|\b(?:cookie|session)[_\s-]+(?:expired|invalid)\b|未登录|请重新登录/i.test(message));
}

function adaptAccountService(source) {
  source = replace(source, 'const { signedAccountRequest, requestJson }', 'const { fetchAppPlayUrl, signedAccountRequest, requestJson }');
  source = replace(source, 'async function accountJson(targetCredentials, apiPath, params = {}) {',
    'async function accountJson(targetCredentials, apiPath, params = {}, body = null, gzip = false) {');
  source = replace(source, 'signedAccountRequest(apiPath, params, identity);', 'signedAccountRequest(apiPath, params, identity, body, gzip);');
  source = replace(source, "method: 'GET', headers: { ...signed.headers, Cookie: targetCredentials.cookie },",
    "method: signed.body ? 'POST' : 'GET', data: signed.body, headers: { ...signed.headers, Cookie: targetCredentials.cookie },");
  source = replace(source, '      if (loginId && login && login.id !== loginId) return { success: true };',
    '      if (loginId && login?.id !== loginId) return { success: true, ignored: true };');
  source = replace(source, "      if (!login || login.id !== loginId) throw new Error('扫码会话已失效，请重新获取二维码');",
    "      if (!login || login.id !== loginId) return { success: true, status: 'cancelled' };");
  const logoutStart = source.indexOf('    async logout() {');
  const logoutEnd = source.indexOf('\n    },', logoutStart);
  if (logoutStart < 0 || logoutEnd < 0) throw new Error('红果账号退出适配点已变化');
  const logout = source.slice(logoutStart, logoutEnd);
  const clearAccount = '  function clearAccount() {' + logout.slice('    async logout() {'.length)
    .replace(/^      /gm, '    ') + '\n  }';
  source = replace(source, logout, '    async logout() { return clearAccount();');
  source = replace(source, '  async function verify(targetCredentials) {', `  ${isReservationSessionExpired.toString()}

${clearAccount}

  function expireAccount() {
    clearAccount();
    onAccountExpired();
  }

  async function requestReservation(current, accountId, request) {
    let response;
    try { response = await request(); }
    catch (error) {
      if (!isReservationSessionExpired(error)) throw error;
      response = error;
    }
    if (current !== credentials || profile?.id !== accountId) throw new Error('红果账号已变化');
    if (isReservationSessionExpired(response)) {
      expireAccount();
      return { sessionExpired: true };
    }
    return { payload: response };
  }

  async function verify(targetCredentials) {`);
  source = replace(source,
    "    return parsePassportProfile(await webJson('/passport/account/info/v2/', {}, new CookieJar(targetCredentials.cookie)));",
    `    const response = await webJson('/passport/account/info/v2/', {}, new CookieJar(targetCredentials.cookie));
    if (isReservationSessionExpired(response)) throw Object.assign(new Error('红果账号会话已过期'), { code: 'SESSION_EXPIRED' });
    return parsePassportProfile(response);`);
  source = replace(source, '  async function restore() {', '  async function restore() {\n    const token = generation;');
  source = replace(source, '      const token = generation;\n      const cachedProfile', '      const cachedProfile');
  source = replace(source, String.raw`          const message = safeMessage(error);
          if (!/会话过期|登录态未通过|账号编号无效|HTTP\s*(?:401|403)/i.test(message)) return;
          credentials = null;
          profile = null;
          restorePromise = Promise.resolve(publicAccount());
          try { sessionStore.clear(); } catch {}
          onAccountExpired();`, '          if (isReservationSessionExpired(error)) expireAccount();');
  source = replace(source, "      return { success: true, signedIn: false, account: null, error: safeMessage(error, '上次登录暂时无法恢复') };",
    `      if (token !== generation) return publicAccount();
      if (isReservationSessionExpired(error)) {
        expireAccount();
        return publicAccount();
      }
      return { success: true, signedIn: false, account: null, error: safeMessage(error, '上次登录暂时无法恢复') };`);
  source = replace(source, '    async refreshHistory() {', `    async getYYTVPlaybackAccess() {
      const restored = await ensureRestored();
      const current = credentials;
      if (!current || !profile) {
        if (restored.error) throw Object.assign(new Error('红果登录状态暂时无法读取，请在账号设置中重新登录'),
          { code: 'ACCOUNT_UNAVAILABLE', accountPlaybackBlocked: true });
        return null;
      }
      const isCurrent = () => current === credentials && !!profile;
      const requireCurrent = () => {
        if (!isCurrent()) throw Object.assign(new Error('红果账号已变化，请重试本集'),
          { code: 'ACCOUNT_CHANGED', accountPlaybackBlocked: true });
      };
      const headers = () => {
        requireCurrent();
        return { Cookie: current.cookie, ...(typeof current.token === 'string' && current.token ? { 'x-tt-token': current.token } : {}) };
      };
      const scope = String(generation);
      return {
        scope, isCurrent, requireCurrent,
        async lookup(vid, _seriesId, options) {
          requireCurrent();
          try {
            const result = await fetchAppPlayUrl(vid, { ...options, accountScope: scope }, headers);
            requireCurrent();
            return result;
          } catch (error) {
            requireCurrent();
            const status = Number(error.status ?? error.businessCode);
            if (status === 401) error.message = '红果登录会话未通过播放验证，请在账号设置中重新登录';
            if (status === 403) error.message = '红果拒绝了本次账号取源';
            if (status === 429) error.message = '红果请求过于频繁，请稍后重试';
            if ([401, 403, 429].includes(status) || /^(?:BUSINESS_REJECTED|DEVICE_REGISTRATION_FAILED|SECURITY_BLOCKED|EMPTY_RESPONSE|QUALITY_UNAVAILABLE|NO_COMPATIBLE_SOURCE|MISSING_MODEL)$/.test(error.code || '')) {
              error.accountPlaybackBlocked = true;
            }
            throw error;
          }
        },
      };
    },

    async readYYTVLibrary(kind, accountId) {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile || profile.id !== accountId) throw new Error('红果账号已变化');
      let payload;
      if (kind === 'favorites') {
        payload = await accountJson(current, '/reading/bookapi/bookshelf/video/info/v1/');
      } else if (kind === 'pending' || kind === 'online') {
        const response = await requestReservation(current, accountId, () => accountJson(current, '/reading/user/subscribe/list/v0/', {
          offset: '0', limit: '20', is_online: String(kind === 'online'), tab_type: '13',
          subscribe_order_type: '0', swipe_type: '0', need_calendar_schema: 'false', subscribe_offset: '0',
        }));
        if (response.sessionExpired) return { success: false, accountId, sessionExpired: true };
        payload = response.payload;
      } else throw new Error('红果账号列表类别无效');
      if (current !== credentials || profile?.id !== accountId) throw new Error('红果账号已变化');
      return { success: true, accountId, payload };
    },

    async writeYYTVLibrary(kind, accountId, targetId, enabled) {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile || profile.id !== accountId) throw new Error('红果账号已变化');
      if (typeof targetId !== 'string' || !/^[1-9]\\d{0,29}$/.test(targetId)) throw new Error('红果作品编号无效');
      let payload;
      if (kind === 'favorites' && typeof enabled === 'boolean') {
        const entry = { book_id: targetId, book_type: 2, modify_time: Date.now(), video_shelf_operate_type: enabled ? 0 : 1 };
        if (!enabled) entry.group_name = '';
        const body = { is_cancelled: false, update_bookshelf_video_list: [entry] };
        if (enabled) body.shark_extra = { enter_from: 'MainFragmentActivity', previous_page: '', page_list: 'MainFragmentActivity',
          is_active_behavior: 'true', inactive_type: '0' };
        payload = await accountJson(current, '/reading/bookapi/bookshelf/video/update/v1/', {}, JSON.stringify(body));
      } else if (kind === 'reserve' && enabled === true && BigInt(targetId) <= 9223372036854775807n) {
        const body = '{"item_id":' + targetId + ',"item_type":3,"op_type":1,"subscribe_source":0}';
        const response = await requestReservation(current, accountId,
          () => accountJson(current, '/reading/bookapi/search/uncover_subscribe/v1/', {}, body, true));
        if (response.sessionExpired) return { success: false, accountId, sessionExpired: true };
        payload = response.payload;
      } else throw new Error('红果账号操作无效');
      if (current !== credentials || profile?.id !== accountId) throw new Error('红果账号已变化');
      return { success: payload?.code != null && Number(payload.code) === 0, accountId };
    },

    async refreshHistory() {`);
  return adaptAccountProgress(source);
}

function adaptAccountProgress(source) {
  source = replace(source, 'function createAccountService({',
    "const { AccountProgress, progressPayloads, remoteProgressTimes } = require('./yytv-account-progress.cjs');\n\nfunction createAccountService({");
  source = replace(source, '  let historyLoaded = false;', '  let historyLoaded = false;\n  let historyReadAt = 0;');
  source = replace(source, '  const publicAccount = extra => ({\n    success: true, signedIn: !!profile, account: profile ? { ...profile } : null, ...extra,\n  });', `  const historyPath = '/reading/bookapi/read_history/list/v1/';
  const readHistory = (current, signal) => accountJson(current, historyPath, {
    book_type: '2', limit: '0', offset: '0', last_min_read_timestamp_ms: '0',
    full_field: 'true', is_first_load: 'true', query_soft_deleted: 'false',
  }, null, false, signal);

  const progress = new AccountProgress({
    directory: path.join(path.dirname(filePath), 'AccountProgress'),
    now,
    async readCloud(accountId, signal) {
      const current = credentials;
      const payload = await progressRequest(current, accountId, signal, () => readHistory(current, signal));
      const data = responseData(payload);
      if (!Array.isArray(data.data_list)) throw new Error('APP 观看记录格式已变化');
      return remoteProgressTimes(data.data_list);
    },
    async upload(accountId, rows, signal) {
      const current = credentials;
      const { progress: records, history: updates } = progressPayloads(rows);
      const write = async (apiPath, body) => {
        const payload = await progressRequest(current, accountId, signal,
          () => accountJson(current, apiPath, {}, JSON.stringify(body), false, signal));
        const code = payload?.code ?? payload?.status_code ?? payload?.Code;
        const status = Number(code);
        const success = code != null ? status === 0 : /^success$/i.test(payload?.message ?? '');
        if (!success ||
            (Array.isArray(payload.data?.update_fail_datas) && payload.data.update_fail_datas.length)) {
          throw Object.assign(new Error('红果未确认观看进度同步'), { status });
        }
      };
      await write('/reading/bookapi/read_progress/upload/v1/', records);
      await write('/reading/bookapi/read_history/update/v1/', updates);
      historyReadAt = 0;
    },
  });

  async function progressRequest(current, accountId, signal, run) {
    signal.throwIfAborted();
    if (!current || current !== credentials || profile?.id !== accountId) throw new Error('红果账号已变化');
    const result = await requestReservation(current, accountId, run);
    signal.throwIfAborted();
    if (result.sessionExpired) throw new Error('红果账号会话已过期');
    if (Number(result.payload?.code ?? result.payload?.Code) === 100004) {
      expireAccount();
      throw new Error('红果账号会话已过期');
    }
    return result.payload;
  }

  function publicAccount(extra) {
    progress.setAccount(profile?.id, generation);
    return { success: true, signedIn: !!profile, account: profile ? { ...profile } : null, ...extra };
  }`);
  source = replace(source, 'async function accountJson(targetCredentials, apiPath, params = {}, body = null, gzip = false) {',
    'async function accountJson(targetCredentials, apiPath, params = {}, body = null, gzip = false, signal) {');
  source = replace(source, "    if (targetCredentials !== credentials) throw new Error('账号已退出，请重新登录');",
    "    signal?.throwIfAborted();\n    if (targetCredentials !== credentials) throw new Error('账号已退出，请重新登录');");
  source = replace(source, '}, deadline, AbortSignal.timeout(12000));',
    '}, deadline, signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000));');
  source = replace(source, '          profile = nextProfile;\n          try { sessionStore.save',
    '          profile = nextProfile;\n          publicAccount();\n          try { sessionStore.save');
  source = replace(source, '    async refreshHistory() {', `    saveYYTVProgress(sender, series, index, seconds, metadata) {
      try { progress.capture(sender, series, index, seconds, metadata); }
      catch { /* Saving local playback position must succeed independently of the sync outbox. */ }
    },

    finishYYTVProgress() { return progress.close(); },

    isYYTVAccount(accountId) { return !!credentials && !!profile && profile.id === accountId; },

    async refreshHistory() {`);
  source = replace(source, `      const rows = parseHistory(await accountJson(current, '/reading/bookapi/read_history/list/v1/', {
        book_type: '2', limit: '0', offset: '0', last_min_read_timestamp_ms: '0',
        full_field: 'true', is_first_load: 'true', query_soft_deleted: 'false',
      }));`, '      const rows = parseHistory(await readHistory(current));');
  source = replace(source, '      historyLoaded = true;\n      return publicAccount({ results:',
    '      historyLoaded = true;\n      historyReadAt = now();\n      return publicAccount({ results:');
  return replace(source, '      if (!historyLoaded || refresh) return this.refreshHistory();', `      if (!historyLoaded || refresh || now() - historyReadAt >= 15000) {
        try { return await this.refreshHistory(); }
        catch (error) {
          if (refresh || !historyLoaded || current !== credentials) throw error;
        }
      }`);
}

function adaptPlaybackVersion(source) {
  source = replace(source, `const PLAYBACK_DEVICE = { ...DEVICE, version_code: '74332', version_name: '7.4.3.32',
    manifest_version_code: '74332', update_version_code: '74332', pv_player: '74332' };`, `const PLAYBACK_DEVICE = { ...DEVICE, version_code: '74532', version_name: '7.4.5.32',
    manifest_version_code: '74532', update_version_code: '74532', pv_player: '74532' };`);
  const start = source.indexOf('function playbackRequest(');
  const end = source.indexOf('function parseSearchInteger(', start);
  if (start < 0 || end < 0) throw new Error('红果取源版本适配点已变化');
  const playback = source.slice(start, end);
  const updated = playback
    .replaceAll("update_version_code: '74332'", 'update_version_code: PLAYBACK_DEVICE.update_version_code')
    .replaceAll("version_code: '74332', version_name: '7.4.3.32'",
      'version_code: PLAYBACK_DEVICE.version_code, version_name: PLAYBACK_DEVICE.version_name')
    .replace("'com.phoenix.read/73932 ", '`com.phoenix.read/${PLAYBACK_DEVICE.version_code} ')
    .replace("tt-ok/3.12.13.20)'", 'tt-ok/3.12.13.20)`')
    .replace("VIDEO_UA.replace(DEVICE.version_code, '73932')", 'PLAYBACK_UA');
  if (updated === playback || /74332|73932|7\.4\.3\.32/.test(updated)) throw new Error('红果取源版本参数已变化');
  return replace(source, playback, updated);
}

function adaptPlaybackDeviceRegistration(source) {
  // Signing/header and device-activation request shapes follow GPL-3.0 LVGuo-TV commits
  // 8d9eee6ccbe874cd5fd22cd7b82070e1384d393c and 32fcdfdb547709989dcf84e7fb9ecd1c752fd886.
  // klink_egdi is attached to playback queries when device_register returns it.
  source = replace(source,
    "            const device_id = responseId(response, 'device_id');\n            const iid = responseId(response, 'install_id');",
    `            const device_id = responseId(response, 'device_id');
            const iid = responseId(response, 'install_id');
            const egdiValue = response?.klink_egdi ?? response?.data?.klink_egdi ?? response?.data?.data?.klink_egdi;
            const klink_egdi = typeof egdiValue === 'string' && egdiValue.trim().length <= 1024
                && !/[\\u0000-\\u001f\\u007f]/.test(egdiValue) ? egdiValue.trim() : '';`);
  return replace(source, 'return Object.freeze({ device_id, iid, cdid });',
    'return Object.freeze({ device_id, iid, cdid, ...(klink_egdi ? { klink_egdi } : {}) });');
}

function adaptPlaybackV5Signer(source) {
  // Medusa layout from GPL-3.0 LVGuo-TV commit 32fcdfdb547709989dcf84e7fb9ecd1c752fd886.
  // The 25-character sec_device_token is derived from this process's own nonce, exactly as
  // upstream does: it is protocol shape data that tt_agw validates, not an account credential.
  // Without it the player endpoints answer HTTP 200 with an empty body.
  const protoStart = 'function proto(fields) {';
  const protoEnd = 'function getIv(initial, bytes) {';
  source = sliceBetween(source, protoStart, protoEnd, `function protoFieldFloat(tag, value) {
  const out = Buffer.alloc(4);
  out.writeFloatLE(value);
  return Buffer.concat([varint(tag * 8 + 5), out]);
}
function proto(fields) {
  return Buffer.concat(fields.map(([tag, value, type]) => {
    if (type === 'float') return protoFieldFloat(tag, Number(value));
    if (type === 'sint') {
      const n = BigInt(value);
      return Buffer.concat([varint(tag * 8), varint(n < 0n ? -n * 2n - 1n : n * 2n)]);
    }
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
    return bytes.length ? Buffer.concat([varint(tag * 8 + 2), varint(bytes.length), bytes]) : Buffer.alloc(0);
  }));
}
`);
  const medusaStart = 'function medusa(query, f13, ts, who) {';
  const medusaEnd = 'function helios(ts) {';
  return sliceBetween(source, medusaStart, medusaEnd, `function medusaV5Token(nonce) {
  if (nonce.length === 25 && nonce[0] === 'A') return nonce;
  if (nonce.length >= 24) return 'A' + nonce.slice(0, 24);
  return 'A' + nonce + 'A'.repeat(24 - nonce.length);
}

function medusa(query, f13, ts, who) {
  const flags = Buffer.from('4480000000000000', 'hex');
  const secToken = medusaV5Token(PROCESS_NONCE);
  const version = who.version_name;
  const did = who.device_id;
  const devType = who.device_type;
  const brand = who.device_brand || 'HONOR';
  const started = PROCESS_STARTED;
  const nowMs = ts * 1000;
  const device = proto([[1,1,'sint'], [2,2,'sint'], [3,'8662'], [4,did],
    [5,secToken], [6,'!noperm!'],
    [7,-888888,'sint'], [8,-888888,'sint'], [9,3,'sint'], [10,-888888,'sint'],
    [11,'!notset!'], [12,'Asia/Shanghai,8'], [13,'zh_CN'],
    [14,4,'sint'],
    [16,0,'float'], [17,0,'float'], [18,0,'float'], [19,0,'float'], [20,0,'float'], [21,0,'float'],
    [22,who.os_version], [23,41,'sint'], [24,36,'sint'],
    [25,started,'sint'], [26,started,'sint'], [27,started,'sint'], [28,nowMs,'sint'],
    [29,-1,'sint'], [30,devType], [31,brand], [32,devType],
    [33,devType], [34,brand], [35,brand], [36,brand],
    [38,31,'sint']]);
  const envLaunch = Math.floor(Math.random() * 21) + 100;
  const envPID = Math.floor(Math.random() * 2000) + 10001;
  const envSub13 = proto([[1,ts,'sint'], [2,-2,'sint'], [4,200,'sint']]);
  const env = proto([[1,envLaunch,'sint'], [2,247235599,'sint'], [3,247235596,'sint'], [5,7,'sint'],
    [6,'v04.10.03.04-bugfix'], [7,envPID,'sint'], [8,who.channel],
    [12,device], [13,envSub13], [14,version]]);
  const nested = proto([[1,305,'sint'], [2,4,'sint'], [3,694367,'sint'], [5,1621072674,'sint']]);
  const message = proto([[1,MAGIC], [2,5,'sint'], [3,random32(),'sint'], [4,'8662'], [5,did],
    [6,'646637794'], [7,version], [8,'v04.10.03-ml-android'], [9,0x040a0300,'sint'],
    [10,flags], [12,ts,'sint'], [13,f13], [14,query.subarray(0,6)],
    [15,nested], [16,secToken], [17,ts,'sint'], [20,'none'], [21,312,'sint'], [23,env],
    [24,'{"cmr":16777216,"cmr2":16777216,"un_h":11,"vpn":0,"kd":0,"dyn":"","do":1,"tk":true}']]);
  const nonce = random32(), high = (nonce >>> 16) & 255;
  const hash = sm3(Buffer.concat([SIGN_KEY, le32(nonce), SIGN_KEY]));
  const seed = le32(~(((high << 11) | (nonce >>> 24)) ^ (high >>> 5) ^ high));
  const transformed = Buffer.concat([flags, xmxor(message, hash)]).reverse();
  for (let i = 0; i < transformed.length; i++) transformed[i] ^= seed[(~i) & 3];
  const check = 0x18000001 | ((query[0] & 63) << 14) | ((f13[0] & 63) << 8);
  const packed = Buffer.concat([Buffer.from([0xca]), le32(random32()), le32(check), transformed,
    Buffer.from([nonce >>> 16, nonce >>> 24])]);
  const encrypted = new CarrierV5(md5(SIGN_KEY.subarray(0,16)), ts).encrypt(packed, md5(SIGN_KEY.subarray(16)));
  const prefix = Buffer.concat([le32(5), MAGIC]), time = le32(ts);
  for (let i = 0; i < prefix.length; i++) prefix[i] ^= time[i & 3];
  return Buffer.concat([prefix, Buffer.from([nonce, nonce >>> 8, 0, 1]), encrypted]).toString('base64');
}

`);
}

function sliceBetween(source, startAnchor, endAnchor, body) {
  const start = source.indexOf(startAnchor);
  if (start < 0) throw new Error('红果宿主适配点已变化：' + startAnchor);
  const end = source.indexOf(endAnchor, start + startAnchor.length);
  if (end < 0) throw new Error('红果宿主适配点已变化：' + endAnchor);
  return source.slice(0, start) + body + source.slice(end);
}

function adaptPlaybackV5Requests(source) {
  // Reuse LVGuo-TV's V5 fallback route and security-header layout. The 74532 device profile
  // follows the internal experimental SDK (内部实验性SDK). Commit 68403f7's remote API policy
  // is not needed here.
  source = replace(source, 'function parseSearchInteger(value) {', `function playbackV5Headers(signed, body) {
    const url = new URL(signed.url);
    const ts = Number(signed.headers['x-khronos']);
    if (!Number.isSafeInteger(ts) || ts <= 0) throw new Error('红果播放签名时间无效');
    const random = crypto.randomBytes(2).readUInt16LE(0);
    return {
        ...signed.headers,
        'x-gorgon': xGorgon(url.search.slice(1), body, ts, random),
        'x-argus': le32(ts).toString('base64'),
        'x-ladon': be32(ts).toString('base64'),
        'x-xs-from-web': '0',
    };
}

function parseSearchInteger(value) {`);
  source = replace(source,
    "values: { aid: '8662', app_name: 'novelread', version_code: PLAYBACK_DEVICE.version_code, version_name: PLAYBACK_DEVICE.version_name,\n                channel: 'vivo_8662_64', device_platform: 'android', device_type: 'PGT-AN10', os_version: '12',\n                update_version_code: PLAYBACK_DEVICE.update_version_code, iid: identity.iid, cdid: identity.cdid, device_id: identity.device_id },",
    "values: { ...PLAYBACK_DEVICE, ...identity, channel: 'vivo_8662_64' },");
  source = replace(source, "return { ...signed, body, method: 'POST', headers: { ...signed.headers,",
    "return { ...signed, body, method: 'POST', headers: { ...playbackV5Headers(signed, body),");
  source = replace(source,
    "        values: {\n            aid: '8662', app_name: 'novelread', version_code: PLAYBACK_DEVICE.version_code, version_name: PLAYBACK_DEVICE.version_name,\n            channel: 'vivo_8662_64', device_platform: 'android', device_type: 'PGT-AN10',\n            os_version: '12', update_version_code: PLAYBACK_DEVICE.update_version_code,\n            iid: identity.iid, cdid: identity.cdid, device_id: identity.device_id,\n            video_id: String(videoId), video_id_type: '0', device_level: '1',\n            need_all_video_definition: '1', need_mp4_align: '0', use_os_player: '0',\n            video_platform: '1024', source: '0', from_video_id: '',\n        },",
    "        values: {\n            ...PLAYBACK_DEVICE, ...identity, channel: 'vivo_8662_64',\n            video_id: String(videoId), video_id_type: '0', device_level: '1',\n            need_all_video_definition: '1', need_mp4_align: '0', use_os_player: '0',\n            video_platform: '1024', source: '0', from_video_id: '',\n        },");
  return replace(source, "headers: { ...signed.headers, 'User-Agent': PLAYBACK_UA, Accept: 'application/json' }",
    "headers: { ...playbackV5Headers(signed, null), 'User-Agent': PLAYBACK_UA, Accept: 'application/json' }");
}

function adaptPlaybackV5Tests(source) {
  // State the adapter's Medusa contract in the module's own fixtures: device field 5 and
  // message field 16 carry the derived 25-character token, floats are expected in the
  // device record, and the fixed flags/message fields differ from upstream's defaults.
  source = replace(source, `    if (type === 0) value = uint();
    else {
      assert.equal(type, 2);`, `    if (type === 0) value = uint();
    else if (type === 5) {
      assert.ok(offset + 4 <= bytes.length);
      value = bytes.subarray(offset, offset + 4);
      offset += 4;
    } else {
      assert.equal(type, 2);`);
  return replace(source, `test('registered identity and profile enter both query and serialized Medusa, with no fallback identity', () => {
  const api = load();
  for (const identity of [VALUES, { ...VALUES, device_id: '3234567890123456789', iid: '4234567890123456789',
    cdid: 'synthetic-other', version_name: '7.5.1.32', device_type: 'synthetic-model', os_version: '16', channel: 'synthetic-channel' }]) {
    const { signed, message } = messageFor(api, { values: identity });
    const query = new URL(signed.url).searchParams, env = fields(message.get(23)), device = fields(env.get(12));
    for (const key of ['device_id', 'iid', 'cdid']) assert.equal(query.get(key), identity[key]);
    assert.equal(text(message, 5), identity.device_id); assert.equal(text(device, 4), identity.device_id);
    assert.equal(text(message, 7), identity.version_name); assert.equal(text(env, 14), identity.version_name);
    assert.equal(text(env, 8), identity.channel); assert.equal(text(device, 22), identity.os_version);
    assert.equal(text(device, 30), identity.device_type); assert.equal(text(device, 32), identity.device_type);
    assert.equal(text(message, 6), '646637794'); assert.equal(sint(message, 2), 5);
    assert.equal(sint(message, 9), 0x040a0300); assert.equal(sint(message, 21), 377);
    assert.ok(message.get(10).equals(Buffer.alloc(8))); assert.equal(sint(device, 25), NOW);
  }
});`, `test('registered identity and profile enter both query and serialized Medusa, with a derived device token', () => {
  const api = load();
  for (const identity of [VALUES, { ...VALUES, device_id: '3234567890123456789', iid: '4234567890123456789',
    cdid: 'synthetic-other', version_name: '7.5.1.32', device_type: 'synthetic-model', os_version: '16', channel: 'synthetic-channel' }]) {
    const { signed, message } = messageFor(api, { values: identity });
    const query = new URL(signed.url).searchParams, env = fields(message.get(23)), device = fields(env.get(12));
    for (const key of ['device_id', 'iid', 'cdid']) assert.equal(query.get(key), identity[key]);
    assert.equal(text(message, 5), identity.device_id); assert.equal(text(device, 4), identity.device_id);
    assert.equal(text(message, 7), identity.version_name); assert.equal(text(env, 14), identity.version_name);
    assert.equal(text(env, 8), identity.channel); assert.equal(text(device, 22), identity.os_version);
    assert.equal(text(device, 30), identity.device_type); assert.equal(text(device, 32), identity.device_type);
    assert.equal(text(message, 6), '646637794'); assert.equal(sint(message, 2), 5);
    assert.equal(sint(message, 9), 0x040a0300); assert.equal(sint(message, 21), 312);
    assert.ok(message.get(10).equals(Buffer.from('4480000000000000', 'hex')));
    const token = text(device, 5);
    assert.match(token, /^[A-Za-z0-9_-]{25}$/);
    assert.equal(text(message, 16), token);
    assert.equal(sint(device, 23), 41); assert.equal(sint(device, 24), 36); assert.equal(sint(device, 38), 31);
    assert.equal(sint(device, 25), NOW); assert.equal(sint(device, 28), NOW);
  }
});`);
}

function adaptPlaybackDeviceActivation(source) {
  source = replace(source, "    const preserveFields = Array.isArray(options?.preserveLargeIntegerFields)",
    "    const ignoreResponse = options?.ignoreResponse === true;\n    const preserveFields = Array.isArray(options?.preserveLargeIntegerFields)");
  source = replace(source, '    delete requestOptions.preserveLargeIntegerFields;',
    '    delete requestOptions.preserveLargeIntegerFields;\n    delete requestOptions.ignoreResponse;');
  source = replace(source, "        if (response.status !== 200) throw Object.assign(new Error(`App 片源请求失败（HTTP ${response.status}）`), { status: response.status });\n        const raw = typeof response.data === 'string' ? response.data : '';",
    "        if (response.status !== 200) throw Object.assign(new Error(`App 片源请求失败（HTTP ${response.status}）`), { status: response.status });\n        if (ignoreResponse) return null;\n        const raw = typeof response.data === 'string' ? response.data : '';");
  source = replace(source, 'async function fetchAppPlayUrl(vid, options = {}) {', `const activatedPlaybackDevices = new Set();

async function activatePlaybackDevice(identity, signal) {
    const id = String(identity?.device_id || '');
    const iid = String(identity?.iid || '');
    if (!/^[1-9]\\d{0,29}$/.test(id) || !/^[1-9]\\d{0,29}$/.test(iid) || activatedPlaybackDevices.has(id)) return;
    const params = new URLSearchParams({
        aid: PLAYBACK_DEVICE.aid, app_name: PLAYBACK_DEVICE.app_name, channel: PLAYBACK_DEVICE.channel,
        device_id: id, iid, device_platform: 'android', os: 'android',
        version_code: PLAYBACK_DEVICE.version_code, version_name: PLAYBACK_DEVICE.version_name,
        _rticket: String(Date.now()),
    });
    const url = 'https://log5-applog-lf.fqnovel.com/service/2/app_alert_check/?' + params.toString();
    try {
        await requestJson(url, { method: 'GET', headers: { 'User-Agent': PLAYBACK_UA, Accept: '*/*' }, ignoreResponse: true }, Date.now() + 3500, signal);
        activatedPlaybackDevices.add(id);
    } catch (error) {
        throwIfAborted(signal);
        if (error?.code === 'ERR_CANCELED') throw error;
        // Device activation is best-effort; playback still tries the registered identity.
    }
}

async function fetchAppPlayUrl(vid, options = {}) {`);
  return replace(source, '    let identity = await registerPlaybackDevice(requestJson, { signal: options.signal });\n    throwIfAborted(options.signal);',
    '    let identity = await registerPlaybackDevice(requestJson, { signal: options.signal });\n    await activatePlaybackDevice(identity, options.signal);\n    throwIfAborted(options.signal);');
}

function adaptAppPlaybackModel(source) {
  source = replace(source, "const { gzipSync } = require('node:zlib');",
    "const { gzipSync } = require('node:zlib');\nconst { playbackModel, playbackRows, playbackAddresses } = require('./yytv-play-model.cjs');");
  source = replace(source, "        mixed_video_id_map: { '1004': [vid] },\n        dr_scene: 'player',",
    "        mixed_video_id_map: { '1004': [vid] },\n        dr_scene: 'player',\n        video_id: vid,\n        content_type: 1,");
  source = replace(source, `        const entries = response.data?.['1004'] ?? response.data?.video_model_data ?? response.data;
        const entry = entries?.[vid];
        const model = typeof entry?.video_model === 'string' ? jsonBody(entry.video_model) : entry?.video_model;
        if (!model || typeof model !== 'object' || Array.isArray(model)) throw Object.assign(new Error('App 接口未返回所选分集，已停止取址'), { code: entry?.video_model ? 'INVALID_RESPONSE' : 'MISSING_MODEL' });
        const inline = model.video_list && typeof model.video_list === 'object' && Object.keys(model.video_list).length > 0;`,
  `        const model = playbackModel(response, vid);
        if (!model) throw Object.assign(new Error('App 接口未返回所选分集，已停止取址'), { code: 'MISSING_MODEL' });
        const inline = playbackRows(model.video_list).length > 0;`);
  source = replace(source,
    'Object.values(info?.video_list || {}).filter(item => item && (item.main_url || item.backup_url || Array.isArray(item.backup_url_list))).map(item => {',
    'playbackRows(info.video_list).map(item => {');
  source = replace(source, '        return { item, codec, codecRank, quality, pixels, width, height };',
    '        return { item, urls: playbackAddresses(item), codec, codecRank, quality, pixels, width, height };');
  source = replace(source, '    }).filter(row => row.codecRank < 3',
    '    }).filter(row => row.urls.length && row.codecRank < 3');
  source = replace(source, 'Object.values(info.video_list || {}).some(item =>',
    'playbackRows(info.video_list).some(item =>');
  return replace(source,
    'for (const candidate of [selected.item.main_url, selected.item.backup_url, ...(Array.isArray(selected.item.backup_url_list) ? selected.item.backup_url_list : [])]) {',
    'for (const candidate of selected.urls) {');
}

function adaptAppMediaCdnPriority(source) {
  return replace(source, '    if (variants.length) return { ...variants[0], variants };', `
    if (variants.length) {
        // The same video definition can be repeated as separate rows in the model.
        const first = variants[0];
        if (new URL(first.url).hostname === 'v9-reading-video.qznovelvod.com') {
            const preferred = variants.findIndex(candidate => candidate.codec === first.codec
                && candidate.quality === first.quality && candidate.width === first.width && candidate.height === first.height
                && new URL(candidate.url).hostname === 'v11-reading-video.qznovelvod.com');
            if (preferred > 0) variants.unshift(variants.splice(preferred, 1)[0]);
        }
        return { ...variants[0], variants };
    }`);
}

function adaptAccountPlaybackRequests(source) {
  // The internal experimental SDK (内部实验性SDK) requests this path without a trailing slash.
  source = replace(source, 'async function fetchAppPlayUrl(vid, options = {}) {',
    'async function fetchAppPlayUrl(vid, options = {}, getAccountHeaders) {');
  source = replace(source, 'try { return await fetchAppPlayUrlFresh(vid, options); }',
    'try { return await fetchAppPlayUrlFresh(vid, options, getAccountHeaders); }');
  source = replace(source, 'if (!anonymousEmpty || round === 2) throw error;',
    'if (getAccountHeaders || !anonymousEmpty || round === 2) throw error;');
  source = replace(source, 'async function fetchAppPlayUrlFresh(vid, options) {',
    'async function fetchAppPlayUrlFresh(vid, options, getAccountHeaders) {');
  source = replace(source, '    const request = boundedSignal(options.signal, 12000);\n    const { signal } = request;',
    `    const request = boundedSignal(options.signal, 12000);
    const { signal } = request;
    const readModel = signed => {
        let headers = signed.headers;
        if (getAccountHeaders) {
            const target = new URL(signed.url);
            const supportedPath = (signed.method === 'POST' && target.pathname === '/novel/player/multi_video_model/player/v1')
                || (signed.method === 'GET' && target.pathname === '/reading/bookapi/video_tab/multi_video_model/v1/');
            if (target.origin !== 'https://api5-normal-sinfonlineb.fqnovel.com' || !supportedPath) {
                throw Object.assign(new Error('红果账号取源地址不受支持'), { code: 'SECURITY_BLOCKED' });
            }
            headers = { ...headers, ...getAccountHeaders() };
        }
        return requestJson(signed.url, { method: signed.method, headers, data: signed.body }, deadline, signal);
    };`);
  source = replace(source, '                    response = await requestJson(signed.url, { method: signed.method, headers: signed.headers, data: signed.body }, deadline, signal);',
    '                    response = await readModel(signed);');
  const retry = "if (attempt || error.code !== 'EMPTY_RESPONSE' || deadline - Date.now() < 1000) throw error;";
  source = replace(source, `\n                    ${retry}\n                    const alternate`, `\n                    ${retry}
                    if (getAccountHeaders) {
                        response = await readModel(videoTabRequest(identity, vid));
                        throwIfAborted(signal);
                        break;
                    }
                    const alternate`);
  const accountRetry = retry.replace('if (attempt', 'if (getAccountHeaders || attempt');
  return replace(source, `\n                ${retry}`, `\n                ${accountRetry}`);
}

function adaptAccountRequests(source) {
  source = replace(source, "'/reading/distribution/category/landpage/v/',", "'/reading/bookapi/plan/v:version/', '/reading/distribution/category/landpage/v/',");
  source = replace(source, "function signedAccountRequest(apiPath, values = {}, identity) {", `function signedAccountRequest(apiPath, values = {}, identity, payload = null, gzip = false) {
    const bytes = payload === null ? null : Buffer.from(payload);
    const body = bytes && gzip ? gzipSync(bytes) : bytes;`);
  source = replace(source, "'/reading/bookapi/multi-detail/v1/'].includes(apiPath)",
    "'/reading/bookapi/multi-detail/v1/', '/reading/bookapi/bookshelf/video/info/v1/', '/reading/user/subscribe/list/v0/', '/reading/bookapi/bookshelf/video/update/v1/', '/reading/bookapi/search/uncover_subscribe/v1/', '/reading/bookapi/read_progress/upload/v1/', '/reading/bookapi/read_history/update/v1/'].includes(apiPath)");
  const start = source.indexOf('function signedAccountRequest(');
  const end = source.indexOf('\n}', start) + 2;
  const account = source.slice(start, end)
    .replace('branchOf(url, null, khronos)', 'branchOf(url, body, khronos)')
    .replace('xGorgon(query, null, khronos', 'xGorgon(query, body, khronos')
    .replace('buildMedusa(url, null, khronos', 'buildMedusa(url, body, khronos')
    .replace('return { url, headers };', `if (body) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
      headers['x-ss-stub'] = md5(body);
      if (gzip) headers['Content-Encoding'] = 'gzip';
    }
    return { url, headers, body };`);
  return source.slice(0, start) + account + source.slice(end);
}

function replace(source, from, to) {
  const index = source.indexOf(from);
  if (index < 0 || source.indexOf(from, index + from.length) >= 0) throw new Error('红果宿主适配点已变化：' + from);
  return source.slice(0, index) + to + source.slice(index + from.length);
}

function replaceSection(source, start, end, next = '') {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  if (from < 0 || to < 0) throw new Error('红果宿主适配区间已变化：' + start);
  return replace(source, source.slice(from, to), next);
}

function adaptEpisodeDirectoryRequest(source) {
  // The episode list is a content-API read, so it needs the V5 suite like playback does.
  // The legacy signed preload route answers HTTP 200 with an empty body. LVGuo-TV 2.1.0
  // (desktop/rust/src/hotupdate.rs default_api_configs) keeps series detail on
  // /novel/player/video_detail/v1/ with sign=v5, and that route accepts YYTV's V5 request.
  source = replace(source, "const { registerPlaybackDevice } = require('./playback-device');",
    "const { getPlaybackDevice, registerPlaybackDevice } = require('./playback-device');");
  source = replace(source, 'function parseSearchInteger(value) {', `const VIDEO_DETAIL_API = 'https://api5-normal-sinfonlinea.fqnovel.com/novel/player/video_detail/v1/';
const VIDEO_DETAIL_ALTERNATE_API = 'https://api5-normal-sinfonlineb.fqnovel.com/novel/player/video_detail/v1/';
const DIRECTORY_BIZ_PARAM = {
    detail_page_version: 0, disable_digg_stat: false,
    image_shrink_datas_str: 'W3siaW1hZ2VfdHlwZSI6MywiaW1hZ2Vfd2lkdGgiOjkwMCwic2hyaW5rX3R5cGUiOjN9LHsiaW1hZ2VfdHlwZSI6NCwiaW1hZ2Vfd2lkdGgiOjcyLCJzaHJpbmtfdHlwZSI6NH1d\\n',
    need_all_video_definition: false, need_mp4_align: false,
    screen_width_px: '900', source: 7, use_os_player: false, use_server_dns: false,
};

function directoryRequest(identity, seriesId, base) {
    const body = gzipSync(Buffer.from(JSON.stringify({ biz_param: DIRECTORY_BIZ_PARAM, series_id: seriesId })));
    const signed = signPlaybackV5({
        base, values: { ...PLAYBACK_DEVICE, ...identity, channel: 'vivo_8662_64' }, body, now: Date.now(),
    });
    return { url: signed.url, body, method: 'POST', headers: { ...playbackV5Headers(signed, body),
        'User-Agent': PLAYBACK_UA, Accept: 'application/json',
        'Content-Type': 'application/json; charset=utf-8', 'Content-Encoding': 'gzip' } };
}

async function fetchEpisodeDirectory(seriesId, { deadline = 0, signal } = {}) {
    const id = String(seriesId == null ? '' : seriesId);
    if (!/^[1-9]\\d{0,29}$/.test(id)) throw Object.assign(new Error('剧集编号无效'), { code: 'INVALID_INPUT' });
    const request = boundedSignal(signal, 15000);
    try {
        const identity = await getPlaybackDevice(requestJson);
        throwIfAborted(request.signal);
        const expires = deadline > 0 ? deadline : Date.now() + 12000;
        let lastError;
        for (const base of [VIDEO_DETAIL_API, VIDEO_DETAIL_ALTERNATE_API]) {
            throwIfAborted(request.signal);
            const signed = directoryRequest(identity, id, base);
            try {
                const response = await requestJson(signed.url, {
                    method: signed.method, headers: signed.headers, data: signed.body,
                    preserveLargeIntegerFields: ['vid', 'series_id'],
                }, Math.min(expires, Date.now() + 12000), request.signal);
                throwIfAborted(request.signal);
                const code = Number(response?.code ?? -1);
                if (code !== 0) throw Object.assign(new Error('分集目录接口暂不可用'), {
                    code: 'BUSINESS_REJECTED', businessCode: code,
                });
                return response;
            } catch (error) {
                throwIfAborted(request.signal);
                if (error.code === 'ERR_CANCELED') throw error;
                lastError = error;
                // Only a transport failure or an empty body is worth the backup host.
                if (!['EMPTY_RESPONSE', 'ERR_NETWORK', 'ECONNABORTED', 'ETIMEDOUT'].includes(error.code)) throw error;
            }
        }
        throw lastError;
    } finally {
        request.dispose();
    }
}

function parseSearchInteger(value) {`);
  return replace(source, 'module.exports = { fetchAppPlayUrl,',
    'module.exports = { fetchAppPlayUrl, fetchEpisodeDirectory,');
}

function adaptEpisodeDirectory(source) {
  source = replace(source, 'const DETAIL_BIZ_PARAM = {',
    "const { parseEpisodeDirectory, parseCoreEpisodeDirectory } = require('./yytv-episode-directory.cjs');\n\nconst DETAIL_BIZ_PARAM = {");
  source = replaceSection(source, 'async function fetchEpisodeListFresh(', '/**\n * 获取单集播放直链', `async function fetchEpisodeListFresh(seriesId, { deadline = 0 } = {}) {
  const id = String(seriesId);
  if (!/^\\d{1,30}$/.test(id)) throw new Error('剧集编号无效');
  const nativeSession = require('./yytv-session.cjs');
  try {
    const detail = await nativeSession.coreDirectory?.(id, { deadline });
    if (detail) return parseCoreEpisodeDirectory(detail, id);
  } catch (error) {
    if (nativeSession.isLvguoDenied?.(error)) throw error;
  }
  let directoryError;
  try {
    const response = await require('./app-source').fetchEpisodeDirectory(id, { deadline });
    return parseEpisodeDirectory(response, id);
  } catch (error) {
    const status = error.response?.status ?? error.detail?.status ?? error.status;
    directoryError = error.emptyResponse || error.code === 'EMPTY_RESPONSE' ? 'HTTP 200 空响应'
      : status >= 400 ? \`HTTP \${status}\` : '目录数据不可用';
  }

  try {
    return await fetchEpisodeListFromWeb(id, deadline);
  } catch (error) {
    throw new Error(\`获取分集失败：结构化目录（\${directoryError}），官网目录（\${error.message}）\`);
  }
}

`);
  if (!source.includes("require('./app-source').fetchEpisodeDirectory") || source.includes('/multi_video_detail/preload/v1')) {
    throw new Error('红果分集目录适配有误');
  }
  return source;
}

function adaptPlaybackRouting(source) {
  source = replaceSection(source, 'const MODEL_BIZ_PARAM = {', '/**\n * API 调用封装');
  source = replaceSection(source, 'const failedWebMedia = new Map();', '/** 仅保留短期成功结果');
  source = replaceSection(source, '/** MP4 直链：', '/** 拉取官网页面 HTML */');
  source = replaceSection(source, '/**\n * 从官网取单集可直接下载的 MP4 直链', '/**\n * 分享链接 -> series_id');
  source = replaceSection(source, '/**\n * 单条视频流的清晰度评分', '/**\n * 获取单集播放直链');
  source = replaceSection(source, 'async function fetchPlayUrlFresh(', '/**\n * FFmpeg 兼容 Base64 解码');
  source = replaceSection(source, '    const skipWeb = (failedWebMedia.get', '  } catch (error) {',
    `    return await require('./yytv-session.cjs').coreDownload(String(vid), quality, options);
`);
  source = replace(source, 'async function cachedRequest(key, ttl, load, { force = false, signal } = {}) {',
    'async function cachedRequest(key, ttl, load, { force = false, signal, getPriority, onPhase } = {}) {');
  source = replace(source, 'job = { controller: new AbortController(), consumers: 0, pending: true };',
    'job = { controller: new AbortController(), consumers: new Set(), pending: true, phase: null };');
  source = replace(source, '      return load(job.controller.signal);', `      return load(job.controller.signal, {
        getPriority: () => Math.min(...Array.from(job.consumers, consumer => consumer.getPriority?.() ?? 0)),
        onPhase: phase => {
          job.phase = phase;
          for (const consumer of job.consumers) consumer.onPhase?.(phase);
        },
      });`);
  source = replace(source, '  job.consumers++;', `  const consumer = { getPriority, onPhase };
  job.consumers.add(consumer);`);
  source = replace(source, '    if (--job.consumers === 0) {', `    job.consumers.delete(consumer);
    if (!job.consumers.size) {`);
  source = replace(source, '      if (signal?.aborted) abort();\n      job.promise.then(resolve, reject);',
    '      if (signal?.aborted) abort();\n      else if (job.phase) onPhase?.(job.phase);\n      job.promise.then(resolve, reject);');
  source = replace(source, "const names = { web: '网页', app: 'App', api: '旧接口' };", "const names = { app: 'App' };");
  source = replace(source, "  if (code === 'PREVIEW_ONLY') return { source, code, message: '网页仅提供预览，未作为完整片源' };\n", '');
  source = replace(source, '  fetchPlayUrlFromWeb,\n', '');
  source = replace(source, '  markWebMediaFailure,\n', '');
  source = replace(source, '  WEB_UA,\n  WEB_REFERER,\n', '');
  // The episode directory itself is rewritten by adaptEpisodeDirectory afterwards.
  if (source.includes('fetchPlayUrlFromWeb') || source.includes('/multi_video_model/preload/v1')) {
    throw new Error('红果播放与分集目录兜底适配有误');
  }
  return source;
}

function adaptAppPlaybackQueue(source) {
  source = replace(source, 'let playbackQueue = Promise.resolve();\nlet playbackReadyAt = 0;',
    `const { createPlaybackQueue } = require('./yytv-playback-queue.cjs');
let playbackReadyAt = 0;
const playbackQueue = createPlaybackQueue({ abortError, getDelay: () => playbackReadyAt - Date.now(), wait: delay });`);
  source = replace(source, '    normalizeDownloadQuality(options.quality); // Validate before registration or network I/O.',
    '    const quality = normalizeDownloadQuality(options.quality);');
  source = replaceSection(source, '    // Playback, prefetch and downloads share one paced turn, including registration.',
    '        try {\n            let lastError;', `    // Keep registration and lookup in the same turn. Media transfer runs after it.
    const previousRejection = playbackRejection;
    const scope = getAccountHeaders ? ['account', options.accountScope] : ['anonymous'];
    const key = getAccountHeaders && options.accountScope == null ? Symbol() :
        JSON.stringify([scope, vid, quality, quality !== 'auto' && options.allowLowerQuality === true, options.force === true]);
    return playbackQueue.enqueue(key, options, async queuedSignal => {
        if (playbackRejection !== previousRejection) throw playbackRejection;
        const request = boundedSignal(queuedSignal, 30000);
`);
  source = replace(source, '                try { return await fetchAppPlayUrlFresh(vid, options, getAccountHeaders); }\n                catch (error) {\n                    throwIfAborted(options.signal);',
    `                try {
                    const result = await fetchAppPlayUrlFresh(vid, { ...options, signal: request.signal }, getAccountHeaders);
                    throwIfAborted(request.signal);
                    return result;
                } catch (error) {
                    throwIfAborted(request.signal);`);
  return replaceSection(source, '        finally { playbackReadyAt = Math.max(playbackReadyAt, Date.now() + 1000); }',
    '\n}\n\nasync function fetchAppPlayUrlFresh', `        finally {
            request.dispose();
            playbackReadyAt = Math.max(playbackReadyAt, Date.now() + 1000);
        }
    });`);
}

function adaptPlaybackMedia(source) {
  source = replace(source, "  const web = playInfo.source === 'web';\n", '');
  source = replace(source, 'playInfo.userAgent || (web ? hongguo.WEB_UA : hongguo.UA)', 'playInfo.userAgent || hongguo.UA');
  source = replace(source, '((playInfo.referer || web) ? { Referer: playInfo.referer || hongguo.WEB_REFERER } : {})',
    '(playInfo.referer ? { Referer: playInfo.referer } : {})');
  source = replace(source, '        hongguo.markWebMediaFailure?.(playInfo);\n', '');
  source = replace(source, "mediaTransferError('官网片源地址不安全，正在尝试其他片源')", "mediaTransferError('片源地址不安全，正在尝试其他片源')");
  source = replace(source, 'web ? [404, 410].includes(status) || status >= 500 && status <= 599 : status === 403', 'status === 403');
  source = replace(source, "      if (!cancelled && config.method === 'GET' && (retryable || status === 403)) hongguo.markWebMediaFailure?.(playInfo);\n", '');
  source = replace(source, `          // A bad Web body changes source priority; retry lookup before giving up on App recovery.
          if (error?.code === 'MEDIA_DECODE_ERROR' && candidate.source !== 'web') decodeFailure = error;
          hongguo.markWebMediaFailure?.(candidate);
`, "          if (error?.code === 'MEDIA_DECODE_ERROR') decodeFailure = error;\n");
  return replace(source, `        upstream.data.once('error', () => {
          if (!controller.signal.aborted) hongguo.markWebMediaFailure?.(playInfo);
        });
`, '');
}

function adaptPlaybackRoutingTests(source) {
  source = replace(source, "post: () => assert.fail('valid web directory must not reach legacy API'),",
    'post: async () => ({ data: Buffer.alloc(0), status: 200 }),');
  source = replace(source, "test('directory API keeps its old no-signal concurrency and successful cache reuse'", `test('structured directory is a V5 detail request that keeps precise IDs and is reused', async () => {
    const { gunzipSync } = require('node:zlib');
    const crypto = require('node:crypto');
    // A 19-digit series id must survive the response parser; JSON numbers would round it.
    const sid = '9007199254740993';
    const directory = '{"code":0,"data":{"video_data":{"series_id":9007199254740993,"series_title":"结构化短剧",'
        + '"video_list":[{"vid":9007199254740995,"vid_index":2,"title":"正片"},{"vid":9007199254740994,"vid_index":1,"locked":true}]}}}';
    const calls = [];
    const transport = async config => {
        calls.push(config);
        const url = new URL(config.url);
        if (url.pathname === '/service/2/device_register/') {
            return { status: 200, headers: {}, data: '{"code":0,"device_id":"3234567890123456789","install_id":"4234567890123456789"}' };
        }
        assert.equal(url.origin, 'https://api5-normal-sinfonlinea.fqnovel.com');
        assert.equal(url.pathname, '/novel/player/video_detail/v1/');
        assert.equal(url.searchParams.get('aid'), '8662');
        assert.ok(url.searchParams.has('_rticket'));
        for (const header of ['x-khronos', 'x-helios', 'x-medusa', 'x-gorgon', 'x-argus', 'x-ladon', 'x-ss-stub']) {
            assert.ok(config.headers[header], header + ' is required by the V5 request suite');
        }
        assert.equal(config.headers['Content-Encoding'], 'gzip');
        assert.equal(config.headers['Content-Type'], 'application/json; charset=utf-8');
        assert.equal(config.headers['x-ss-stub'], crypto.createHash('md5').update(config.data).digest('hex').toUpperCase());
        const body = JSON.parse(gunzipSync(config.data).toString('utf8'));
        assert.equal(body.series_id, sid);
        assert.equal(body.biz_param.source, 7);
        return { status: 200, headers: {}, data: directory };
    };
    transport.get = () => assert.fail('valid structured directory must not request the website');
    transport.post = () => assert.fail('structured directory must use the V5 signed request');
    const native = loadNative({ axios: transport });
    const [a, b] = await Promise.all([native.fetchEpisodeList(sid), native.fetchEpisodeList(sid)]);
    assert.equal(a.series_id, sid);
    assert.deepEqual(a.episodes.map(row => [row.vid, row.vid_index, row.title, row.locked]), [
        ['9007199254740994', 1, '第1集', true],
        ['9007199254740995', 2, '正片', false],
    ]);
    assert.equal(a, b);
    assert.equal(await native.fetchEpisodeList(sid), a);
    const detail = calls.filter(call => !call.url.includes('/device_register/'));
    assert.equal(detail.length, 1);
});

test('web directory fallback keeps no-signal concurrency and successful cache reuse'`);
  return replaceSection(source, "for (const stage of ['web-first', 'web-second', 'app', 'legacy', 'web-final']) {",
    "test('shared native consumers cancel a real axios registration socket", `test('automatic playback uses App only and preserves cancellation', async () => {
    const entered = deferred(), pending = deferred(), controller = new AbortController(), calls = [];
    const native = loadNative({ axios: {
        get: () => calls.push('unexpected web lookup'),
        post: () => calls.push('unexpected legacy lookup'),
    }, appFetch(_vid, options) {
        calls.push('app');
        entered.resolve(options.signal);
        return pending.promise;
    } });
    const result = native.fetchPlayUrlSingle('11', '1', { signal: controller.signal });
    const signal = await entered.promise;
    try {
        assert.ok(signal instanceof AbortSignal);
        controller.abort();
        assert.equal((await result).code, 'ERR_CANCELED');
        assert.equal(signal.aborted, true);
        assert.deepEqual(calls, ['app']);
    } finally { pending.reject({ code: 'ERR_CANCELED' }); await result; }
});

test('unavailable automatic App source does not fall back to the website or legacy playback', async () => {
    const calls = [];
    const native = loadNative({ axios: {
        get: () => calls.push('unexpected web lookup'),
        post: () => calls.push('unexpected legacy lookup'),
    }, appFetch: async () => { throw Object.assign(new Error('missing'), { code: 'MISSING_MODEL' }); } });
    const result = await native.fetchPlayUrlSingle('11', '1', { quality: 'auto' });
    assert.equal(result.code, 'SOURCE_UNAVAILABLE');
    assert.deepEqual(result.sources.map(({ source }) => source), ['app']);
    assert.deepEqual(calls, []);
});

`);
}

function adaptPublicCatalog(source) {
  const rankings = Object.entries(groups).flatMap(([group, { boards }]) =>
    boards.map(board => group === 'all' ? `${board}-drama` : `${board}-${group}-drama`));
  source = replace(source, "({ net } = require('electron'))", "({ net } = require('./yytv-session.cjs'))");
  source = replace(source, "const SITE = 'https://hongguoduanju.com';", `const SITE = 'https://hongguoduanju.com';
const FEED_URL = SITE + '/?tab=feed';
const feedHeaders = url => url === FEED_URL ? {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml',
} : {};`);
  source = replace(source, "headers: { 'Cache-Control': 'no-cache' }", "headers: { 'Cache-Control': 'no-cache', ...feedHeaders(url) }");
  source = replace(source, "trustedOfficialDns: true }), timeout:", "trustedOfficialDns: true }), headers: feedHeaders(url), timeout:");
  source = replace(source, "timeout: TIMEOUT_MS, signal, responseType: 'text', maxContentLength: MAX_PAGE_BYTES,\n    })).data;",
    "headers: feedHeaders(url), timeout: TIMEOUT_MS, signal, responseType: 'text', maxContentLength: MAX_PAGE_BYTES,\n    })).data;");
  source = replace(source, "const ranking = RANKINGS.has(category);", "const ranking = RANKINGS.has(category);\n  const feed = category === 'yytv-feed';");
  source = replace(source, "!CATEGORIES.has(category) && !ranking", "!CATEGORIES.has(category) && !ranking && !feed");
  source = replace(source, 'const url = `${SITE}/${ranking ?', 'const url = feed ? FEED_URL : `${SITE}/${ranking ?');
  source = replace(source, "html => (ranking ? parseRanking : parseCatalog)(html, category, pg, url)",
    "html => feed ? require('./yytv-public-recommendations.cjs').publicFeed(html, readRouterData(html).loaderData?.page) : (ranking ? parseRanking : parseCatalog)(html, category, pg, url)");
  source = replace(source, "const RANKINGS = new Set(['hot-drama', 'hot-real-drama', 'hot-comic-drama', 'hot-ai-drama']);",
    `const RANKINGS = new Set(${JSON.stringify(rankings)});`);
  source = replace(source, "    const id = String(item.seriesId || '');", `    const rawId = item.seriesId;
    const id = typeof rawId === 'string' || Number.isSafeInteger(rawId) ? String(rawId) : '';`);
  source = replace(source, "      rank, heat: typeof item.heatText === 'string' ? item.heatText.trim() : '',", `      rank, heat: typeof item.heatText === 'string' ? item.heatText.trim() : '',
      description: typeof item.description === 'string' ? item.description : '',
      upcoming: item.upcoming === true,
      expected: typeof item.expected === 'string' ? item.expected : '',`);
  source = replace(source, "  let results = data?.isSuccess !== false && Array.isArray(data?.rankList) ? data.rankList.map(normalize).filter(Boolean) : [];",
    "  let results = category !== 'subscribe-drama' && data?.isSuccess !== false && Array.isArray(data?.rankList) ? data.rankList.map(normalize).filter(Boolean) : [];");
  source = replace(source, '      if (!heading || !article.includes(`/detail?series_id=${heading[1]}`)) continue;', `      if (!heading) continue;
      const href = '/detail?series_id=' + heading[1];
      const playable = article.includes('href="' + href + '"') || article.includes("href='" + href + "'");
      const upcoming = !playable && category === 'subscribe-drama' && /\\bpc-reservation-action-/.test(article);
      if (!playable && !upcoming) continue;
      const metric = article.match(/<p\\b[^>]*class=["'][^"']*pc-metrics-[^"']*["'][^>]*>([\\s\\S]*?)<\\/p>/i);
      const description = article.match(/<p\\b[^>]*class=["'][^"']*pc-description-[^"']*["'][^>]*>([\\s\\S]*?)<\\/p>/i);
      const reservation = upcoming && article.match(/<div\\b[^>]*class=["'][^"']*pc-reservation-meta-[^"']*["'][^>]*>([\\s\\S]*?)<\\/div>/i);`);
  source = replace(source, "        heatText: text(article).match(/[\\d.,]+\\s*[万亿]?\\s*热度/)?.[0] || '',", `        heatText: metric ? text(metric[1]) : '',
        description: description ? text(description[1]) : '',
        upcoming,
        expected: reservation ? text(reservation[1]).match(/(?:预计|即将)[^ ]+/)?.[0] || '' : '',`);
  return replace(source, `        tags: tags ? Array.from(tags[1].matchAll(/<span\\b[^>]*>([\\s\\S]*?)<\\/span>/gi), tag => text(tag[1])) : [],`,
    "        tags: tags ? text(tags[1]).split('·').map(tag => tag.trim()).filter(Boolean) : [],");
}

function matchRenderer(source, pattern) {
  const matches = [...source.matchAll(pattern)];
  if (matches.length !== 1) throw new Error('红果播放器适配点已变化：' + pattern.source);
  return matches[0];
}

function adaptPlayerLifetime(source) {
  const [, currentPage, page, route, floating, mountPlayer] = matchRenderer(source,
    /,([\w$]+)\.current=([\w$]+)\),(\(\2==="player"\|\|\2==="feed"&&!([\w$]+)\.current\)&&([\w$]+)\(\2==="player"\))/g);
  source = replace(source, route, `(${page}==="player"||(${page}==="feed"||${page}==="browse")&&!${floating}.current)&&${mountPlayer}(${page}==="player")`);
  // Browsing can keep a visible floating player. Closing it releases the player and its prefetches.
  const floatingId = floating.replace(/\$/g, '\\$&');
  const [onFloating, visible] = matchRenderer(source,
    new RegExp(String.raw`\.useCallback\(([\w$]+)=>\{${floatingId}\.current=\1\},\[\]\)`, 'g'));
  return replace(source, onFloating, `.useCallback(${visible}=>{
    ${floating}.current=${visible};
    if (!${visible} && ${currentPage}.current==="browse") ${mountPlayer}(false);
  },[])`);
}

function adaptPrefetch(source, embedded) {
  const [, setter] = matchRenderer(source, /([\w$]+)\([\w$]+\.cache_next_episode!==!1\),[\w$]+\([\w$]+\.compat_mode!==!1\),[\w$]+\([\w$]+\.show_danmaku_controls!==!1\)/g);
  const [initial, configured, react] = matchRenderer(source,
    new RegExp(String.raw`\[([\w$]+),${setter.replaceAll('$', '\\$')}\]=([\w$]+)\.useState\(!0\)`, 'g'));
  const [cancelEffect, cache, release] = matchRenderer(source, /[\w$]+\.useEffect\(\(\)=>\{([\w$]+)\|\|([\w$]+)\(\)\},\[\1,\2\]\)(?=,[\w$]+\.useEffect\(\(\)=>\{if\(window\.electronAPI\.onTranscodeProgress\))/g);
  if (cache !== configured) throw new Error('红果预缓存状态已变化');
  const [guard, , series] = matchRenderer(source,
    /if\(([\w$]+)===!1\|\|[^;{}]+\)return;const [\w$]+=[\w$]+\([\w$]+\),[\w$]+=new Set\([\w$]+\.map\([\w$]+=>[\w$]+\(([\w$]+),[\w$]+\.vid,[\w$]+\)\)\)/g);
  const effective = `(${embedded} ? yytvCacheOverride?.id === String(${series}) && (yytvCacheOverride.override ?? ${cache}) : ${cache})`;
  source = replace(source, initial, initial.replace('useState(!0)', 'useState(!1)') +
    `,[yytvCacheOverride,setYytvCacheOverride]=${react}.useState(()=>window.yytvShortPrefetch)`);
  source = replace(source, cancelEffect, `${react}.useEffect(()=>{
    const sync=()=>setYytvCacheOverride(window.yytvShortPrefetch);
    window.addEventListener('yytv-short-prefetch',sync);
    sync();
    return ()=>window.removeEventListener('yytv-short-prefetch',sync);
  },[]),${react}.useEffect(()=>{${effective}||${release}()},[${cache},${series},yytvCacheOverride,${release}])`);
  return replace(source, guard, guard.replace(`${cache}===!1`, `!${effective}`));
}

function disablePlayerCompatibilityMode(source) {
  const [, setter] = matchRenderer(source,
    /,([\w$]+)\([\w$]+\.compat_mode!==!1\),[\w$]+\([\w$]+\.show_danmaku_controls!==!1\)/g);
  const [initial] = matchRenderer(source,
    new RegExp(String.raw`\[[\w$]+,${setter.replaceAll('$', '\\$')}\]=[\w$]+\.useState\(!0\)`, 'g'));
  const [toggle] = matchRenderer(source,
    /![\w$]+&&[\w$]+\.jsxs\("button",\{"aria-pressed":[\w$]+,className:`btn btn-outline \$\{[\w$]+\?"btn-autonext-on":""\}`,disabled:[^,]+,onClick:\(\)=>[\w$]+\("compat_mode",[^)]*\),title:[\w$]+\("无法解码时自动转码为 H\.264 播放"\),children:\[[^\]]+\]\}\),/g);
  return replace(replace(source, initial, initial.replace('useState(!0)', 'useState(!1)')), toggle, '');
}

function adaptPlaybackCleanup(source) {
  const [, loadedMedia] = matchRenderer(source,
    /([\w$]+)\.current=\{element:[\w$]+,seriesId:[\w$]+,vidIndex:[\w$]+,version:[\w$]+\.current,played:!1\}/g);
  const [effect, react, persist, reset, cancelCompat, releaseOnline, releasePrefetch, timers, dependencies] = matchRenderer(source,
    /([\w$]+)\.useEffect\(\(\)=>\(\)=>\{([\w$]+)\(!0\),([\w$]+\.current\+\+,[\w$]+\.current\+\+,[\w$]+\.current=""),([\w$]+)\(\),([\w$]+)\(\),([\w$]+)\(\),((?:clearTimeout\([\w$]+\.current\),){2}clearTimeout\([\w$]+\.current\))\},(\[\2,\5,\4,\6\])\)/g);
  return replace(source, effect, `${react}.useEffect(()=>{
    const closePlayback = () => {
      ${persist}(!0);
      const media = ${loadedMedia}.current;
      ${loadedMedia}.current = null;
      ${cancelCompat}();
      const released = ${releaseOnline}();
      ${releasePrefetch}();
      if (!media) return window.yytvShortPlaybackClosing;
      media.element.pause();
      media.element.removeAttribute('src');
      media.element.load();
      const closing = Promise.resolve(released).then(async () => {
        for (let attempt = 0; attempt < 6; attempt++) {
          const result = await window.electronAPI.cleanupWatchedEpisode(media.seriesId, media.vidIndex);
          if (!result?.busy) return;
          await new Promise(resolve => setTimeout(resolve, 150));
        }
      }).catch(() => {});
      window.yytvShortPlaybackClosing = closing;
      void closing.finally(() => {
        if (window.yytvShortPlaybackClosing === closing) delete window.yytvShortPlaybackClosing;
      });
      return closing;
    };
    window.yytvCloseShortPlayback = closePlayback;
    return () => {
      if (window.yytvCloseShortPlayback === closePlayback) delete window.yytvCloseShortPlayback;
      void closePlayback();
      ${reset};
      ${timers};
    };
  },${dependencies})`);
}

function adaptAccountPlaybackRenderer(source) {
  const [call, recover, episode, result] = matchRenderer(source,
    /await ([\w$]+)\(([\w$]+),([\w$]+)&&\3\.error\|\|"在线播放准备失败"\);return/g);
  source = replace(source, call, `await ${recover}(${episode},${result}&&${result}.error||"在线播放准备失败",${result}?.accountPlaybackBlocked === true || ${result}?.playbackBlocked === true || yytvRecovery?.core === true);return`);
  const escaped = recover.replaceAll('$', '\\$');
  const [recovery, params, fallbackRef] = matchRenderer(source, new RegExp(
    String.raw`\b${escaped}=[\w$]+\.useCallback\(async(\([\w$]+,[\w$]+\))=>\{[^{}]+\{seriesId:[^{}]+\};([\w$]+)\.current=[\w$]+,[\w$]+\([\w$]+\);try\{`, 'g'));
  source = replace(source, recovery, recovery.replace(params, params.slice(0, -1) + ',yytvAccountBlocked)')
    .replace(';try{', `;if (yytvAccountBlocked) { ${fallbackRef}.current = null; return; }try{`));
  const [stop, value, condition] = matchRenderer(source,
    /([\w$]+)=>(\(\1==null\?void 0:\1\.cancelled\)===!0\|\|\(\1==null\?void 0:\1\.code\)==="ERR_CANCELED"\|\|[\w$]+\(\1\)\|\|\(\1==null\?void 0:\1\.code\)==="EMPTY_RESPONSE")/g);
  return replace(source, stop, `${value}=>${value}?.accountPlaybackBlocked === true || ${value}?.playbackBlocked === true || ${condition}`);
}

function adaptAccountProgressRenderer(source) {
  const [save, media, seconds, ended] = matchRenderer(source,
    /window\.electronAPI\.savePlaybackPosition\(([\w$]+)\.seriesId,\1\.vidIndex,([\w$]+),\{duration:\1\.element\.duration,ended:([\w$]+\|\|\1\.element\.ended===!0)\}\)\.catch\(\(\)=>\{\}\)/g);
  // Native pause, ended and a player reset can all report the same completed position.
  return replace(source, save, `(() => {
    const ended = ${ended};
    if (ended && ${media}.yytvFinishedWrite) return;
    const played = ${media}.element.played;
    const write = window.electronAPI.savePlaybackPosition(${media}.seriesId, ${media}.vidIndex, ${seconds}, {
      duration: ${media}.element.duration, ended,
      yytvPlayedSeconds: Array.from({ length: played.length }, (_, index) => played.end(index) - played.start(index)).reduce((sum, seconds) => sum + seconds, 0),
      yytvWatchStart: !${media}.yytvWatchId,
      yytvWatchId: ${media}.yytvWatchId ||= crypto.randomUUID(),
    });
    ${media}.yytvFinishedWrite = ended ? write : null;
    const releaseFailedWrite = () => {
      if (${media}.yytvFinishedWrite === write) ${media}.yytvFinishedWrite = null;
    };
    void write.then(result => { if (!result?.success) releaseFailedWrite(); }, releaseFailedWrite);
  })()`);
}

function adaptAutomaticQualityRenderer(source) {
  const [compat, enabled, advance] = matchRenderer(source,
    /if\(!([\w$]+)\)return;const [\w$]+=!![\w$]+\[[\w$]+\],[\w$]+=[\w$]+\.current;if\([^;]+\)\{[\w$]+\.current\.onlineQuality==="auto"&&([\w$]+)\(\);return\}[\w$]+\([\w$]+,[\w$]+\)/g);
  source = replace(source, compat,
    compat.replace(`if(!${enabled})return`, `if(${advance}(true)||!${enabled})return`)
      .replace(/\{[\w$]+\.current\.onlineQuality==="auto"&&[\w$]+\(\);return\}/, 'return;'));
  source = replace(source, `function ${advance}(){`, `function ${advance}(yytvBeforeCompat){`);
  const [advanceTail] = matchRenderer(source, /`正在自动切换到\$\{[^}]+\}…`\),[\w$]+\([^{}]+?,!0\)\}return!\(/g);
  source = replace(source, advanceTail, advanceTail.replace('}return!(', '}if(yytvBeforeCompat === true)return false;return!('));
  const [, streamingQualities] = matchRenderer(source, /,force:[\w$]+\|\|yytvRetryPrepared,yytvAutoQuality:([\w$]+)\.length>1\}\)/g);
  const [ready, request, result] = matchRenderer(source,
    /([\w$]+)\.streamId=([\w$]+)\.streamId,\1\.codec=\2\.codec,\1\.prepared=!0/g);
  return replace(source, ready, `const yytvQualityIndex = ${streamingQualities}.indexOf(${result}.yytvResolvedQuality);
    if (${streamingQualities}.length > 1 && yytvQualityIndex > ${request}.qualityIndex) {
      ${request}.qualityIndex = yytvQualityIndex;
      ${request}.playbackQuality = ${result}.yytvResolvedQuality;
    }
    ${ready}`);
}

function adaptPlaybackCopy(source, embedded) {
  const [heading, render, translate, originalLabel, progress] = matchRenderer(source,
    /([\w$]+)\.jsx\("p",\{children:([\w$]+)\((([\w$]+)\.phase==="preparing"\?"正在连接片源…":[^}]+?)\)\}\)/g);
  source = replace(source, heading, `${render}.jsx("p",{role:"status",children:${translate}(${embedded} ?
    ${progress}.phase === "waiting-source" ? "等待取源…" :
    ${progress}.phase === "preparing" ? "正在连接片源…" : ${progress}.phase === "queued" ? "排队中" :
    ${progress}.phase === "downloading" ? "正在加载视频…" : "正在准备播放…"
    : ${originalLabel})})`);

  const [progressDetails] = matchRenderer(source,
    /[\w$]+\.jsxs\("span",\{className:"player-placeholder-sub",children:\[[\w$]+\([\w$]+\.phase==="preparing"\?"获取可播放地址"[\s\S]{0,520}?" · 不写入下载目录"\)\]\}\)/g);
  source = replace(source, progressDetails, `(${embedded} ?
    !["waiting-source", "preparing", "queued"].includes(${progress}.phase) && ${progress}.percent > 0 &&
    ${render}.jsx("span",{className:"player-placeholder-sub",children:${translate}(${progress}.percent + "%")})
    : ${progressDetails})`);

  const [waiting, waitingTranslate, episode] = matchRenderer(source,
    /([\w$]+)\("第 \{0\} 集正在下载，完成后自动播放…",\[([\w$]+)\]\)/g);
  const [, episodes] = matchRenderer(source, new RegExp(
    String.raw`const [\w$]+=([\w$]+)\.find\(([\w$]+)=>\2\.vid_index===${episode.replaceAll('$', '\\$')}\);return [\w$]+&&[\w$]+\.status==="downloading"\?`, 'g'));
  source = replace(source, waiting, `(${embedded} ?
    ${waitingTranslate}(${episodes}.find(episode => episode.vid_index === ${episode})?.status === "downloading" ? "正在下载" : "正在准备播放…")
    : ${waiting})`);

  for (const copy of [
    '下载完成后继续本集；取消等待不会停止下载',
    '本应用不提供解锁',
    '点击后继续观看，也可选择其他集数',
    '在线播放不保存到下载目录，准备产生的临时文件会自动清理',
  ]) {
    const [detail] = matchRenderer(source, new RegExp(
      String.raw`[\w$]+\.jsx\("span",\{className:"player-placeholder-sub",children:[\w$]+\(${JSON.stringify(copy)}\)\}\)`, 'g'));
    source = replace(source, detail, `(!${embedded} && ${detail})`);
  }

  for (const [long, short] of [
    ['在线播放（不下载）', '在线播放'],
    ['正在转码为兼容格式（H.264）…', '正在准备播放…'],
    ['% · 正在处理当前视频，完成后切换到兼容片源', '%'],
  ]) {
    const selector = JSON.stringify(long);
    const index = source.lastIndexOf(selector);
    if (index < 0 || source[index - 1] !== '(' || source[index + selector.length] !== ')') throw new Error('短剧播放提示适配点已变化：' + long);
    source = source.slice(0, index) + `${embedded} ? ${JSON.stringify(short)} : ${selector}` + source.slice(index + selector.length);
  }

  for (const pattern of [
    /[\w$]+\(`\$\{[\w$]+\[[\w$]+\]\.toUpperCase\(\)\} 暂不可用，正在尝试\$\{[^`]+\}`\)/g,
    /[\w$]+\(`正在自动切换到\$\{[^`]+\}…`\)/g,
    /[\w$]+\("正在重新获取本集片源…"\)/g,
  ]) {
    const [toast] = matchRenderer(source, pattern);
    source = replace(source, toast, `(!${embedded} && ${toast})`);
  }
  return source;
}

function adaptPlaybackErrorActions(source, embedded) {
  for (const pattern of [
    /[\w$]+\.jsx\("button",\{className:"btn btn-outline",onClick:\(\)=>[\w$]+==null\?void 0:[\w$]+\("settings"\),children:[\w$]+\("播放设置"\)\}\)/g,
    /![\w$]+&&[\w$]+\.jsxs\("button",\{className:"btn btn-outline",onClick:\(\)=>[\w$]+\([\w$]+,!0\),children:\[[\w$]+\.jsx\([\w$]+,\{size:\d+\}\),[\w$]+\("重新转码后播放"\)\]\}\)/g,
    /[\w$]+\.jsx\("button",\{className:"btn btn-outline",onClick:\(\)=>[\w$]+\([\w$]+,!0\),children:[\w$]+\("转码后播放"\)\}\)/g,
  ]) {
    const [action] = matchRenderer(source, pattern);
    source = replace(source, action, `(!${embedded} && ${action})`);
  }

  const [hint] = matchRenderer(source,
    /[\w$]+\|\|\([\w$]+\?"请重新连接片源，或在播放设置中更换画质。安卓兼容转码尚未接入。":"请先重新连接片源；若仍有画面或格式问题，可尝试转码为 H\.264 兼容格式。"\)/g);
  return replace(source, hint, `${embedded} ? "请重试本集。" : (${hint})`);
}

function adaptFrameHandoff(source) {
  // The same media element can move to a different document with its own paint clock.
  const [schedule, decoded, video, reveal, frame] = matchRenderer(source,
    /([\w$]+)=\(\)=>\{if\(!([\w$]+)\.requestVideoFrameCallback\)\{([\w$]+)\(\);return\}cancelAnimationFrame\(([\w$]+)\),\4=requestAnimationFrame\(\(\)=>\{\4=requestAnimationFrame\(\3\)\}\)\}/g);
  source = replace(source, schedule, `${decoded}=()=>{
    if (!${video}.requestVideoFrameCallback) { ${reveal}(); return; }
    yytvPaintWindow?.cancelAnimationFrame(${frame});
    const owner = ${video}.ownerDocument.defaultView || window;
    yytvPaintWindow = owner;
    ${frame} = owner.requestAnimationFrame(() => {
      ${frame} = owner.requestAnimationFrame(${reveal});
    });
  }`);
  const context = name => name.replaceAll('$', '\\$');
  const [effectState] = matchRenderer(source, new RegExp(
    String.raw`let [\w$]+=!1,[\w$]+,${context(frame)};const ${context(reveal)}=\(\)=>\{`, 'g'));
  source = replace(source, effectState, effectState.replace(';const ', ',yytvPaintWindow;const '));
  const [cleanup] = matchRenderer(source, new RegExp(
    String.raw`clearTimeout\([\w$]+\),cancelAnimationFrame\(${context(frame)}\),(?=[\w$]+!=null&&)`, 'g'));
  source = replace(source, cleanup, cleanup.replace('cancelAnimationFrame', 'yytvPaintWindow?.cancelAnimationFrame'));
  for (const method of ['addEventListener', 'removeEventListener']) {
    const listener = `${video}.${method}("seeked",${decoded})`;
    source = replace(source, listener, listener +
      `,${video}.${method}("playing",${decoded}),${video}.${method}("timeupdate",yytvRevealPlayingFrame)`);
  }
  const firstListener = `${video}.addEventListener("loadeddata",${decoded})`;
  return replace(source, firstListener, `const yytvRevealPlayingFrame = (() => {
    let lastTime = ${video}.currentTime;
    return () => {
      const time = ${video}.currentTime;
      const advanced = time > lastTime;
      lastTime = time;
      if (advanced && !${video}.paused && !${video}.seeking && !${video}.error) ${reveal}();
    };
  })();
  ${firstListener}`);
}

function adaptFloatingPlayerWindow(source) {
  source = replace(source, "          titleBarStyle: 'default',",
    "          titleBarStyle: 'default',\n          fullscreenable: false,\n          maximizable: false,");
  source = replace(source, '        floatingWindow = child;', `        floatingWindow = child;
        // Playback state is still driven by the opener when the popup takes the visible Space.
        const restoreThrottling = mainContents.getBackgroundThrottling();
        if (restoreThrottling) mainContents.setBackgroundThrottling(false);`);
  return replace(source, "        child.once('closed', () => {\n          finalize();", `        child.once('closed', () => {
          if (floatingWindow === child && restoreThrottling && !mainContents.isDestroyed()) {
            mainContents.setBackgroundThrottling(true);
          }
          finalize();`);
}

function disableFloatingFullscreen(source) {
  const [owner, documentName] = matchRenderer(source,
    /try\{const ([\w$]+)=\(\(([\w$]+)=[\w$]+\.current\)==null\?void 0:\2\.ownerDocument\)\|\|document;(?=[\s\S]{0,600}?"无法进入或退出全屏，请重试")/g);
  return replace(source, owner, owner + `if (${documentName} !== document) return;`);
}

function adaptFullscreenPlaybackInfo(source, embedded) {
  const [header, fullscreen] = matchRenderer(source,
    /([\w$]+)&&[\w$]+\.jsxs\("div",\{className:"player-now-playing"/g);
  const [, episodes] = matchRenderer(source,
    /seriesTitle:[\w$]+="",episodes:([\w$]+)=\[\],currentIndex:[\w$]+,onEpisodeChange:/g);
  const [episodeLabel, prefix, index] = matchRenderer(source,
    /(className:"player-now-title",children:\[[\w$]+\.jsx\("strong",\{[^}]+\}\),[\w$]+\.jsx\("span",\{children:[\w$]+\("第 \{0\} 集",\[)([\w$]+)\]\)\}\)/g);
  const [clock] = matchRenderer(source,
    /[\w$]+\.jsx\("time",\{className:"player-clock",dateTime:[\w$]+,"aria-label":[\w$]+\(`当前时间 \$\{[\w$]+\}`\),children:[\w$]+\([\w$]+\)\}\)/g);
  source = replace(source, header, header
    .replace(`${fullscreen}&&`, `(${fullscreen}||${embedded})&&`)
    .replace('"player-now-playing"', `"player-now-playing"+(${fullscreen}?"":" yy-short-host-playback-info")`));
  source = replace(source, episodeLabel, `${prefix}${embedded}&&${episodes}.length
    ? ${index}+" / "+${episodes}.length : ${index}${episodeLabel.slice(prefix.length + index.length)}`);
  return replace(source, clock, `${fullscreen}&&${clock}`);
}

function adaptEpisodeSelectionHandoff(source) {
  const [initialization, react, target] = matchRenderer(source,
    /([\w$]+)\.useEffect\(\(\)=>\{let [\w$]+=!1;const [\w$]+=[\w$]+\.current;return [\w$]+\(!0\),\(async\(\)=>\{(?=[\s\S]{0,600}"加载剧库失败: ")[\s\S]{0,700}?\},\[([\w$]+)==null\?void 0:\2\.ts,[\w$]+,[\w$]+,[\w$]+\]\)/g);
  const [, loading, series, detail] = matchRenderer(source,
    /\b([\w$]+)\|\|![\w$]+\|\|[\w$]+\.seriesId!==String\(([\w$]+)\)\|\|String\(([\w$]+)==null\?void 0:\3\.series_id\)!==[\w$]+\.seriesId\|\|\(/g);
  const [, selectedSeries] = matchRenderer(source,
    /([\w$]+)\.current=String\([\w$]+\),[\w$]+\.current=!1,[\w$]+\.current=null,[\w$]+\.current=null,[\w$]+==null\|\|[\w$]+\(String\([\w$]+\)\)/g);
  const [, goToEpisode] = matchRenderer(source, /,onEpisodeChange:([\w$]+),episodesOpen:/g);

  // The library navigation effect also runs for other renders; consume each episode target once.
  return replace(source, initialization, `const yytvSelectedEpisode = ${react}.useRef(null);
  ${initialization.replace('()=>{let ', `() => {
    if (${target}?.episodeOnly && document.documentElement.classList.contains("yytv-embedded-player")) {
      if (yytvSelectedEpisode.current === ${target}) return;
      const id = String(${target}.seriesId);
      const index = ${target}.vidIndex;
      if (!${loading} && ${selectedSeries}.current === id && String(${series}) === id &&
          String(${detail}?.series_id) === id &&
          ${detail}.episodes.some(episode => episode.vid_index === index && episode.vid && !episode.locked)) {
        yytvSelectedEpisode.current = ${target};
        ${goToEpisode}(index, 0, ${target}.autoplay !== false);
        return;
      }
    }
    let `)}`);
}

function adaptCachedHandoff(source) {
  const playerVideo = /([\w$]+)\.jsx\(([\w$]+),(\{\.\.\.([\w$]+)\?\{videoRef:([\w$]+),onBeforeDestroy:[\s\S]{0,150}?crossOrigin:"anonymous",src:([\w$]+)\|\|void 0,className:"player-video",[\s\S]{0,800}?onLoadedMetadata:([\w$]+),[\s\S]{0,5050}?\}\})\)(?=,[\w$]+\.jsx\("canvas",\{ref:[\w$]+,className:"player-transition-frame")/g;
  const [, , , , software, activeVideo, videoUrl, metadata] = matchRenderer(source, playerVideo);
  const [refs, react, preparedJobs] = matchRenderer(source,
    /const [\w$]+=([\w$]+)\.useRef\(""\),[\w$]+=\1\.useRef\(0\),[\w$]+=\1\.useRef\(null\),[\w$]+=\1\.useRef\(null\),([\w$]+)=\1\.useRef\(\[\]\),[\w$]+=\1\.useRef\(new Map\)/g);
  const embedded = 'document.documentElement.classList.contains("yytv-embedded-player")';
  source = replace(source, refs, `const yytvStandbyVideo=${react}.useRef(null), yytvWarmRequest=${react}.useRef(null),
    yytvPromotion=${react}.useRef(null), yytvWaitingHandoff=${react}.useRef(null), yytvAudioOutput=${react}.useRef(null);
  const yytvQualityHint = ${react}.useRef(null);
  const yytvHealthRecovery = ${react}.useRef(null), yytvRestartCurrent = ${react}.useRef(null);
  const yytvPrefers720 = (id, quality) => quality === "auto" &&
    yytvQualityHint.current?.id === String(id) && yytvQualityHint.current.confirmed;
  const [yytvVideoSlot,setYytvVideoSlot]=${react}.useState(0), [yytvWarmUrl,setYytvWarmUrl]=${react}.useState("");
  const yytvConnectSlotAudio = video => {
    if (!${embedded} || ${software} || typeof window.AudioContext !== "function" ||
        !/^hongguo-(?:stream:\\/\\/play\\/|local:\\/\\/f\\/)/.test(video.currentSrc)) return;

    let output = yytvAudioOutput.current;
    if (!output) {
      try {
        output = { context: new window.AudioContext({ latencyHint: "interactive" }), slots: new WeakMap() };
        yytvAudioOutput.current = output;
      } catch { return; }
    }
    if (output.context.state !== "running") {
      // Leave unconnected elements on native output until the shared sink can accept audio.
      void output.context.resume().catch(() => {});
      return;
    }

    // Keep one audio sink alive while the two native video elements alternate.
    for (const slot of [video, yytvStandbyVideo.current]) {
      if (!slot || output.slots.has(slot)) continue;
      try {
        const node = output.context.createMediaElementSource(slot);
        node.connect(output.context.destination);
        output.slots.set(slot, node);
      } catch { /* Native audio remains available if the source cannot be attached. */ }
    }
  };
  ${react}.useEffect(() => () => {
    const output = yytvAudioOutput.current;
    yytvAudioOutput.current = null;
    if (output) void output.context.close().catch(() => {});
  }, []);
  const yytvClearStandby = () => {
    if (!yytvWarmRequest.current) return;
    yytvWarmRequest.current = null;
    setYytvWarmUrl("");
  };
  const yytvStandbyFor = (request, url, seek) => {
    if (!url || seek !== 0 || yytvWarmRequest.current !== request) return null;
    const current = ${activeVideo}.current;
    const standby = yytvStandbyVideo.current;
    const owner = current?.ownerDocument;
    if (!current || standby?.ownerDocument !== owner || owner.pictureInPictureElement === current ||
        owner.fullscreenElement === current || standby.getAttribute("src") !== url || standby.error) return null;
    return standby;
  };
  const yytvEnoughOpeningBuffer = video => {
    if (!video || video.currentSrc !== video.src || video.readyState < 3 ||
        !video.videoWidth || video.seeking || video.error) return false;
    const needed = Math.min(1.0, Number.isFinite(video.duration) ? video.duration : Infinity);
    const buffered = video.buffered;
    return buffered.length > 0 && buffered.start(0) <= 0.05 && buffered.end(0) >= needed;
  };
  const yytvAwaitOpeningBuffer = (video, signal) => new Promise(resolve => {
    const source = video.getAttribute("src");
    const clock = video.ownerDocument.defaultView || window;
    let frame;
    const done = () => {
      clearTimeout(deadline);
      clock.cancelAnimationFrame(frame);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const check = () => {
      if (video.getAttribute("src") !== source || video.error || yytvEnoughOpeningBuffer(video)) {
        done();
      } else frame = clock.requestAnimationFrame(check);
    };
    // Video progress events can lag updates to the buffered ranges.
    const deadline = setTimeout(done, 1200);
    signal.addEventListener("abort", done, { once: true });
    check();
  });
  const yytvWarmFor = request => {
    const result = request.yytvPreparedResult;
    const current = ${activeVideo}.current;
    if (!${embedded} || ${software} || !current || current.paused || current.readyState < 3 ||
        current.ownerDocument.pictureInPictureElement === current ||
        !result?.streaming || typeof result.url !== "string" || !result.url.startsWith("hongguo-stream://play/") ||
        request.yytvWarmFailed || yytvWarmRequest.current === request) return;
    if (result.yytvResolvedQuality === "1080p" && yytvPrefers720(request.seriesId, request.quality) &&
        yytvRetryStandbyAt720(request)) return;
    yytvWarmRequest.current = request;
    setYytvWarmUrl(result.url);
  };
  ${refs}`);

  const [release, jobToRelease] = matchRenderer(source,
    /[\w$]+\.useCallback\(([\w$]+)=>\{\1!=null&&window\.electronAPI\.releaseOnlinePlay\(\{requestId:\1\.requestId,streamId:\1\.streamId\}\)\.catch\(\(\)=>\{\}\)\},\[\]\)/g);
  source = replace(source, release, release.replace('=>{', `=>{if(${jobToRelease} && yytvWarmRequest.current === ${jobToRelease}) {
    yytvWarmRequest.current = null;
    setYytvWarmUrl("");
  }`));

  const [ready, job, result] = matchRenderer(source,
    /if\(([\w$]+)\.ready=\(([\w$]+)==null\?void 0:\2\.success\)===!0,/g);
  source = replace(source, ready, `${job}.yytvPreparedResult=${result}?.success===true?${result}:null;
    if (${job}.yytvNextPrefetch && ${preparedJobs}.current.includes(${job})) yytvWarmFor(${job});
    ${ready}`);

  const [read, response, prefetched, active, request] = matchRenderer(source,
    /let ([\w$]+)=([\w$]+)\?await \2\.promise:null;if\(([\w$]+)\.current!==([\w$]+)\)return/g);
  source = replace(source, read, read.replace(`let ${response}=${prefetched}?await ${prefetched}.promise:null`,
    `let ${response}=${prefetched}?(${prefetched}.yytvPreparedResult??await ${prefetched}.promise):null`));

  const [qualityStart, qualityIndex, qualities, requestedIndex, stopFallback] = matchRenderer(source, new RegExp(
    String.raw`const ([\w$]+)=${prefetched.replaceAll('$','\\$')}&&([\w$]+)\.length>1\?${request.replaceAll('$','\\$')}\.qualityIndex\+1:([\w$]+);for\(let [\w$]+=\1;[^;]+&&!([\w$]+)\(${response.replaceAll('$','\\$')}\)&&[^;]+;`, 'g'));
  source = replace(source, qualityStart, `const yytvRetryPrepared = ${embedded} && !!${prefetched} &&
    !${stopFallback}(${response}) && (${prefetched}.yytvWarmFailed || !${response}?.success);
    if (yytvRetryPrepared) {
      yytvClearStandby();
      await window.electronAPI.releaseOnlinePlay({ requestId: ${request}.requestId }).catch(() => {});
      if (${active}.current !== ${request}) return;
      ${response} = null;
    }
    const ${qualityIndex}=yytvRetryPrepared ? (${prefetched}.yytvWarmFailed ? ${request}.qualityIndex : ${requestedIndex})
      : ${prefetched}&&${qualities}.length>1?${request}.qualityIndex+1:
        (yytvChangingEpisode && !yytvForceSource && yytvPrefers720(${request}.yytvSeriesId, "auto") && ${qualities}[1] === "720p"
          ? Math.max(${requestedIndex}, 1) : ${requestedIndex});
    ${qualityStart.slice(qualityStart.indexOf('for('))}`);
  const [foregroundPrepare, series, foregroundForce] = matchRenderer(source,
    /prepareOnlinePlay\(\{requestId:[\w$]+\.requestId,vid:[\w$]+\.vid,seriesId:([\w$]+),vidIndex:[\w$]+,quality:[\w$]+\[[\w$]+\],force:([\w$]+)\}\)/g);
  source = replace(source, foregroundPrepare, foregroundPrepare.replace(`,force:${foregroundForce}`,
    `,force:${foregroundForce}||yytvRetryPrepared,yytvAutoQuality:${qualities}.length>1`));
  source = replace(source, 'const yytvRetryPrepared =', `const yytvForceSource = ${foregroundForce};
    const yytvRetryPrepared =`);
  const [qualityLoop, attemptIndex] = matchRenderer(source, new RegExp(
    String.raw`for\(let ([\w$]+)=${qualityIndex.replaceAll('$','\\$')};[^;]+;\1\+\+\)\{`, 'g'));
  source = replace(source, qualityLoop, `const yytvCoreAttempts = yytvRecovery?.core === true
    ? (${coreRecoveryQualityIndices.toString()})(${qualityIndex}, ${qualities}.length > 1, yytvRecovery) : null;
    const yytvQualityAttempts = yytvCoreAttempts || Array.from({ length: Math.max(0, ${qualities}.length - ${qualityIndex}) }, (_, offset) => ${qualityIndex} + offset);
    for (const ${attemptIndex} of yytvQualityAttempts) {
      if (${response}?.success || ${stopFallback}(${response})) break;
      if (yytvCoreAttempts) {
        if (navigator.onLine === false) break;
        if (${attemptIndex} !== ${qualityIndex}) yytvRecovery[${attemptIndex} === 1 ? "downgraded" : "reconnect"] = true;
        if (${attemptIndex} === 1 && yytvRecovery.downgraded) yytvReject1080(${request}.yytvSeriesId);
      }
    `);
  source = replace(source, refs, `${react}.useEffect(() => {
    if (yytvQualityHint.current?.id !== String(${series})) yytvQualityHint.current = null;
  }, [${series}]);
  ${refs}`);

  const [begin, seek, target] = matchRenderer(source, new RegExp(
    String.raw`\b${active.replaceAll('$','\\$')}\.current=\w+,[\w$]+\.current=([\w$]+),[\w$]+\(([\w$]+)\),[\w$]+\(null\);const [\w$]+=\(${prefetched.replaceAll('$','\\$')}==null\?void 0:${prefetched.replaceAll('$','\\$')}\.ready\)===!0;`, 'g'));
  if (!begin.includes(`=${request},`)) throw new Error("短剧预缓存请求适配点已变化");
  const [reset, resetName, autoplayArg, preserveArg, save, snapshot, loadedMedia] = matchRenderer(source,
    /([\w$]+)=[\w$]+\.useCallback\(\(([\w$]+)=!0,([\w$]+)=!1\)=>\{[^;]+,([\w$]+)\(!0\),([\w$]+)\(\);const [\w$]+=([\w$]+)\.current;\6\.current=null,[\w$]+==null\|\|[\w$]+\.element\.pause\(\)/g);
  source = replace(source, reset, reset.replace(`(${autoplayArg}=!0,${preserveArg}=!1)`,
    `(${autoplayArg}=!0,${preserveArg}=!1,yytvSkipSnapshot=false)`)
    .replace(`,${save}(!0),${snapshot}();`, `,${save}(!0);yytvWaitingHandoff.current?.abort();yytvWaitingHandoff.current=null;if (!yytvSkipSnapshot) ${snapshot}();`));
  const [start] = matchRenderer(source, new RegExp(
    String.raw`\b${resetName.replaceAll('$','\\$')}\([\w$]+,${foregroundForce.replaceAll('$','\\$')}===!1\),[\w$]+\([\w$]+=>\{const [\w$]+=\{\.\.\.[\w$]+\};return delete [\w$]+\[${target.replaceAll('$','\\$')}\],[\w$]+\}\);`, 'g'));
  source = replace(source, start, `(() => {
    const previous = ${loadedMedia}.current;
    const previousRequest = ${active}.current;
    yytvChangingEpisode = ${embedded} && (
      !!previous && previous.seriesId === ${series} && previous.vidIndex !== ${target} ||
      previousRequest?.yytvEpisodeHandoff === true && previousRequest.vid === yytvTargetVid
    );
    const standby = ${prefetched} && yytvStandbyFor(${prefetched}, ${prefetched}.yytvPreparedResult?.url, ${seek});
    const ready = yytvEnoughOpeningBuffer(standby);
    ${start.replace(`,${foregroundForce}===!1)`, `,${foregroundForce}===!1,!!ready)`).slice(0, -1)};
  })();`);
  const [selection, sourceIntent, episode] = matchRenderer(source, new RegExp(
    String.raw`([\w$]+\.current=\x60\$\{${series.replaceAll('$','\\$')}\}:\$\{${target.replaceAll('$','\\$')}\}\x60;)const ${seek.replaceAll('$','\\$')}=[^;]+?,${prefetched.replaceAll('$','\\$')}=[^;]+?\.vid===([\w$]+)\.vid[^;]+;`, 'g'));
  source = replace(source, selection, `let yytvChangingEpisode = false;
  const yytvSwitchStarted = performance.now();
  let yytvWaitForBufferMs = 0;
  const yytvTargetVid = ${episode}.vid;
  ${selection.slice(sourceIntent.length).replace('const ', 'let ')}
  yytvWaitingHandoff.current?.abort();
  yytvWaitingHandoff.current = null;
  const yytvCandidate = ${prefetched} && yytvStandbyFor(${prefetched}, ${prefetched}.yytvPreparedResult?.url, ${seek});
  if (yytvCandidate && !yytvEnoughOpeningBuffer(yytvCandidate) && ${loadedMedia}.current) {
    const previous = ${loadedMedia}.current;
    const controller = new AbortController();
    yytvWaitingHandoff.current = controller;
    const bufferStarted = performance.now();
    await yytvAwaitOpeningBuffer(yytvCandidate, controller.signal);
    yytvWaitForBufferMs = performance.now() - bufferStarted;
    if (yytvWaitingHandoff.current !== controller) return;
    yytvWaitingHandoff.current = null;
    if (${loadedMedia}.current !== previous) return;
    if (yytvCandidate.error) ${prefetched}.yytvWarmFailed = true;
    if (!${preparedJobs}.current.includes(${prefetched})) ${prefetched} = null;
  }
  ${sourceIntent}`);
  source = replace(source, begin, begin + `
    ${request}.yytvEpisode = ${target};
    ${request}.yytvRecovery = yytvRecovery || { reconnect: false, downgraded: false };
    ${request}.yytvEpisodeHandoff = yytvChangingEpisode || yytvRecovery?.quiet === true;
    ${request}.yytvSeriesId = String(${series});
    ${request}.yytvAutomaticQuality = ${qualities}.length > 1;
    if (yytvChangingEpisode) ${request}.yytvTiming = {
      started: yytvSwitchStarted, waitForBufferMs: yytvWaitForBufferMs, sourceStarted: performance.now(), episode: ${target},
    };
  `);

  const [endedTeardown, oldCleanup, nextEpisode, oldRefresh] = matchRenderer(source,
    /([\w$]+&&[\w$]+)&&\(([\w$]+)&&[\w$]+\(\),[\w$]+\.current=null,\([\w$]+=[\w$]+\.current\)==null\|\|[\w$]+\.pause\(\),\([\w$]+=[\w$]+\.current\)==null\|\|[\w$]+\.removeAttribute\("src"\),\([\w$]+=[\w$]+\.current\)==null\|\|[\w$]+\.load\(\),[\w$]+\.current="",([\w$]+\([\w$]+=>\{const [\w$]+=\{\.\.\.[\w$]+\};return delete [\w$]+\[[\w$]+\],[\w$]+\}\))\)(?=,\2\?\([\w$]+\(\2\.vid_index,0\))/g);
  source = replace(source, endedTeardown, `${oldCleanup}&&(() => {
    if (!${embedded} || !${nextEpisode}?.vid) ${endedTeardown.slice(oldCleanup.length+3, endedTeardown.lastIndexOf(',' + oldRefresh))};
    ${oldRefresh};
  })()`);
  const [releaseEnded, released, releaseCurrent] = matchRenderer(source, new RegExp(
    String.raw`const ([\w$]+)=${oldCleanup.replaceAll('$','\\$')}\?([\w$]+)\(\):null;`, 'g'));
  source = replace(source, releaseEnded, `const yytvWaitForNext = ${embedded} && !!${nextEpisode}?.vid;
  let yytvNextStart;
  const ${released}=${oldCleanup}&&!yytvWaitForNext?${releaseCurrent}():null;`);
  const [advanceEpisode, nextAction] = matchRenderer(source, new RegExp(
    String.raw`${nextEpisode.replaceAll('$','\\$')}\?\(([\w$]+)\(${nextEpisode.replaceAll('$','\\$')}\.vid_index,0\),[\w$]+\(!0\)\)`, 'g'));
  source = replace(source, advanceEpisode, advanceEpisode.replace(`(${nextAction}(`, `(yytvNextStart=${nextAction}(`));
  const [cleanup, cleanupResult] = matchRenderer(source, new RegExp(
    String.raw`await ${released.replaceAll('$','\\$')},window\.electronAPI\.cleanupWatchedEpisode\([\w$]+,[\w$]+\)\.then\(async ([\w$]+)=>\{`, 'g'));
  source = replace(source, cleanup, 'await yytvNextStart,' + cleanup);
  const [refresh, refreshStats, loadEpisodes] = matchRenderer(source,
    /,([\w$]+)\(\),([\w$]+)\(([\w$]+)\);const [\w$]+=await window\.electronAPI\.compatCacheStatus\(\)/g);
  source = replace(source, refresh, refresh.replace(`,${refreshStats}(),${loadEpisodes}(`,
    `;if (${embedded} && !${cleanupResult}.count) return;
    ${refreshStats}();if (!${embedded}) ${loadEpisodes}(`));
  const [activate] = matchRenderer(source, new RegExp(
    String.raw`\b${request.replaceAll('$','\\$')}\.streamId=${response.replaceAll('$','\\$')}\.streamId,${request.replaceAll('$','\\$')}\.codec=${response.replaceAll('$','\\$')}\.codec,${request.replaceAll('$','\\$')}\.prepared=!0`, 'g'));
  source = replace(source, activate, `const yytvTiming = ${request}.yytvTiming;
    ${request}.yytvMediaUrl = ${response}.url;
    ${request}.yytvMediaQuality = ${response}.yytvResolvedQuality || ${request}.playbackQuality;
    ${request}.yytvCoreMedia = ${response}.yytvCoreMedia === true;
    ${request}.yytvCoreDenied = false;
    if (yytvTiming) {
      yytvTiming.sourceReady = performance.now();
      yytvTiming.path = ${prefetched} && !yytvRetryPrepared ? "prepared" : "online";
      yytvTiming.url = ${response}.url;
    }
    if (${prefetched} && yytvWarmRequest.current === ${prefetched}) {
      const standby = yytvStandbyFor(${prefetched}, ${response}.url, ${seek});
      if (standby) {
        if (yytvTiming) yytvTiming.path = "warm";
        const current = ${activeVideo}.current;
        yytvPromotion.current = { video: standby, focus: standby.ownerDocument.activeElement === current };
        setYytvVideoSlot(slot => 1 - slot);
      }
      yytvClearStandby();
    }
    ${request}.yytvUsingPrefetch = ${embedded} && !!${prefetched} && !yytvRetryPrepared;
    ${activate}`);

  const [, holdingFrame] = matchRenderer(source,
    /&&([\w$]+)&&([\w$]+)&&![\w$]+&&![\w$]+&&![\w$]+&&[\w$]+\.jsxs\("div",\{className:"compat-overlay",role:"status",children:\[[^;]{0,350}?"正在等待新画面…"/g);
  const [, setHolding] = matchRenderer(source, new RegExp(
    String.raw`\[${holdingFrame.replaceAll('$','\\$')},([\w$]+)\]=${react.replaceAll('$','\\$')}\.useState\(!1\)`, 'g'));
  const [loadingOverlay, canPlay] = matchRenderer(source,
    /([\w$]+)&&[\w$]+&&![\w$]+&&[\w$]+\.jsxs\("div",\{className:"compat-overlay",role:"status",children:\[[\w$]+\.jsx\([\w$]+,\{size:26,className:"spin"\}\),[\w$]+\.jsx\("p",\{children:[\w$]+\("正在加载视频…"\)/g);
  const quiet = `${active}.current?.yytvEpisodeHandoff`;
  source = replace(source, loadingOverlay, `!${quiet}&&${loadingOverlay}`);
  const [placeholder, playbackError] = matchRenderer(source,
    /![\w$]+&&[\w$]+\.jsx\("div",\{className:`player-placeholder\$\{[\w$]+&&!([\w$]+)\?" player-placeholder-over-frame":""\}`/g);
  source = replace(source, placeholder, placeholder.replace('&&', `&&(!${quiet} || ${playbackError})&&`));

  const [onWaiting, version, mediaVersion] = matchRenderer(source,
    /onWaiting:\(\)=>\{[\w$]+&&([\w$]+)===([\w$]+)\.current&&[\w$]+\(!0\)\}/g);
  source = replace(source, onWaiting, onWaiting.replace('()=>', 'yytvWaitingEvent=>').replace(`${version}===${mediaVersion}.current&&`,
    `${version}===${mediaVersion}.current&&(!${embedded} || (yytvWaitingEvent.currentTarget === ${activeVideo}.current &&
      yytvWaitingEvent.currentTarget.currentSrc === ${videoUrl} && !yytvWaitingEvent.currentTarget.ended && yytvWaitingEvent.currentTarget.readyState < 3))&&`));

  const [, , volume, muted] = matchRenderer(source,
    /([\w$]+)\.volume=([\w$]+)\.current,\1\.muted=([\w$]+)\.current,[^()]+\)\)return;const [\w$]+=[\w$]+\.current;[\w$]+\.current=\{source:/g);
  const [recovery, retryFlag, mediaEvent] = matchRenderer(source,
    /([\w$]+)\.current=!([\w$]+)\.currentTarget\.paused;const ([\w$]+)=\([\w$]+=[\w$]+\.currentTarget\.error\)==null\?void 0:[\w$]+\.code,/g);
  const [, reconnectName] = matchRenderer(source, /if\([\w$]+&&([\w$]+)\(\)\)return;const [\w$]+=\[3,4\]\.includes\([\w$]+\)/g);
  const [, selectedIndex] = matchRenderer(source, new RegExp(
    String.raw`function ${reconnectName.replaceAll('$','\\$')}\(\)\{var [\w$]+;const [\w$]+=` + '`' + String.raw`\$\{[\w$]+\}:\$\{([\w$]+)\}` + '`', 'g'));
  const [, startOnline, position, loaded, autoplay] = matchRenderer(source, new RegExp(
    String.raw`([\w$]+)\(${selectedIndex.replaceAll('$','\\$')},([\w$]+)\(\),!0,([\w$]+)\.current\?!\3\.current\.element\.paused:([\w$]+)\.current,[\w$]+\),!0\)`, 'g'));
  const [launch] = matchRenderer(source, new RegExp(
    String.raw`\b${startOnline.replaceAll('$','\\$')}=[\w$]+\.useCallback\(async\([\w$]+,[\w$]+,[\w$]+=!1,[\w$]+=!0,[\w$]+=0\)=>`, 'g'));
  source = replace(source, launch, launch.replace('=0)=>', '=0,yytvRecovery)=>'));
  const [releaseActive, releasedRequest] = matchRenderer(source,
    /const ([\w$]+)=([\w$]+)\.current;if\(\2\.current=null,\1\)return window\.electronAPI\.releaseOnlinePlay\(\{requestId:\1\.requestId,streamId:\1\.streamId\}\)/g);
  source = replace(source, releaseActive, releaseActive.replace(';if(', `;clearTimeout(${releasedRequest}?.yytvRetryTimer);if(`));
  const [reconnect] = matchRenderer(source, new RegExp(
    String.raw`function ${reconnectName.replaceAll('$','\\$')}\([\w$]*\)\{var [\w$]+;`, 'g'));
  source = replace(source, reconnect, reconnect + `if (${active}.current?.yytvCoreMedia) return false;`);
  const [progress, progressEvent, progressRequest] = matchRenderer(source,
    /onOnlinePlayProgress\(([\w$]+)=>\{const ([\w$]+)=[\w$]+\.current;if\(!\(!\2\|\|\1\.requestId!==\2\.requestId\)\)\{/g);
  source = replace(source, progress, progress + `if (${progressEvent}.yytvCoreDenied) { ${progressRequest}.yytvCoreDenied = true; return; }`);
  const [onlineError] = matchRenderer(source,
    /if\([\w$]+&&\([\w$]+===2\|\|[\w$]+\)\)\{[\w$]+\([\w$]+,"在线播放失败，正在尝试本地文件或下载"\)/g);
  source = replace(source, onlineError, onlineError.replace('&&', `&&!${active}.current?.yytvCoreMedia&&`));
  source = replace(source, recovery, recovery.replace(`${retryFlag}.current=!${mediaEvent}.currentTarget.paused;`,
    `if (yytvRecoverFailedMedia(${mediaEvent}.currentTarget)) return;
    ${retryFlag}.current = ${loaded}.current?.played ? !${mediaEvent}.currentTarget.paused : ${autoplay}.current;
    `));
  const [noPictureCheck, pictureVideo, showPlaybackFailure, tryCompat] = matchRenderer(source,
    /([\w$]+)&&\1\.videoWidth===0&&!\1\.paused&&\1\.currentTime>\.3&&\(([\w$]+)\(!0\),([\w$]+\([\w$]+\))\)/g);
  source = replace(source, noPictureCheck, noPictureCheck.slice(0, noPictureCheck.indexOf(`&&(${showPlaybackFailure}`)) + `&&(() => {
    const failure = { reason: "no-picture", persists: video => video.videoWidth === 0,
      show() { ${showPlaybackFailure}(true); ${tryCompat}; } };
    if (!yytvRecoverFailedMedia(${pictureVideo}, failure)) failure.show();
  })()`);
  const [metadataDeclaration] = matchRenderer(source, new RegExp(
    String.raw`const ${metadata.replaceAll('$','\\$')}=[\w$]+=>\{const [\w$]+=[\w$]+\.currentTarget;`, 'g'));
  source = replace(source, metadataDeclaration, `const yytvReject1080 = id => {
    if (/^\\d+$/.test(id) && yytvQualityHint.current?.id !== id) yytvQualityHint.current = { id, confirmed: false };
  };
  const yytvConfirm720 = id => {
    if (yytvQualityHint.current?.id === id) yytvQualityHint.current.confirmed = true;
  };
  const yytvRetryStandbyAt720 = job => {
    if (job.quality !== "auto" || !/^\\d+$/.test(job.seriesId) || job.yytvTried720 ||
        !${preparedJobs}.current.includes(job)) return false;
    job.yytvTried720 = true;
    const previous = job.yytvPreparedResult;
    job.yytvPreparedResult = null;
    job.ready = false;
    job.yytvWarmFailed = false;
    job.qualityIndex = 1;
    job.playbackQuality = "720p";
    if (yytvWarmRequest.current === job) yytvClearStandby();
    job.promise = (async () => {
      await window.electronAPI.releaseOnlinePlay({requestId: job.requestId, streamId: previous?.streamId}).catch(() => {});
      if (!${preparedJobs}.current.includes(job) && ${active}.current !== job) return {success: false, cancelled: true};
      const result = await window.electronAPI.prepareOnlinePlay({
        requestId: job.requestId, vid: job.vid, seriesId: job.seriesId, vidIndex: job.vidIndex, quality: "720p",
        force: true, prefetch: ${active}.current !== job, yytvNextPrefetch: job.yytvNextPrefetch,
      }).catch(() => ({success: false}));
      if (!${preparedJobs}.current.includes(job) && ${active}.current !== job) {
        if (result?.streamId) void window.electronAPI.releaseOnlinePlay({streamId: result.streamId}).catch(() => {});
        return {success: false, cancelled: true};
      }
      job.ready = result?.success === true;
      job.yytvPreparedResult = job.ready ? result : null;
      if (job.ready && job.yytvNextPrefetch && ${preparedJobs}.current.includes(job)) yytvWarmFor(job);
      return result;
    })();
    return true;
  };
  const yytvRecoverFailedMedia = (video, pictureFailure) => {
    const request = ${active}.current;
    const error = video.error?.code ?? (pictureFailure ? 3 : undefined);
    if (!request || video !== ${activeVideo}.current || (video.currentSrc || video.getAttribute("src")) !== request.yytvMediaUrl ||
        ![2, 3, 4].includes(error)) return false;
    if (request.yytvCoreMedia) {
      if (request.yytvRetryTimer) return true;
      const recovery = request.yytvRecovery;
      const action = (${coreMediaRecovery.toString()})({ code: error, quality: request.yytvMediaQuality,
        automatic: request.yytvAutomaticQuality, denied: request.yytvCoreDenied,
        online: navigator.onLine !== false, recovery });
      void window.yytvPlayer.command("playback-failure", {
        episode: request.yytvEpisode, code: error, quality: request.yytvMediaQuality, action: action || "manual",
        phase: ${loaded}.current?.played ? "playing" : "startup", pictureFailure: video.error ? undefined : pictureFailure?.reason,
      }).catch(() => {});
      if (!action) return false;
      const resume = ${position}();
      const shouldPlay = ${loaded}.current?.played ? !video.paused : ${autoplay}.current;
      request.yytvRetryTimer = window.setTimeout(() => {
        request.yytvRetryTimer = null;
        if (${active}.current !== request || ${activeVideo}.current !== video) return;
        if (pictureFailure && !video.error && (video.paused || video.seeking || video.ended || !pictureFailure.persists(video))) return;
        if (request.yytvCoreDenied || navigator.onLine === false) {
          if (pictureFailure) pictureFailure.show();
          else video.dispatchEvent(new Event("error"));
          return;
        }
        recovery[action] = true;
        recovery.core = true;
        recovery.quiet = request.yytvEpisodeHandoff;
        const qualityIndex = yytvRecoveryQualityIndex(request, action);
        void ${startOnline}(request.yytvEpisode, resume, true, shouldPlay, qualityIndex, recovery);
      }, 350);
      return true;
    }
    if (error === 3 && request.yytvAutomaticQuality && request.yytvMediaQuality === "1080p" && request.qualityIndex === 0) {
      yytvReject1080(request.yytvSeriesId);
      ${startOnline}(${selectedIndex}, ${position}(), true, ${autoplay}.current, 1);
      return true;
    }
    if (!request.yytvUsingPrefetch) return false;
    request.yytvUsingPrefetch = false;
    ${startOnline}(${selectedIndex}, ${position}(), true, ${autoplay}.current, request.qualityIndex ?? 0);
    return true;
  };
  const yytvRecoveryQualityIndex = (request, action) => {
    if (action === "downgraded") return 1;
    if (request.yytvCoreMedia && request.yytvAutomaticQuality) {
      return { "1080p": 0, "720p": 1, auto: 2 }[request.yytvMediaQuality] ?? request.qualityIndex ?? 0;
    }
    return request.qualityIndex ?? 0;
  };
  ${react}.useLayoutEffect(() => {
    const promoted = yytvPromotion.current;
    if (!promoted) return;
    yytvPromotion.current = null;
    const current = ${activeVideo}.current;
    if (!${canPlay} || current !== promoted.video || current.getAttribute("src") !== ${videoUrl}) return;
    if (current.error && yytvRecoverFailedMedia(current)) return;
    current.volume = ${volume}.current;
    current.muted = ${muted}.current;
    if (current.readyState >= 1 && current.currentSrc === ${videoUrl}) ${metadata}({ currentTarget: current });
    if (current.currentSrc === ${videoUrl} && current.readyState >= 3 && current.videoWidth && !current.seeking) ${setHolding}(false);
    if (promoted.focus) current.focus({ preventScroll: true });
  }, [yytvVideoSlot, ${videoUrl}, ${canPlay}]);
  ${react}.useLayoutEffect(() => {
    yytvRestartCurrent.current = (qualityIndex, recovery) => ${startOnline}(${selectedIndex}, ${position}(), true, true, qualityIndex, recovery);
  }, [${startOnline}, ${selectedIndex}, ${position}]);
  ${react}.useEffect(() => {
    const current = ${active}.current;
    const video = ${activeVideo}.current;
    if (!${embedded} || ${software} || !${canPlay} || !video || !${videoUrl}.startsWith("hongguo-stream://play/") ||
        current?.yytvMediaUrl !== ${videoUrl}) return;
    const key = current.yytvSeriesId + ":" + current.vid;
    if (yytvHealthRecovery.current?.key !== key) yytvHealthRecovery.current = { key, reconnect: false, downgraded: false };
    const recovery = current.yytvCoreMedia ? current.yytvRecovery : yytvHealthRecovery.current;
    const inspect = (${createPlaybackHealthMonitor.toString()})(() => { recovery.reconnect = false; });
    let presented, frameCallback;
    if (video.requestVideoFrameCallback) {
      const trackFrame = (_now, frame) => {
        presented = frame.presentedFrames;
        frameCallback = video.requestVideoFrameCallback(trackFrame);
      };
      frameCallback = video.requestVideoFrameCallback(trackFrame);
    }
    const reset = () => inspect();
    const events = ["pause", "seeking", "ratechange", "waiting"];
    for (const event of events) video.addEventListener(event, reset);
    const timer = window.setInterval(() => {
      const media = ${loaded}.current;
      const owner = video.ownerDocument;
      if (${active}.current !== current || ${activeVideo}.current !== video || video.currentSrc !== ${videoUrl} ||
          media?.element !== video || media.version !== ${mediaVersion}.current || !media.played ||
          !${autoplay}.current || video.paused || video.seeking || video.ended || video.error || current.yytvCoreDenied ||
          current.yytvRecoveryExhausted ||
          video.duration - video.currentTime < 0.5 || navigator.onLine === false ||
          (owner.hidden && owner.pictureInPictureElement !== video)) return reset();
      const canDowngrade = current.yytvAutomaticQuality && current.yytvMediaQuality === "1080p" &&
        !recovery.downgraded;
      const counters = video.getVideoPlaybackQuality?.();
      const time = video.currentTime;
      const rate = video.playbackRate;
      let bufferedMs = 0;
      for (let index = 0; index < video.buffered.length; index++) {
        if (video.buffered.start(index) > time + 0.05) break;
        bufferedMs = Math.max(bufferedMs, (video.buffered.end(index) - time) * 1000 / rate);
      }
      const ready = video.readyState;
      const health = inspect({ now: performance.now(), time, rate, presented, ready, bufferedMs, hasPicture: video.videoWidth > 0,
        frames: counters?.totalVideoFrames, dropped: counters?.droppedVideoFrames, canDowngrade });
      if (!health) return;
      const action = (${playbackHealthRecovery.toString()})(health.reason, canDowngrade, recovery);
      if (!action) {
        if (current.yytvCoreMedia && recovery.reconnect) {
          current.yytvRecoveryExhausted = true;
          ${showPlaybackFailure}(true);
        }
        return;
      }
      reset();
      recovery[action] = true;
      recovery.core = current.yytvCoreMedia;
      void window.yytvPlayer.command("playback-health", {
        ...health, action, episode: current.yytvEpisode, quality: current.yytvMediaQuality,
        positionMs: Math.round(time * 1000), rate, bufferedMs: Math.round(bufferedMs), ready,
      }).catch(() => {});
      void yytvRestartCurrent.current(yytvRecoveryQualityIndex(current, action), recovery);
    }, 2000);
    return () => {
      window.clearInterval(timer);
      if (frameCallback !== undefined) video.cancelVideoFrameCallback?.(frameCallback);
      for (const event of events) video.removeEventListener(event, reset);
    };
  }, [yytvVideoSlot, ${videoUrl}, ${canPlay}, ${software}]);
  ${metadataDeclaration}`);

  const [metadataReady, videoElement] = matchRenderer(source,
    /([\w$]+)\.currentSrc&&\1\.currentSrc!==[\w$]+\)return;[\w$]+&&[\w$]+\(!1\),[\w$]+\.current=\{element:\1,seriesId:/g);
  source = replace(source, metadataReady, metadataReady.replace(')return;', `)return;yytvConnectSlotAudio(${videoElement});`));

  const [onPlay, playEvent] = matchRenderer(source,
    /onPlay:([\w$]+)=>\{const [\w$]+=[\w$]+\.current;if\([^{}]+\)\{\1\.currentTarget\.pause\(\);return\}\}/g);
  source = replace(source, onPlay, onPlay.slice(0,-1) + `
    const output = yytvAudioOutput.current;
    if (output?.slots.has(${playEvent}.currentTarget) && output.context.state !== "running") {
      void output.context.resume().catch(() => {});
    }
  }`);

  const [update, prepareNext] = matchRenderer(source, /onTimeUpdate:([\w$]+),onPlay:/g);
  source = replace(source, update, `onTimeUpdate:event => {
    ${prepareNext}(event);
    const media = ${loadedMedia}.current;
    if (${active}.current && media?.version === ${mediaVersion}.current && media.element === event.currentTarget &&
        event.currentTarget.currentSrc === ${videoUrl} && event.currentTarget.currentTime >= 1) {
      ${active}.current.yytvEpisodeHandoff = false;
    }
  },onPlay:`);
  const [playing, playingEvent] = matchRenderer(source,
    /onPlaying:([\w$]+)=>\{[\w$]+\(\1\),[\w$]+\(\1\)\},onWaiting:/g);
  const [playingStart, playingEnd] = playing.split('{');
  source = replace(source, playing, `${playingStart}{
    const video = ${playingEvent}.currentTarget;
    const request = ${active}.current;
    if (request && video === ${activeVideo}.current && video.currentSrc === request.yytvMediaUrl) {
      request.yytvRecoveryExhausted = false;
      if (request.yytvCoreMedia && request.playbackQuality === "720p" && video.videoWidth && video.videoHeight) {
        const failure = { reason: "quality-mismatch", persists: target => Math.min(target.videoWidth, target.videoHeight) !== 720,
          show() { ${showPlaybackFailure}(true); } };
        if (failure.persists(video)) {
          if (!yytvRecoverFailedMedia(video, failure)) failure.show();
          return;
        }
        if (request.yytvAutomaticQuality) yytvConfirm720(request.yytvSeriesId);
      }
    }
    ${playingEnd.slice(0, -'},onWaiting:'.length)};
    const timing = request?.yytvTiming;
    if (timing && !timing.reported && timing.url === video.currentSrc && video.requestVideoFrameCallback) {
      timing.reported = true;
      video.requestVideoFrameCallback(() => {
        if (${active}.current !== request || video.currentSrc !== timing.url) return;
        const presented = performance.now();
        void window.yytvPlayer.command("playback-timing", {
          episode: timing.episode, path: timing.path, totalMs: Math.round(presented - timing.started),
          waitForBufferMs: Math.round(timing.waitForBufferMs),
          waitForSourceMs: Math.round(timing.sourceReady - timing.sourceStarted),
          firstFrameMs: Math.round(presented - timing.sourceReady),
        }).catch(() => {});
      });
    }
  },onWaiting:`);
  const [onlineSelection, selectionCall] = matchRenderer(source, new RegExp(
    String.raw`(${startOnline.replaceAll('$','\$')}\([\w$]+,[\w$]+,!1,[\w$]+\));return(?=\}[\w$]+\.current=null;const [\w$]+=)`, 'g'));
  source = replace(source, onlineSelection, `return ${selectionCall}`);
  const [video, jsx, element, props] = matchRenderer(source, playerVideo);
  // Keep each keyed video mounted so promotion retains its decoded frame and media session.
  return replace(source, video, `((playerProps) => !${embedded} || ${software}
    ? ${jsx}.jsx(${element}, playerProps)
    : [0,1].map(slot => ${jsx}.jsx(${element}, slot === yytvVideoSlot ? { ...playerProps, preload: "auto" } : {
        ref: yytvStandbyVideo, crossOrigin: "anonymous", src: yytvWarmUrl || undefined,
        preload: yytvWarmUrl ? "auto" : "none", muted: true, disablePictureInPicture: true,
        tabIndex: -1, "aria-hidden": true, className: "yy-short-standby-video",
        style: { position: "absolute", inset: 0, width: "100%", height: "100%", opacity: 0, pointerEvents: "none" },
        onCanPlay: event => {
          const target = event.currentTarget, job = yytvWarmRequest.current;
          if (job?.quality === "auto" && target === yytvStandbyVideo.current && target.currentSrc === job.yytvPreparedResult?.url &&
              job.yytvPreparedResult.yytvResolvedQuality === "720p") yytvConfirm720(String(job.seriesId));
        },
        onError: event => {
          const target = event.currentTarget, request = yytvWarmRequest.current;
          if (request && target === yytvStandbyVideo.current && target.src === request.yytvPreparedResult?.url) {
            if (target.error?.code === 3 && request.yytvPreparedResult.yytvResolvedQuality === "1080p" &&
                request.quality === "auto") {
              yytvReject1080(String(request.seriesId));
              if (yytvRetryStandbyAt720(request)) return;
            }
            request.yytvWarmFailed = true;
            yytvClearStandby();
          }
        },
      }, slot)))(${props})`);
}

function adaptDanmakuFramePacing(source) {
  const loops = [
    [/(const ([\w$]+)=([\w$]+)=>\{if\(([\w$]+)=0,![\w$]+\(\)\)return;)const [\w$]+=([\w$]+)===void 0\?0:Math\.max\(0,\(\3-\5\)\/1e3\)\*[\w$]+\.playbackRate;\5=\3;const [\w$]+=![\w$]+\.seeking/g, ' === undefined'],
    [/(const ([\w$]+)=([\w$]+)=>\{if\(([\w$]+)=0,![\w$]+\(\)\)\{([\w$]+)=0;return\})const [\w$]+=\5\?Math\.min\(\(\3-\5\)\/1e3,\.1\)\*[\w$]+\.playbackRate:\.001/g, ' === 0'],
  ];
  for (const [pattern, reset] of loops) {
    const [match, start, tick, timestamp, frame, previous] = matchRenderer(source, pattern);
    source = replace(source, match, `const yytvAllowDanmakuFrame = (${createDanmakuFrameGate.toString()})();
    ${start}
    if (!yytvAllowDanmakuFrame(${timestamp}, ${previous}${reset})) {
      ${frame} = requestAnimationFrame(${tick});
      return;
    }
    ${match.slice(start.length)}`);
  }
  return source;
}

function adaptPlayerRenderer(source) {
  source = adaptPlayerLifetime(source);
  source = adaptPlaybackCleanup(source);
  source = adaptAccountPlaybackRenderer(source);
  source = adaptAccountProgressRenderer(source);
  source = adaptCachedHandoff(adaptFrameHandoff(source));
  source = adaptEpisodeSelectionHandoff(source);
  source = adaptDanmakuFramePacing(source);
  source = disableFloatingFullscreen(source);
  const embedded = 'document.documentElement.classList.contains("yytv-embedded-player")';
  source = adaptFullscreenPlaybackInfo(source, embedded);
  source = disablePlayerCompatibilityMode(source);
  source = adaptPrefetch(source, embedded);
  const [, floating] = matchRenderer(source, /"aria-label":[\w$]+\(([\w$]+)\?"退出画中画":"画中画"\)/g);
  const [volume, renderer, translateVolume, icon, slider] = matchRenderer(source,
    /([\w$]+)\.jsxs\("div",\{className:"player-controls-volume",children:\[\1\.jsx\("button",\{type:"button","data-player-control":!0,"aria-label":([\w$]+)\([^)]*\),onClick:\(\)=>\{[^}]+\},children:(.*?)\}\),(\1\.jsx\("input",\{type:"range","aria-label":\2\("音量"\).*?\}\))\]\}\)/g);
  source = replace(source, volume, `(${embedded} && ${floating} ? ${renderer}.jsxs("details", {
    className: "player-controls-volume yy-short-floating-volume", "data-player-menu": true,
    onBlur: event => {
      if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
    },
    onKeyDown: event => {
      if (event.key !== "Escape" || !event.currentTarget.open) return;
      event.stopPropagation();
      event.currentTarget.open = false;
      event.currentTarget.firstElementChild.focus();
    },
    children: [${renderer}.jsx("summary", {
      "aria-label": ${translateVolume}("音量"), title: ${translateVolume}("音量"), children: ${icon}
    }), ${renderer}.jsx("div", {className: "yy-short-volume-popover", children: ${slider}})]
  }) : ${volume})`);
  // Capture the generated identifiers. The upstream controls, local preferences and key bindings remain authoritative.
  const [, danmaku, jsx] = matchRenderer(source, /([\w$]+)&&([\w$]+)\.jsxs\("div",\{className:"player-controls-danmaku"/g);
  const [speedRow, translate] = matchRenderer(source, /![\w$]+&&[\w$]+\.jsxs\("label",\{children:\[([\w$]+)\("播放速度"\)/g);
  const [speedButton, , , rate, changeRate] = matchRenderer(source,
    /([\w$]+)\.jsxs\("button",\{type:"button","data-player-control":!0,className:"player-controls-rate","aria-label":([\w$]+)\("增加播放速度"\),title:\2\(`播放速度 \$\{([\w$]+)\}×[^`]+`\),onClick:\(\)=>([\w$]+)\(\3>=4\?1:Math\.min\(4,\3\+\.25\)\),children:\[\2\(\3\),"×"\]\}\)/g);
  source = replace(source, speedButton, `(${embedded} ? ${jsx}.jsxs("details", {
    className: "yy-short-speed", "data-player-menu": true,
    onBlur: event => {
      if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
    },
    onToggle: event => {
      const menu = event.currentTarget;
      menu.firstElementChild.setAttribute("aria-expanded", String(menu.open));
      if (menu.open) menu.querySelector('[aria-checked="true"]')?.focus();
    },
    onKeyDown: event => {
      if (!event.currentTarget.open) return;
      const menu = event.currentTarget;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        menu.open = false;
        menu.firstElementChild.focus();
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        const options = Array.from(menu.querySelectorAll("button"));
        const index = options.indexOf(event.target);
        options[Math.min(options.length - 1, Math.max(0, index + (event.key === "ArrowDown" ? 1 : -1)))]?.focus();
      }
    },
    children: [
      ${jsx}.jsxs("summary", {"aria-label": ${translate}("播放速度"), title: ${translate}("播放速度"),
        children: [${translate}(${rate}), "×"]}),
      ${jsx}.jsx("div", {className: "yy-short-speed-list", role: "radiogroup", "aria-label": ${translate}("播放速度"),
        children: Array.from({length: 16}, (_, index) => 4 - index / 4).map(value => ${jsx}.jsxs("button", {
          type: "button", role: "radio", "aria-checked": value === ${rate},
          onClick: event => {
            const menu = event.currentTarget.closest("details");
            ${changeRate}(value);
            menu.open = false;
            menu.firstElementChild.focus();
          },
          children: [${translate}(value), "×"]
        }, value))})
    ]
  }) : ${speedButton})`);
  const [settingsLink] = matchRenderer(source, /[\w$]+&&[\w$]+\.jsx\("button",\{type:"button","aria-label":[\w$]+\("播放设置"\)/g);
  source = replace(source, settingsLink, `!${embedded}&&${settingsLink}`);
  const [sizeInput] = matchRenderer(source, /"aria-label":[\w$]+\("弹幕字号"\),type:"range",min:"\d+",max:"\d+",step:"\d+"/g);
  const fontSize = `${danmaku}.settings.fontSize`;
  source = replace(source, speedRow, `${embedded}&&${danmaku}&&${jsx}.jsxs("label", {
    className: "yy-short-danmaku-size",
    children: [${jsx}.jsx("span", {children: ${translate}("弹幕字号")}),
      ${jsx}.jsx("input", {${sizeInput.replace(/"aria-label":[\w$]+/, '"aria-label":' + translate)},
        "aria-valuetext": ${fontSize} + " px", value: ${fontSize},
        onChange: event => ${danmaku}.update({fontSize: Number(event.target.value)})}),
      ${jsx}.jsx("span", {"aria-hidden": true, children: ${fontSize} + " px"})]
  }),!${embedded}&&${speedRow}`);

  const [shortcuts, desktop, actions, action, , key, actionLabel] = matchRenderer(source,
    /(![\w$]+&&)([\w$]+)\.map\(([\w$]+)=>([\w$]+)\.jsxs\("span",\{children:\[([\w$]+\([\w$]+\([\w$]+\[\3\.id\],[\w$]+\)\)),"：",([\w$]+\(\3\.label\))\]\},\3\.id\)\)/g);
  source = replace(source, shortcuts, `${desktop}(${embedded} ? ${jsx}.jsxs("section", {
    className: "yy-short-shortcuts", "aria-label": ${translate}("快捷键"),
    children: [${jsx}.jsx("strong", {children: ${translate}("快捷键")}),
      ${jsx}.jsx("ul", {children: ${actions}.map(${action} => ${jsx}.jsxs("li", {
        children: [${jsx}.jsx("span", {children: ${actionLabel}}), ${jsx}.jsx("kbd", {children: ${key}})]
      }, ${action}.id))})]
  }) : ${shortcuts.slice(desktop.length)})`);

  const [cleaned, count, successToast] = matchRenderer(source,
    /([\w$]+\.count>0&&)([\w$]+\(`第 \$\{[\w$]+\} 集已看完，清理文件和缓存（释放 \$\{[\w$]+\([\w$]+\.freed\)\}）`\))/g);
  source = replace(source, cleaned, `${count}!${embedded}&&${successToast}`);
  const [cleanupFailed, argument, failureToast] = matchRenderer(source,
    /\.catch\(([\w$]+)=>([\w$]+\(`第 \$\{[\w$]+\} 集自动清理失败：\$\{\1\.message\}`\))\)/g);
  source = replace(source, cleanupFailed, `.catch(${argument}=>!${embedded}&&${failureToast})`);

  const [localQuality, currentQualityRule] = matchRenderer(source,
    /\.fileUrl&&\([\w$]+\|\|[\w$]+\([\w$]+,[\w$]+\)!==[\w$]+\.current\)&&\(([^()]+\([^()]+\)\|\|![\w$]+\([^()]+\))\)/g);
  source = replace(source, localQuality, localQuality.replace(currentQualityRule, `${embedded}||${currentQualityRule}`));
  source = adaptPlaybackCopy(adaptAutomaticQualityRenderer(source), embedded);
  source = adaptPlaybackErrorActions(source, embedded);
  const [prefetch, prefetchJob, prefetchQualities] = matchRenderer(source,
    /prepareOnlinePlay\(\{requestId:([\w$]+)\.requestId,vid:\1\.vid,seriesId:\1\.seriesId,vidIndex:\1\.vidIndex,quality:([\w$]+)\[[\w$]+\],prefetch:[\w$]+\.current!==\1\}\)/g);
  const [prefetchLoop, counter] = matchRenderer(source, new RegExp(
    String.raw`let [\w$]+;for\(let ([\w$]+)=0;\1<${prefetchQualities.replaceAll('$', '\\$')}\.length;\1\+\+\)\{if\([\w$]+\.current\|\|![\w$]+\.current\.includes\(${prefetchJob.replaceAll('$', '\\$')}\)`, 'g'));
  source = replace(source, prefetchLoop, prefetchLoop.replace(`let ${counter}=0;`,
    `let ${counter}=yytvPrefers720(${prefetchJob}.seriesId,${prefetchJob}.quality) && ${prefetchQualities}[1] === "720p" ? 1 : 0;`));
  source = replace(source, prefetch, prefetch.slice(0, -2) + `,yytvAutoQuality:${prefetchQualities}.length>1,yytvNextPrefetch:${prefetchJob}.yytvNextPrefetch})`);
  const [skip, episode, targets, , retained, item, matchKey] = matchRenderer(source,
    /for\(const ([\w$]+) of ([\w$]+)\)\{const ([\w$]+)=[\w$]+\([\w$]+,\1\.vid,[\w$]+\);if\(([\w$]+)\.some\(([\w$]+)=>([\w$]+\(\5\.seriesId,\5\.vid,\5\.quality\)===\3)\)\)continue;/g);
  source = replace(source, skip, skip.slice(0, skip.indexOf(';if(') + 1) + `
    const yytvRetainedPrefetch=${retained}.find(${item}=>${matchKey});
    const yytvNextPrefetch=${episode}===${targets}[0];
    if(yytvRetainedPrefetch){
      if(yytvRetainedPrefetch.yytvNextPrefetch!==yytvNextPrefetch){
        yytvRetainedPrefetch.yytvNextPrefetch=yytvNextPrefetch;
        window.electronAPI.promoteOnlinePlay({requestId:yytvRetainedPrefetch.requestId,yytvNextPrefetch}).catch(()=>{});
      }
      if (yytvNextPrefetch) yytvWarmFor(yytvRetainedPrefetch);
      continue;
    }`);
  const [newPrefetch] = matchRenderer(source, new RegExp(String.raw`const ${prefetchJob.replaceAll('$', '\$')}=\{requestId:crypto.randomUUID\(\),vid:[\w$]+\.vid,seriesId:[\w$]+,vidIndex:[\w$]+\.vid_index,quality:[\w$]+,ready:!1\}`, 'g'));
  source = replace(source, newPrefetch, newPrefetch.slice(0, -1) + ',yytvNextPrefetch}');
  const [cast] = matchRenderer(source,
    /prepareOnlinePlay\(\{seriesId:[\w$]+,vid:[\w$]+\.vid,vidIndex:[\w$]+\.vid_index,requestId:[\w$]+\.requestId,prefetch:!0\}\)/g);
  return replace(source, cast, cast.slice(0, -2) + ',yytvInteractive:!0})')
    .replaceAll('看完一集后删除该集已下载的视频、在线播放缓存和转码缓存。下载文件会永久删除；需要时可重新下载。保存后生效。',
      '看完一集后清理在线播放和转码缓存。本集已有离线下载时跳过。保存后生效。')
    .replaceAll('After watching, delete the episode’s downloaded video, online playback cache and conversion cache. Downloaded files are permanently deleted; download again if needed. Applies after saving.',
      'Clear online playback and conversion cache after watching. Skip episodes downloaded for offline use. Applies after saving.')
    .replaceAll('看完一集后，将永久删除该集已下载的视频、在线播放缓存和转码缓存。需要时可重新下载。',
      '看完一集后清理在线播放和转码缓存。本集已有离线下载时跳过。')
    .replaceAll('After watching an episode, its downloaded video, online playback cache and conversion cache will be permanently deleted. Download again if needed.',
      'Clear online playback and conversion cache after watching. Skip episodes downloaded for offline use.');
}

function adaptCachedPlayback(source) {
  source = replace(source, "ipcMain.handle('search-resolve', async (event, seriesId) => {",
    `function preferredPlaybackCache(seriesId, vid, vidIndex, quality, automatic, access) {
  return host.findPlaybackCache({ seriesId, vid, vidIndex, quality, automatic, onlineCache,
    onlineCacheKey: (sourceVid, variant) => accountPlaybackCacheKey(sourceVid, variant, access), compatPathFor });
}

ipcMain.handle('search-resolve', async (event, seriesId, offlineEpisode) => {`);
  source = replace(source, '    const data = await hongguo.fetchEpisodeList(String(seriesId));\n    upsertSeriesRegistry(data);',
    `    const sid = String(seriesId);
    if (/^\\d+$/.test(sid) && Number.isSafeInteger(offlineEpisode) && offlineEpisode >= 0) {
      const stored = seriesRegistry.find(row => String(row.series_id) === sid && !row.forgotten);
      const episode = stored?.episodes?.find(row => !row.locked && (!offlineEpisode || Number(row.vid_index) === offlineEpisode));
      const index = Number(episode?.vid_index);
      if (Number.isSafeInteger(index) && index > 0 && (
        (await getSeriesView(sid)).scan.ordered.some(row => row.vid_index === index) ||
        preferredPlaybackCache(sid, String(episode.vid), index, '1080p', true))) return { success: true, data: stored };
    }
    const data = await hongguo.fetchEpisodeList(sid);
    upsertSeriesRegistry(data);`);
  source = replace(source, "    if (status === 'missing' && scanned && scanned.task !== task) {",
    "    if (status !== 'completed' && scanned && scanned.task !== task) {");
  source = replace(source, '    let entry = onlineCache.get(key), cached = !!entry;', `    const registered = !force && /^\\d+$/.test(sourceVid) && Number.isSafeInteger(session.vidIndex) && session.vidIndex > 0 &&
      seriesRegistry.find(row => String(row.series_id) === session.seriesId)?.episodes?.some(episode =>
        !episode.locked && String(episode.vid) === sourceVid && Number(episode.vid_index) === session.vidIndex);
    const local = registered ? preferredPlaybackCache(session.seriesId, sourceVid, session.vidIndex, quality, payload.yytvAutoQuality === true, access) : undefined;
    if (local?.file) {
      releaseOnlineSession(streamId);
      return { success: true, url: localPlayUrl(local.file, () => isRegularFile(local.file)), size: local.size, cached: true, codec: 'h264' };
    }
    if (local?.entry) session.cacheKey = local.key;
    let entry = local?.entry || (local === undefined ? onlineCache.get(key) : null), cached = !!entry;`);
  return replace(source, '    const result = await deleteEpisodeFile(sid, idx, autoDeleteCheck);', `    if (![...onlineCache.values()].some(matches) && !compatFiles.some(file => fs.existsSync(file))) {
      return { success: true, count: 0, freed: 0, skipped: true };
    }
    const entry = seriesRegistry.find(row => String(row.series_id) === sid);
    if (collectSeriesEpisodeFiles(sid, entry?.series_title || '').ordered.some(row => row.vid_index === idx)) {
      return { success: true, count: 0, freed: 0, skipped: true };
    }
    const result = { success: true, count: 0, freed: 0, failed: 0 };`);
}

function adaptAccountPlayback(source) {
  source = replace(source, '          info = await awaitMediaOperation(hongguo.fetchPlayUrlSingle(vid, seriesId,',
    '          info = await awaitMediaOperation((options.lookup ?? hongguo.fetchPlayUrlSingle)(vid, seriesId,');
  source = replace(source, "ipcMain.handle('prepare-online-play', async (event, payload) => {", `function accountPlaybackCacheKey(vid, quality, access) {
  return onlineCacheKey(vid, quality) + (access ? ':account:' + access.scope : '');
}

ipcMain.handle('prepare-online-play', async (event, payload) => {`);
  source = replace(source, '  const sourceVid = String(vid), key = onlineCacheKey(sourceVid, quality), streamId = randomUUID();',
    '  const sourceVid = String(vid), streamId = randomUUID();');
  source = replace(source, 'cacheKey: key, requestId, prefetch,', 'cacheKey: null, requestId, prefetch,');
  source = replace(source, '    if (force) deleteOnlineCacheEntry(key);', `    const access = null; // The account is used only by cloud synchronization.
    if (!onlineSessions.has(streamId)) throw Object.assign(new Error('已取消播放'), { code: 'ERR_CANCELED' });
    access?.requireCurrent();
    const accountAutomatic = !!access && (quality === 'auto' || payload.yytvAutoQuality === true);
    const key = accountPlaybackCacheKey(sourceVid, accountAutomatic ? 'auto' : quality, access);
    session.cacheKey = key;
    session.accountAccess = access;
    session.accountLookup = accountAutomatic ? (vid, sid, options) =>
      access.lookup(vid, sid, { ...options, allowLowerQuality: true }) : access?.lookup;
    if (force) deleteOnlineCacheEntry(key);`);
  source = replace(source, 'const prepared = await withMediaRecovery(sourceVid,seriesId,{playInfo:checkedPlayInfo,quality,force,signal:controller.signal},async playInfo => {',
    `const prepared = await withMediaRecovery(sourceVid, seriesId, {
            playInfo: checkedPlayInfo, quality, force, signal: controller.signal,
            lookup: session.accountLookup,
          }, async playInfo => {`);
  source = replace(source, "            const entry = {quality,codec:playInfo.codec === 'bytevc2'",
    `            const sourcePixels = Math.min(Number(playInfo.width), Number(playInfo.height));
            const resolvedQuality = accountAutomatic
              ? (sourcePixels >= 1080 ? '1080p' : sourcePixels >= 720 ? '720p' : 'auto') : quality;
            const entry = {quality:resolvedQuality,codec:playInfo.codec === 'bytevc2'`);
  source = replace(source, '          prepared.lastUsed = Date.now();', '          access?.requireCurrent();\n          prepared.lastUsed = Date.now();');
  source = replace(source, '    session.entry = { ...entry }; entry.lastUsed = Date.now();',
    '    access?.requireCurrent();\n    session.entry = { ...entry }; entry.lastUsed = Date.now();');
  source = replace(source, "      cached, streaming: !!entry.playInfo, codec: entry.codec || '' };",
    "      cached, streaming: !!entry.playInfo, codec: entry.codec || '', ...(accountAutomatic ? { yytvResolvedQuality: entry.quality } : {}) };");
  source = replace(source, '    return { success: false, error: error.message, code: error.code,\n      ...(Array.isArray(error.sources)',
    '    return { success: false, error: error.message, code: error.code,\n      ...(error.accountPlaybackBlocked ? { accountPlaybackBlocked: true } : {}),\n      ...(Array.isArray(error.sources)');
  source = replace(source, "    if (!session || !session.entry) return new Response('not ready', { status: 404 });",
    "    if (!session || !session.entry || (session.accountAccess && !session.accountAccess.isCurrent())) return new Response('not ready', { status: 404 });");
  return replace(source, '{ playInfo: entry.playInfo, quality: entry.quality, signal: controller.signal, recover: !session.mediaStarted }',
    '{ playInfo: entry.playInfo, quality: entry.quality, signal: controller.signal, recover: !session.mediaStarted, lookup: session.accountLookup }');
}

function adaptPlaybackPriority(source) {
  source = replace(source, "const { boundedSignal, throwIfAborted } = require('./src/native/request-signal');",
    `const { boundedSignal, throwIfAborted } = require('./src/native/request-signal');
const { PLAYBACK_PRIORITY } = require('./src/native/yytv-playback-queue.cjs');`);
  source = replaceSection(source, '  const pending = session.job;\n', '\nfunction clearOnlineCache()',
    `  releaseOnlineWork(session.job);
}

function releaseOnlineWork(job) {
  if (!job || job.downloadConsumers || [...onlineSessions.values()].some(session => session.job === job)) return;
  job.controller.abort();
  if (onlinePreparing.get(job.key) === job) onlinePreparing.delete(job.key);
}
`);
  source = replace(source, '        source.token.subscribe(cancel);\n        task.qualityNotice',
    '        pending.downloadConsumers++;\n        source.token.subscribe(cancel);\n        task.qualityNotice');
  source = replace(source, "          source.token.unsubscribe(cancel);\n          task.qualityNotice = '';",
    "          source.token.unsubscribe(cancel);\n          pending.downloadConsumers--;\n          releaseOnlineWork(pending);\n          task.qualityNotice = '';");
  source = replace(source, '      onSourceReady: numeric ? clearHongguoSourceBackoff : null }, async playInfo => {',
    `      getPriority: () => PLAYBACK_PRIORITY.download,
      onPhase(phase) {
        task.qualityNotice = phase === 'waiting-source' ? '等待取源' : '';
        sendToRenderer('download-progress', { id, qualityNotice: task.qualityNotice });
      }, onSourceReady: numeric ? clearHongguoSourceBackoff : null }, async playInfo => {`);
  source = replace(source, '  const rounds = options.recover !== false && /^\\d{1,30}$/.test(String(vid)) ? 3 : 1;',
    `  const appSource = /^\\d{1,30}$/.test(String(vid));
  const rounds = options.recover !== false && appSource ? 3 : 1;`);
  source = replaceSection(source, '          lookup = boundedSignal(controller.signal, 30000);', '        }\n      } catch (error) {',
    `          // The App queue starts its deadline after it takes this job off the queue.
          if (!appSource) lookup = boundedSignal(controller.signal, 30000);
          const signal = lookup?.signal ?? controller.signal;
          info = await awaitMediaOperation((options.lookup ?? hongguo.fetchPlayUrlSingle)(vid, seriesId, {
            quality: options.quality, allowLowerQuality: options.allowLowerQuality, force: options.force || round > 0,
            signal, getPriority: options.getPriority, onPhase: options.onPhase,
          }), signal);
          throwIfAborted(signal);
`);
  source = replace(source, 'cacheKey: null, requestId, prefetch, requests: new Set()',
    'cacheKey: null, requestId, prefetch, nextPrefetch: payload.yytvNextPrefetch === true, interactive: payload.yytvInteractive === true, requests: new Set()');
  source = replace(source, '        job = { controller, force };', `        job = { key, controller, force, downloadConsumers: 0 };
        const getPriority = () => {
          let priority = job.downloadConsumers ? PLAYBACK_PRIORITY.download : PLAYBACK_PRIORITY.prefetch;
          for (const waiter of onlineSessions.values()) {
            if (waiter.job !== job) continue;
            if (!waiter.prefetch || waiter.interactive) return PLAYBACK_PRIORITY.playback;
            if (waiter.nextPrefetch) priority = PLAYBACK_PRIORITY.nextEpisode;
          }
          return priority;
        };
        // Assign the first session before any phase callbacks can run.
        session.job = job;`);
  source = replace(source, 'for (const active of onlineSessions.values()) if (active.cacheKey === key) {',
    'for (const active of onlineSessions.values()) if (active.job === job) {');
  source = replace(source, '            lookup: session.accountLookup,\n          }, async playInfo => {',
    `            lookup: session.accountLookup, getPriority, onPhase: phase => progress(0, 0, phase),
          }, async playInfo => {
            const onlyPrefetch = ![...onlineSessions.values()].some(waiter => waiter.job === job && !waiter.prefetch);`);
  source = replace(source, "if (!prefetch && !force && playInfo.source === 'app'", "if (!onlyPrefetch && !force && playInfo.source === 'app'");
  source = replace(source, "else if (!prefetch && !playInfo.spadeA", "else if (!onlyPrefetch && !playInfo.spadeA");
  return replace(source, "      session.prefetch = false;\n      if (session.job?.progress)",
    `      if (typeof payload.yytvNextPrefetch === 'boolean') {
        session.nextPrefetch = payload.yytvNextPrefetch;
        continue;
      }
      session.prefetch = false;
      if (session.job?.progress)`);
}

function adaptCorePlayback(source) {
  source = replace(source,
    '    let entry = local?.entry || (local === undefined ? onlineCache.get(key) : null), cached = !!entry;',
    `    let entry = local?.entry || (local === undefined ? onlineCache.get(key) : null), cached = !!entry;
    if (!entry && /^\\d{1,30}$/.test(sourceVid)) {
      const controller = new AbortController();
      session.requests.add(controller);
      try {
        const coreMedia = await host.corePlayback(sourceVid, quality, controller.signal, {
          fresh: force, prefetch: prefetch && !session.interactive, exact720: quality === '720p',
        });
        if (!coreMedia || (quality !== 'auto' && coreMedia.quality !== quality && payload.yytvAutoQuality !== true)) {
          throw new Error('所选清晰度暂无可用片源');
        }
        entry = { coreMedia, quality: coreMedia.quality, codec: coreMedia.codec, size: coreMedia.size,
          lastUsed: Date.now(), seriesId: session.seriesId, vidIndex: session.vidIndex };
      } catch (error) {
        if (!onlineSessions.has(streamId)) throw Object.assign(new Error('已取消播放'), { code: 'ERR_CANCELED' });
        if (host.isCoreDenied(error)) throw Object.assign(error, { playbackBlocked: true });
        throw new Error('短剧片源暂不可用，请重试');
      } finally {
        session.requests.delete(controller);
      }
      if (!onlineSessions.has(streamId)) throw Object.assign(new Error('已取消播放'), { code: 'ERR_CANCELED' });
    }`);
  source = replace(source, '      cached, streaming: !!(entry.playInfo || entry.rangedMp4), codec:',
    '      cached, streaming: !!(entry.coreMedia || entry.playInfo || entry.rangedMp4), yytvCoreMedia: !!entry.coreMedia, codec:');
  source = replace(source, '...(accountAutomatic ? { yytvResolvedQuality: entry.quality } : {})',
    '...(accountAutomatic || entry.coreMedia ? { yytvResolvedQuality: entry.quality } : {})');
  source = replace(source, '      ...(error.accountPlaybackBlocked ? { accountPlaybackBlocked: true } : {}),',
    `      ...(error.accountPlaybackBlocked ? { accountPlaybackBlocked: true } : {}),
      ...(error.playbackBlocked ? { playbackBlocked: true } : {}),`);
  source = replace(source, 'async function requestMedia(playInfo, options = {}) {', `async function requestMedia(playInfo, options = {}) {
  if (playInfo.coreMedia) return host.coreDownloadStream(playInfo.coreMedia, options);`);
  source = replace(source, '    try {\n      return await withMediaRecovery(session.vid, entry.seriesId,',
    `    try {
      if (entry.coreMedia) {
        const response = await host.coreStream(entry.coreMedia, request.method, range, controller.signal, cleanup);
        if (!response.body) cleanup();
        return response;
      }
      return await withMediaRecovery(session.vid, entry.seriesId,`);
  source = replace(source, "      if (error.code === 'MEDIA_TOO_LARGE') sendToRenderer('online-play-progress', { requestId: session.requestId, code: error.code, error: error.message });",
    `      if (entry.coreMedia && !controller.signal.aborted && host.isCoreDenied(error)) {
        sendToRenderer('online-play-progress', { requestId: session.requestId, yytvCoreDenied: true });
        return new Response(null, { status: error.mediaStatus });
      }
      if (error.code === 'MEDIA_TOO_LARGE') sendToRenderer('online-play-progress', { requestId: session.requestId, code: error.code, error: error.message });`);
  source = replace(source, "function localMediaBody(file, options) {\n  const stream = fs.createReadStream(file, options);\n  localFileReaders.set(file, (localFileReaders.get(file) || 0) + 1);\n  stream.once('close', () => {", `function trackLocalMedia(file) {
  localFileReaders.set(file, (localFileReaders.get(file) || 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;`);
  source = replace(source, '  });\n  return Readable.toWeb(stream);\n}\n\nfunction registerLocalProtocol', `  };
}

function registerLocalProtocol`);
  return replaceSection(source, '      if (range) {\n        const { start, end } = range;\n        return new Response(request.method', '    } catch (e) {\n      console.error(\'[Local]', `      const release = trackLocalMedia(filePath);
      try {
        const response = await host.coreOffline(filePath, size, request.method,
          range ? 'bytes=' + range.start + '-' + range.end : null, request.signal, release);
        if (!response.body) release();
        return response;
      } catch (error) {
        release();
        throw error;
      }
`);
}

function adaptRangedPlayback(source) {
  source = replace(source, 'function registerStreamProtocol() {', `const { openRangedMp4 } = require('./src/native/yytv-ranged-mp4.cjs');

async function readPlaybackRange(playInfo, start, end, signal) {
  const response = await requestMedia(playInfo, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    headers: { Range: 'bytes=' + start + '-' + end },
    validateStatus: status => status < 500,
  });
  try {
    if ([401, 403, 429].includes(response.status)) {
      throw Object.assign(new Error('视频请求失败（HTTP ' + response.status + '）'),
        { code: 'MEDIA_RANGE_REJECTED', mediaStatus: response.status });
    }
    const range = /^bytes (\\d+)-(\\d+)\\/(\\d+)$/.exec(response.headers['content-range'] || '');
    const size = Number(range?.[3]);
    const last = Math.min(end, size - 1);
    if (response.status !== 206 || !Number.isSafeInteger(size) || size > ONLINE_MAX_BYTES
        || Number(range?.[1]) !== start || Number(range?.[2]) !== last || last < start) {
      throw Object.assign(new Error('视频不支持分段读取'), { code: 'MP4_RANGE_UNSUPPORTED' });
    }
    const bytes = [];
    let length = 0;
    for await (const chunk of response.data) {
      length += chunk.length;
      if (length > last - start + 1) throw mediaTransferError('视频分段响应超出请求范围');
      bytes.push(chunk);
    }
    if (length !== last - start + 1) throw mediaTransferError('视频分段响应不完整');
    return { size, data: Buffer.concat(bytes, length) };
  } finally {
    response.data.destroy();
  }
}

function rangedPlaybackResponse(request, session, ranged) {
  const range = mediaRange(request.headers.get('range'), ranged.size);
  if (range === false) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + ranged.size } });
  const { start, end } = range || { start: 0, end: ranged.size - 1 };
  const headers = { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes',
    'Content-Length': String(end - start + 1), 'Cache-Control': 'no-store' };
  if (range) headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + ranged.size;
  let body = null;
  if (request.method !== 'HEAD') {
    session.mediaStarted = true;
    const controller = new AbortController();
    const reader = Readable.from(ranged.stream(start, end, controller.signal), { objectMode: false, highWaterMark: 1 });
    const abort = () => reader.destroy();
    const cancel = () => controller.abort();
    session.requests.add(controller);
    request.signal.addEventListener('abort', cancel, { once: true });
    controller.signal.addEventListener('abort', abort, { once: true });
    reader.once('close', () => {
      session.requests.delete(controller);
      request.signal.removeEventListener('abort', cancel);
      controller.signal.removeEventListener('abort', abort);
    });
    if (request.signal.aborted) cancel();
    body = Readable.toWeb(reader, { strategy: { highWaterMark: 1 } });
  }
  return new Response(body, { status: range ? 206 : 200, headers });
}

function registerStreamProtocol() {`);
  source = replace(source, '    if (entry.filePath) return diskMediaResponse(request,entry,session);',
    '    if (entry.filePath) return diskMediaResponse(request,entry,session);\n    if (entry.rangedMp4) return rangedPlaybackResponse(request, session, entry.rangedMp4);');
  source = replace(source,
    "            if (playInfo.format === 'hls') await prepareHlsEntry(playInfo,entry,controller.signal,received => progress(received,0));",
    `            if (!prefetch && !force && playInfo.source === 'app' && playInfo.contentKey && ['h264', 'hevc'].includes(playInfo.codec)) {
              try {
                const rangedMp4 = await openRangedMp4((start, end, signal) => readPlaybackRange(playInfo, start, end, signal),
                  playInfo.contentKey, { signal: controller.signal, maxBytes: ONLINE_MAX_BYTES,
                    openingSignal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) });
                return { ...entry, rangedMp4, size: rangedMp4.size };
              } catch (error) {
                controller.signal.throwIfAborted();
                if ([401, 403, 429].includes(error.mediaStatus)) throw error;
                // Unsupported or incomplete indexes use the established full-file decoder.
              }
            }
            if (playInfo.format === 'hls') await prepareHlsEntry(playInfo,entry,controller.signal,received => progress(received,0));`);
  return replace(source, '      cached, streaming: !!entry.playInfo, codec:',
    '      cached, streaming: !!(entry.playInfo || entry.rangedMp4), codec:');
}

function adaptReleasedCacheCleanup(source) {
  source = replace(source, "ipcMain.handle('cleanup-watched-episode', async (_event, seriesId, vidIndex) => {",
    'async function cleanupWatchedEpisode(seriesId, vidIndex, onlineOnly = false) {');
  const stats = '/** 各处磁盘占用统计（用于展示「可释放多少」） */';
  source = replace(source, `\n});\n\n${stats}`, `
}

ipcMain.handle('cleanup-watched-episode', (_event, seriesId, vidIndex) => cleanupWatchedEpisode(seriesId, vidIndex));

${stats}`);
  source = replace(source, "    const compatFiles = ['auto', '720p', '1080p'].map(quality => compatPathFor(sid, idx, quality));\n    if ([...onlineSessions.values()].some(session => matches(session.entry || session)) || compatFiles.some(file => compatPreparing.has(file))) {",
    `    const compatFiles = onlineOnly ? [] : ['auto', '720p', '1080p'].map(quality => compatPathFor(sid, idx, quality));
    if ([...onlineSessions.values()].some(matches)
      || [...onlineCache.values()].some(entry => matches(entry) && entry.disk?.readers > 0)
      || compatFiles.some(file => compatPreparing.has(file) || isFileInUse(file))) {`);
  source = replace(source, "ipcMain.handle('release-online-play', async (event, payload = {}) => {",
    `const releasedCacheCleanup = host.createOnlineCacheCleanup((seriesId, vidIndex) => cleanupWatchedEpisode(seriesId, vidIndex, true));
app.on('will-quit', () => releasedCacheCleanup.close());

ipcMain.handle('release-online-play', async (event, payload = {}) => {`);
  return replace(source, '    if ((payload.streamId && id === payload.streamId) || (payload.requestId && session.requestId === payload.requestId)) releaseOnlineSession(id);',
    `    if ((payload.streamId && id === payload.streamId) || (payload.requestId && session.requestId === payload.requestId)) {
      releaseOnlineSession(id);
      if (onlineCache.has(session.cacheKey) && getCurrentSettings().auto_delete_watched === true) {
        releasedCacheCleanup.queue(session.seriesId, session.vidIndex);
      }
    }`);
}

function disableStandaloneUpdates(source) {
  const start = '// ===== 应用内更新：固定官方源，下载和重启均由用户确认 =====';
  const end = '// ===== 应用信息 =====';
  const first = source.indexOf(start);
  const last = source.indexOf(end, first + start.length);
  if (first < 0 || last < 0) throw new Error('红果独立更新区段已变化');
  const section = source.slice(first, last);
  if (!section.includes("ipcMain.handle('open-app-update'")) throw new Error('红果独立更新接口已变化');
  source = replace(source, section, `ipcMain.handle('check-app-update', () => ({ enabled: false, release: null }));
ipcMain.handle('get-app-update-state', () => ({ supported: false, status: 'idle', version: null, percent: 0, error: '' }));
for (const channel of ['open-app-update', 'download-app-update', 'cancel-app-update', 'install-app-update']) {
  ipcMain.handle(channel, () => ({ success: false, error: '红果随 YYTV 更新' }));
}

`);
  source = replace(source, "const { availableRelease } = require('./src/native/app-update');\n", '');
  source = replace(source, 'let appUpdateInstaller = null;\nlet appUpdater = null;\nlet updateDownloadGeneration = 0;\nlet pendingUpdateOperations = 0;\n', '');
  source = replace(source, '    getInstaller: () => appUpdateInstaller,', '    getInstaller: () => null,');
  source = replace(source, '    onPendingChange: change => { pendingUpdateOperations += change; },', '    onPendingChange: () => {},');
  source = replace(source, 'session.defaultSession, appUpdater?.netSession, accountController', 'session.defaultSession, accountController');
  source = replace(source, '    app_updates_enabled: !IS_PREVIEW,', '    app_updates_enabled: false,');
  source = replace(source, ', ...saved };', ', ...saved, app_updates_enabled: false };');
  source = replace(source, ", 'app_updates_enabled', 'watch_updates_enabled'", ", 'watch_updates_enabled'");
  source = replace(source, '    const wasCheckingUpdates = current.app_updates_enabled !== false;\n', '');
  return replace(source, `    if (merged.app_updates_enabled === false) { updateDownloadGeneration++; appUpdateInstaller?.cancel(); }
    if (wasCheckingUpdates !== (merged.app_updates_enabled !== false)) {
      sendToRenderer('app-update-preference', merged.app_updates_enabled !== false);
    }
`, '');
}

function hideStandaloneUpdateControls(source) {
  const [notice] = matchRenderer(source,
    /![\w$]+&&!?\([\w$]+!=null&&[\w$]+\.preview\)&&[\w$]+\.jsx\(H0,\{\}\),/g);
  source = replace(source, notice, '');
  const [settings] = matchRenderer(source,
    /[\w$]+\?[\w$]+\.jsx\([\w$]+\.Fragment,\{children:[\w$]+\.jsxs\("div",\{className:"settings-group",children:\[[\s\S]{0,400}?"独立预览"[\s\S]{0,420}?"自动检测更新"[\s\S]{0,800}?"可重新打开已关闭的更新提醒、查看下载进度或安装已下载的新版。关闭检测后需重新开启并保存。"\)\}\)\]\}\)\}\),/g);
  return replace(source, settings, '');
}

function embed(source) {
  source = replace(source, '      resume: payload?.resume === true,\n    },\n  });',
    '      resume: payload?.resume === true,\n      episodeOnly: payload?.episodeOnly === true,\n      recommendation: payload?.recommendation === true,\n    },\n  });');
  source = replace(source, '  return navigateToPlayer({ seriesId, vidIndex, resume: payload?.resume === true });',
    '  return navigateToPlayer({ seriesId, vidIndex, resume: payload?.resume === true, episodeOnly: payload?.episodeOnly === true, recommendation: payload?.recommendation === true });');
  source = replace(source, '    cache_next_episode: true,', '    cache_next_episode: false,');
  source = replace(source, '    auto_delete_watched: false,', '    auto_delete_watched: true,');
  source = replace(source, "{ success: false, error: '该集仍在播放或准备，稍后再清理' }",
    "{ success: false, busy: true, error: '该集仍在播放或准备，稍后再清理' }");
  source = replace(source, "const { app, BrowserWindow,", "module.exports = function startHongguo(host) {\nconst console = host.console;\nconst { app, BrowserWindow,");
  source = replace(source, "} = require('electron');", '} = host.electron;');
  source = replace(source, "const { fetchDanmaku, setDeviceIdentityFile } = require('./src/native/danmaku');",
    "const { fetchDanmaku } = require('./src/native/danmaku');");
  source = replace(source, "    setDeviceIdentityFile(path.join(app.getPath('userData'), 'danmaku-client.json'));\n", '');
  source = replace(source, "ipcMain.handle('get-episode-danmaku', async (_event, options) => {",
    `ipcMain.handle('get-episode-danmaku', async (event, options) => {
  if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) return { success: false, error: 'Window unavailable' };`);
  source = source.replaceAll('process.env.VITE_DEV_SERVER_URL', 'undefined');
  source = replace(source, '  const merged = { ...getDefaultSettings(), ...saved };', `  const merged = { ...getDefaultSettings(), ...saved };
  merged.compat_mode = false;
  const root = typeof merged.root === 'string' ? merged.root.trim() : '';
  if (!root || path.resolve(root) === host.legacyDownloadRoot) merged.root = app.getPath('downloads');`);
  source = replace(source, "  mainWindow = process.platform === 'darwin' ? new BaseWindow(options) : new BrowserWindow(options);", '  mainWindow = host.createMainWindow(options);');
  source = replace(source, '    root.addChildView(view);', '    root.addChildView(view);\n    host.setView(mainWindow, view);');
  source = replace(source, "    page.loadFile(path.join(__dirname, 'dist-react', 'index.html'));",
    "    host.load(page, path.join(__dirname, 'dist-react', 'index.html'));");
  source = replace(source, "ipcMain.handle('save-playback-position', async (event, seriesId, vidIndex, currentTime, metadata) => {",
    "ipcMain.handle('save-playback-position', async (event, seriesId, vidIndex, currentTime, metadata, origin) => {");
  source = replace(source, '      map[sid] = watchHistory.recordPlayback(map[sid], series, Number(vidIndex), Number(currentTime), Date.now(), metadata);\n    });',
    `      map[sid] = watchHistory.recordPlayback(map[sid], series, Number(vidIndex), Number(currentTime), Date.now(), metadata);
    });
    accountController?.saveYYTVProgress(event.sender, series, Number(vidIndex), Number(currentTime), metadata, origin);`);
  source = replace(source,
    '    accountController?.saveYYTVProgress(event.sender, series, Number(vidIndex), Number(currentTime), metadata, origin);\n    return { success: true };',
    `    accountController?.saveYYTVProgress(event.sender, series, Number(vidIndex), Number(currentTime), metadata, origin);
    const episode = Number(vidIndex), position = Number(currentTime), duration = metadata?.duration;
    const nearEnd = metadata?.ended === true || (Number.isFinite(duration) && duration > 0 && position >= 0 && position >= duration - 45 && position <= duration);
    const playable = nearEnd ? (series.episodes || []).filter(row => !row.locked && Number.isSafeInteger(Number(row.vid_index))) : [];
    const atSeasonEnd = playable.some(row => Number(row.vid_index) === episode) &&
      !playable.some(row => Number(row.vid_index) > episode);
    if (position > 0 && episode === Number(series.total || series.episode_count || series.episodes?.length) &&
        series.episodes?.some(row => Number(row.vid_index) === episode && !row.locked) &&
        !series.episodes.some(row => Number(row.vid_index) > episode)) {
      host.followSerial(series, episode, host.didFinishEpisode(episode, position, metadata));
    }
    return { success: true, atSeasonEnd };`);
  source = replace(source, '  if (mergeTempCleanup) pending.push(mergeTempCleanup);',
    `  if (mergeTempCleanup) pending.push(mergeTempCleanup);
  const sync = accountController?.finishYYTVProgress();
  if (sync) pending.push(sync);`);
  source = replace(source, 'function sendToRenderer(channel, payload) {',
    `function sendToRenderer(channel, payload) {
  if (channel === 'account-updated' && typeof payload?.signedIn === 'boolean') {
    for (const [id, session] of onlineSessions) {
      if (session.accountAccess && !session.accountAccess.isCurrent()) releaseOnlineSession(id);
    }
    for (const key of onlineCache.keys()) if (key.includes(':account:')) deleteOnlineCacheEntry(key);
  }
  host.onEvent?.(channel, payload);`);
  source = replace(source, "ipcMain.handle('get-playback-position'", `ipcMain.handle('yytv-related-works', async (_event, seriesId) => {
  if (typeof seriesId !== 'string' || !/^[1-9]\\d{0,29}$/.test(seriesId)) throw new Error('红果剧集编号无效');
  const { signedMetadataRequest, requestJson } = require('./src/native/app-source');
  const signed = signedMetadataRequest('/reading/bookapi/plan/v:version/', {
    scene: '10', from: 'detail_page_more_related', book_id: seriesId, user_is_login: '0', device_level: '3', limit: '0', offset: '0',
  });
  return requestJson(signed.url, { method: 'GET', headers: signed.headers, preserveLargeIntegerFields: ['series_id', 'item_id'] },
    Date.now() + 6500, AbortSignal.timeout(6500));
});
ipcMain.handle('yytv-episode-completions', (_event, seriesId) => {
  const row = (store.getPlayback() || {})[String(seriesId)];
  return host.episodeCompletions(row);
});
ipcMain.handle('yytv-season-episodes', async (_event, seriesId) => {
  const data = await hongguo.fetchEpisodeList(seriesId);
  if (String(data?.series_id) !== seriesId) throw new Error('获取到的短剧季度不一致');
  return { episodes: data.episodes, completedEpisodes: host.episodeCompletions(store.getPlayback()[seriesId]) };
});
ipcMain.handle('yytv-series-completion', (_event, seriesId, watched) => {
  const series = seriesRegistry.find(item => String(item.series_id) === seriesId && !item.forgotten);
  if (watched === undefined) return host.seriesCompletion(series, store.getPlayback()[seriesId]);
  if (!series) throw new Error('请先加载短剧分集');
  return store.updatePlayback(map => {
    const next = host.setManualCompletion(series, map[seriesId], watched);
    if (next) map[seriesId] = next;
    else delete map[seriesId];
    const completion = host.seriesCompletion(series, next);
    if (watched && completion.markedWatched) host.followSerial(series, Math.max(...completion.episodes), true);
    return completion;
  });
});
ipcMain.handle('yytv-progress-index', () => host.progressIndex(seriesRegistry, store.getPlayback()));
ipcMain.handle('get-playback-position'`);
  source = replace(source, 'map[sid] = watchHistory.recordPlayback(map[sid], series, Number(vidIndex), Number(currentTime), Date.now(), metadata);',
    `const record = watchHistory.recordPlayback(map[sid], series, Number(vidIndex), Number(currentTime), Date.now(), metadata);
      if (host.didFinishEpisode(Number(vidIndex), Number(currentTime), metadata)) {
        // Keep automatic completions separate so undoing a manual mark preserves only real playthroughs.
        const automatic = host.episodeCompletions({ ...record, yytvManualCompletedEpisodes: undefined });
        record.yytvCompletedEpisodes = [...new Set([...automatic, Number(vidIndex)])];
      }
      map[sid] = record;`);
  source = replace(source, "ipcMain.handle('set-stealth-mode'", `ipcMain.handle('yytv-small-window-pin', (_event, pinned) => {
  if (typeof pinned !== 'boolean' || !stealth.enabled) return { success: false };
  stealth.setPinned(pinned);
  return { success: true };
});

ipcMain.handle('set-stealth-mode'`);
  source = replace(source, "ipcMain.handle('online-cache-status'", `ipcMain.handle('yytv-cache-access', (_event, clearOnline) => {
  const names = deletionTargets().map(({ series_id, series_title }) => [series_id, series_title]);
  return {
    online: host.manageOnlineCache(onlineCache, onlineSessions, deleteOnlineCacheEntry, clearOnline === true, new Map(names)),
    compatNames: names.map(([id, title]) => [compatSeriesStem(id), title]),
    compatBusy: !!(compatClearing || compatPreparing.size || castBusy || castFileRefs.size || localFileReaders.size),
  };
});

ipcMain.handle('online-cache-status'`);
  source = replace(source, "ipcMain.handle('get-settings'", `ipcMain.handle('yytv-playback-prefs', (_event, patch) => {
  const settings = getCurrentSettings();
  const prefs = {
    cache_next_episode: settings.cache_next_episode === true,
    auto_delete_watched: settings.auto_delete_watched === true,
    picture_in_picture_mode: settings.picture_in_picture_mode === 'native' ? 'native' : 'custom',
  };
  if (patch) {
    for (const key of ['cache_next_episode', 'auto_delete_watched']) {
      if (typeof patch[key] === 'boolean') prefs[key] = patch[key];
    }
    if (['native', 'custom'].includes(patch.picture_in_picture_mode)) prefs.picture_in_picture_mode = patch.picture_in_picture_mode;
    store.saveSettings({ ...settings, ...prefs });
  }
  return prefs;
});
ipcMain.handle('yytv-download-prefs', (_event, patch) => {
  const settings = getCurrentSettings();
  if (patch) {
    store.saveSettings({ ...settings, ...patch });
    invalidateSeriesProgress();
  }
  const current = patch ? getCurrentSettings() : settings;
  return { root: current.root, nameFormat: current.name_format };
});
ipcMain.handle('get-settings'`);
  source = replace(source, "ipcMain.handle('download-single-episode'", `ipcMain.handle('yytv-download-episodes', async (_event, seriesId, indices) => {
  const entry = seriesRegistry.find(row => String(row.series_id) === seriesId);
  if (!entry) throw new Error('未找到短剧分集');
  const selected = indices && new Set(indices);
  const episodes = entry.episodes.filter(ep => !ep.locked && (!selected || selected.has(Number(ep.vid_index))));
  if (selected && episodes.length !== selected.size) throw new Error('部分所选分集已不可下载');
  return enqueueEpisodes({ seriesId, seriesTitle: entry.series_title, episodes, cover: entry.cover });
});
ipcMain.handle('download-single-episode'`);
  source = adaptReleasedCacheCleanup(adaptCachedPlayback(adaptAccountPlayback(source)));
  source = adaptRangedPlayback(source);
  source = adaptCorePlayback(source);
  source = adaptPlaybackPriority(source);
  source = adaptPlaybackMedia(source);
  source = replace(source, "if (hasSingleInstanceLock) app.whenReady().then(async () => {", 'const startup = app.whenReady().then(async () => {');
  source = replace(source, "  } catch (_) {\n    console.error(`[Startup] ${startupStage}失败`);", "  } catch (error) {\n    throw new Error(`红果启动失败（${startupStage}）：${error.message}`, { cause: error });\n  }\n});\n/*");
  source = replace(source, "app.on('window-all-closed',", "*/\napp.on('window-all-closed',");
  source = replace(source, "    process.resourcesPath ? path.join(process.resourcesPath, 'bin', executable) : null,", "    path.join(host.resources, 'bin', executable),");
  source = disableStandaloneUpdates(source);
  return source + '\nreturn startup;\n};\n';
}

// Electron reads files inside ASAR through its built-in filesystem support.
async function copyRuntime(source, destination) {
  await fs.mkdir(destination, { recursive: true });
  for (const entry of await fs.readdir(source, { withFileTypes: true })) {
    const input = path.join(source, entry.name);
    const output = path.join(destination, entry.name);
    if (entry.isDirectory()) await copyRuntime(input, output);
    else if (entry.isFile()) await fs.writeFile(output, await fs.readFile(input));
    else throw new Error('红果运行包含有不支持的文件');
  }
}

async function pruneEmbeddedRuntime(runtime, pkg) {
  // YYTV handles updates, and the renderer bundles Anime4K. Keep the Anime4K MIT license.
  delete pkg.dependencies['electron-updater'];
  delete pkg.dependencies['anime4k-webgpu'];
  await fs.writeFile(path.join(runtime, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');

  // Review this list against the pinned upstream package when updating the adapter.
  const updaterPackages = [
    'electron-updater', 'argparse', 'builder-util-runtime', 'fs-extra', 'graceful-fs',
    'js-yaml', 'jsonfile', 'lazy-val', 'lodash.escaperegexp', 'lodash.isequal',
    'sax', 'semver', 'tiny-typed-emitter', 'universalify',
  ];
  const nodeModules = path.join(runtime, 'node_modules');
  for (const name of updaterPackages) {
    await fs.rm(path.join(nodeModules, name), { recursive: true, force: true });
  }
  for (const name of ['app-update.js', 'app-update-installer.js', 'hongguo-cancellation-fixture.cjs']) {
    await fs.rm(path.join(runtime, 'src/native', name), { force: true });
  }
  await fs.rm(path.join(nodeModules, 'anime4k-webgpu/lib/index.js'), { force: true });
  // The embedded main process loads Axios's Node build.
  const axiosDist = path.join(nodeModules, 'axios/dist');
  for (const entry of await fs.readdir(axiosDist)) {
    if (entry !== 'node') await fs.rm(path.join(axiosDist, entry), { recursive: true, force: true });
  }
  for (const entry of await fs.readdir(runtime, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    const relative = path.relative(runtime, file);
    const nativeTest = relative.startsWith('src/native' + path.sep) && /\.test\.[cm]?js$/.test(entry.name);
    const dependencyMetadata = relative.startsWith('node_modules' + path.sep)
      && (/^(?:\.nycrc|\.eslintrc(?:\.js)?|tsconfig\.json)$|\.d\.[cm]?ts$/.test(entry.name)
        || relative.split(path.sep).includes('.github'));
    if (nativeTest || dependencyMetadata || /\.[cm]?js\.map$/.test(entry.name)) await fs.unlink(file);
  }
}

async function requireArm64(app) {
  const { stdout } = await run('/usr/bin/plutil', ['-extract', 'CFBundleExecutable', 'raw', '-o', '-', path.join(app, 'Contents/Info.plist')]);
  const executable = stdout.trim();
  if (!executable || executable === '.' || executable === '..' || path.basename(executable) !== executable) throw new Error('红果主程序名称无效');
  const file = await fs.open(path.join(app, 'Contents/MacOS', executable));
  try {
    const header = Buffer.alloc(8);
    const { bytesRead } = await file.read(header);
    if (bytesRead !== 8 || header.readUInt32LE(0) !== 0xfeedfacf || header.readUInt32LE(4) !== 0x0100000c) {
      throw new Error('红果更新包不是 arm64');
    }
  } finally {
    await file.close();
  }
}

async function adaptOfficialZip(zip, output, source, { extractRuntime = copyRuntime, signal } = {}) {
  await inspectZip(zip, APP, { appleMetadata: true });
  signal?.throwIfAborted();
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-hongguo-official-'));
  try {
    await run('/usr/bin/ditto', ['-x', '-k', zip, work], { signal });
    const app = path.join(work, APP);
    try {
      await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R=' + SIGNER, app], { signal });
    } catch (error) {
      signal?.throwIfAborted();
      throw new Error('红果官方应用签名无法验证', { cause: error });
    }
    await requireArm64(app);
    const resources = path.join(app, 'Contents/Resources');
    const runtime = path.join(output, 'runtime');
    await extractRuntime(path.join(resources, 'app.asar'), runtime);
    const pkg = JSON.parse(await fs.readFile(path.join(runtime, 'package.json'), 'utf8'));
    if (pkg.version !== source.version || pkg.license !== 'GPL-3.0') throw new Error('红果模块版本或许可无效');
    const main = path.join(runtime, 'main.js');
    let embedded;
    try {
      embedded = embed(await fs.readFile(main, 'utf8'));
      new Script(embedded, { filename: main });
      const catalog = path.join(runtime, 'src/native/catalog.js');
      const catalogSource = adaptPublicCatalog(await fs.readFile(catalog, 'utf8'));
      new Script(catalogSource, { filename: catalog });
      await fs.writeFile(catalog, catalogSource);
      const editRuntime = async (name, edit) => {
        const file = path.join(runtime, 'src/native', name);
        const source = edit(await fs.readFile(file, 'utf8'));
        new Script(source, { filename: file });
        await fs.writeFile(file, source);
      };
      const rendererRoot = path.join(runtime, 'dist-react');
      const rendererHtml = await fs.readFile(path.join(rendererRoot, 'index.html'), 'utf8');
      const [, renderer] = matchRenderer(rendererHtml, /<script\b[^>]*\btype="module"[^>]*\bsrc="\.\/(assets\/index-[\w-]+\.js)"/g);
      const rendererPath = path.join(rendererRoot, renderer);
      const playerRenderer = adaptPlayerRenderer(hideStandaloneUpdateControls(await fs.readFile(rendererPath, 'utf8')))
        .replaceAll('本集评论（备用）', '本集评论弹幕')
        .replaceAll('Episode comments (fallback)', 'Episode comments overlay')
        .replaceAll('开启后展示本集公开评论', '开启后展示本集评论');
      // The asset is an ES module. Its normal renderer load validates module syntax.
      await fs.writeFile(rendererPath, playerRenderer);
      await editRuntime('playback-device.js', adaptPlaybackDeviceRegistration);
      await editRuntime('playback-v5.js', adaptPlaybackV5Signer);
      await editRuntime('playback-v5.test.cjs', adaptPlaybackV5Tests);
      await editRuntime('hongguo.js', value => adaptEpisodeDirectory(adaptPlaybackRouting(value)));
      await editRuntime('hongguo-cancellation.test.cjs', adaptPlaybackRoutingTests);
      await editRuntime('github-127-diagnostics.test.cjs', value => replace(value,
        " + '\\nfetchPlayUrlFromWeb = async () => null;'", ''));
      await editRuntime('app-source.js', value => {
        value = adaptAccountPlaybackRequests(adaptAccountRequests(
          adaptPlaybackDeviceActivation(adaptEpisodeDirectoryRequest(adaptPlaybackV5Requests(adaptPlaybackVersion(value))))));
        value = replaceSection(value, 'function playbackRequest(', 'function playbackV5Headers(');
        value = replaceSection(value, 'const activatedPlaybackDevices = ', 'module.exports = { fetchAppPlayUrl,');
        value = replace(value, 'module.exports = { fetchAppPlayUrl,', 'module.exports = {');
        return value.replace(/^const (VIDEO_API|VIDEO_TAB_API|PLAYER_API) = .*;\n/gm, '');
      });
      await editRuntime('account-session.js', value => {
        value = adaptAccountService(replace(value,
        "preserveLargeIntegerFields: ['vid', 'video_id', 'item_id']",
        "preserveLargeIntegerFields: ['vid', 'video_id', 'item_id', 'series_id', 'book_id']"));
        value = replaceSection(value, '    async getYYTVPlaybackAccess() {', '    async readYYTVLibrary(');
        return replace(value, 'const { fetchAppPlayUrl, signedAccountRequest, requestJson }',
          'const { signedAccountRequest, requestJson }');
      });
      await editRuntime('account-controller.js', value => {
        value = replace(value, '  function getService() {', `  function getService() {
    const core = require('./yytv-session.cjs').coreAccount;
    if (core) { service = core; return core; }`);
        value = replace(value, '  async function clearCookies() {', `  async function clearCookies() {
    if (require('./yytv-session.cjs').coreAccount) return;`);
        value = replace(value, "  ipcMain.handle('open-account-web-login', async () => {", `  ipcMain.handle('open-account-web-login', async () => {
    if (require('./yytv-session.cjs').coreAccount) return { success: false, error: '请通过红果 App 扫码登录' };`);
        value = replace(value, "    await clearCookies();\n    return result;\n  });\n  ipcMain.handle('logout-account'",
          "    if (!result.ignored) await clearCookies();\n    return result;\n  });\n  ipcMain.handle('logout-account'");
        value = replace(value,
          "          clearCookies().catch(error => console.warn('[Account] 清除登录 Cookie 失败:', error.message));\n          send('account-updated', { signedIn: false });",
          "          cookieCleanup = clearCookies().catch(error => console.warn('[Account] 清除登录 Cookie 失败:', safeMessage(error)));\n          send('account-updated', { signedIn: false, sessionExpired: true });");
        value = replace(value, '    takeResumePosition,',
          `    takeResumePosition,
    saveYYTVProgress: (...args) => service?.saveYYTVProgress(...args),
    finishYYTVProgress: () => service?.finishYYTVProgress(),`);
        value = replace(value, "      let row = current.row(sid);\n      if (!row) {\n        const refreshed = await current.refreshHistory();\n        if (!refreshed.success) return refreshed;\n        row = current.row(sid);\n      }",
          `      const history = await current.history({ refresh: !current.row(sid) });
      if (!history.success) return history;
      const row = current.row(sid);`);
        value = replace(value, '      resumePositions.set(sid, {',
          `      const accountId = history.account?.id;
      if (!current.isYYTVAccount(accountId)) throw new Error('红果账号已变化');
      resumePositions.set(sid, {
        accountId,`);
        value = replace(value, '    return position || null;',
          '    return position && service?.isYYTVAccount(position.accountId) ? position : null;');
        return replace(value, "  ipcMain.handle('get-account-history'",
          "  ipcMain.handle('yytv-account-library-read', async (_event, kind, accountId) => action(current => current.readYYTVLibrary(kind, accountId)));\n"
          + "  ipcMain.handle('yytv-account-library-write', async (_event, ...args) => action(current => current.writeYYTVLibrary(...args)));\n"
          + "  ipcMain.handle('get-account-history'");
      });
      await editRuntime('public-details.js', value => replace(value,
        '    ...publicMetadata(data.seriesDetail),',
        `    ...publicMetadata(data.seriesDetail),
    ...(vid ? {} : require('./yytv-public-recommendations.cjs').publicRecommendations(html, data)),
    series_title: data.seriesDetail.series_name,
    series_group_id: data.seriesDetail.season_info?.series_group_id ?? null,
    series_status: data.seriesDetail.series_episode_info?.series_status,
    aired_episode_count: data.seriesDetail.series_episode_info?.episode_cnt ?? data.seriesDetail.episode_cnt,
    tags: data.seriesDetail.tags,
    cast: Array.isArray(data.seriesDetail.celebrities) ? data.seriesDetail.celebrities.map(person => person?.nickname) : [],`));
      await editRuntime('episode-comments.js', () =>
        "exports.fetchEpisodeComments = options => require('./yytv-session.cjs').episodeComments(options);\n");
      await editRuntime('danmaku.js', () =>
        "exports.fetchDanmaku = options => require('./yytv-session.cjs').episodeDanmaku(options);\n");
      await fs.rm(path.join(runtime, 'src/native/danmaku-sign.js'), { force: true });
      await editRuntime('floating-player-window.js', adaptFloatingPlayerWindow);
      await editRuntime('stealth-window.js', value => {
        value = replace(value, '  let closingPanel = false;', '  let closingPanel = false;\n  let pinned = true;\n  let target = null;');
        value = replace(value, '{ enabled: !!previous, concealed }', '{ enabled: !!previous, concealed, pinned }');
        value = replace(value, '      previous = null;\n      concealed = false;', '      previous = null;\n      target = null;\n      concealed = false;');
        value = replace(value, '    win.setAlwaysOnTop(true);', '    target = win;\n    pinned = true;\n    win.setAlwaysOnTop(true);');
        value = replace(value, '      const p = screen.getCursorScreenPoint(), b = win.getBounds();',
          '      if (pinned) return;\n      const p = screen.getCursorScreenPoint(), b = win.getBounds();');
        return replace(value, '  return { setEnabled, get enabled()', `  function setPinned(value) {
    if (!target || target.isDestroyed()) return;
    pinned = value;
    target.setAlwaysOnTop(value);
    if (value) reveal(target);
    send();
  }
  return { setEnabled, setPinned, get enabled()`);
      });
      const preload = path.join(runtime, 'preload.js');
      await fs.appendFile(preload, `\ncontextBridge.exposeInMainWorld('yytvPlayer', {
  command: (name, value) => ipcRenderer.invoke('yytv:player', name, value),
  onTarget: callback => { ipcRenderer.on('yytv:player-target', (_event, state) => callback(state)); },
});\n`);
    } catch (error) {
      throw new Error('此红果版本需要新版 YYTV 适配，已保留当前模块', { cause: error });
    }
    await fs.writeFile(main, embedded);
    await fs.copyFile(path.join(__dirname, 'account-progress.cjs'), path.join(runtime, 'src/native/yytv-account-progress.cjs'));
    await fs.copyFile(path.join(__dirname, 'episode-directory.cjs'), path.join(runtime, 'src/native/yytv-episode-directory.cjs'));
    await fs.copyFile(path.join(__dirname, 'play-model.cjs'), path.join(runtime, 'src/native/yytv-play-model.cjs'));
    await fs.copyFile(path.join(__dirname, 'playback-queue.cjs'), path.join(runtime, 'src/native/yytv-playback-queue.cjs'));
    await fs.copyFile(path.join(__dirname, 'ranged-mp4.cjs'), path.join(runtime, 'src/native/yytv-ranged-mp4.cjs'));
    await fs.writeFile(path.join(runtime, 'src/native/yytv-public-recommendations.cjs'),
      await fs.readFile(path.join(__dirname, 'public-recommendations.cjs')));
    await fs.writeFile(path.join(runtime, 'src/native/yytv-session.cjs'), 'module.exports = {};\n');
    await pruneEmbeddedRuntime(runtime, pkg);
    await fs.cp(path.join(resources, 'bin'), path.join(output, 'bin'), { recursive: true });
    for (const name of ['LICENSE.txt', 'NOTICE.txt', 'THIRD-PARTY-NOTICES.md']) {
      const candidates = [path.join(resources, name), path.join(app, 'Contents', name), path.join(app, name)];
      const original = candidates.find(file => require('node:fs').existsSync(file));
      if (!original) throw new Error('红果官方包缺少 ' + name);
      await fs.copyFile(original, path.join(output, name));
    }
    await fs.writeFile(path.join(output, 'module.json'), JSON.stringify({ ...source, protocol: PROTOCOL, adapterRevision: ADAPTER_REVISION, arch: 'arm64' }) + '\n');
    signal?.throwIfAborted();
  } finally {
    // Remove the ASAR as a file on disk instead of treating it as a virtual directory.
    await diskFs.rm(work, { recursive: true, force: true });
  }
}

module.exports = { adaptOfficialZip, isReservationSessionExpired, PROTOCOL, ADAPTER_REVISION };
