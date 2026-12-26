const { ShortPublic } = require('./short-public.cjs');
const { LvguoAccount } = require('./lvguo-account.cjs');
const { AccountProgress } = require('./hongguo/account-progress.cjs');
const { join } = require('node:path');

function seasonTitle(title) {
  const text = String(title || '').normalize('NFKC').trim();
  const parts = /^(.+?)[\s:：·-]*(?:第\s*([一二三四五六七八九十百零两\d]+)\s*[季部]|S(\d+))$/i.exec(text);
  if (!parts) return { base: text, season: 1, explicit: false };
  const word = (parts[2] || parts[3]).replace(/两/g, '二');
  let season = Number(word);
  if (!Number.isInteger(season)) {
    let digit = 0;
    season = 0;
    for (const c of word) {
      if (c === '十' || c === '百') {
        season += (digit || 1) * (c === '十' ? 10 : 100);
        digit = 0;
      } else digit = '零一二三四五六七八九'.indexOf(c);
    }
    season += digit;
  }
  return { base: parts[1].trim(), season, explicit: true, invalid: !(season >= 1 && season <= 999) };
}

function installServices(host, request) {
  host.seasonTitle = seasonTitle;
  host.public = new ShortPublic(request);
  const account = host.coreAccount = new LvguoAccount(host.lvguo, {
    AccountProgress, directory: join(host.data, 'AccountProgress'),
    // A missing or unreadable local catalog must not prevent cloud history from loading.
    getCatalog: () => host.store.ready().catch(() => null),
    onExpired: () => host.accountUpdated({ signedIn: false, sessionExpired: true }),
  });
  return new Map(Object.entries({
    'yytv-related-works': key => host.relatedFromCore(key),
    'get-public-details': id => host.public.detail(id),
    'get-account-status': () => account.status(),
    'start-account-login': () => account.startLogin(),
    'poll-account-login': async token => {
      const result = await account.pollLogin(token);
      if (result.status === 'signed-in') host.accountUpdated({ signedIn: true });
      return result;
    },
    'cancel-account-login': id => account.cancelLogin(id),
    'logout-account': async () => {
      const result = await account.logout();
      host.accountUpdated({ signedIn: false });
      return result;
    },
    'get-account-history': options => account.history(options),
    'yytv-account-library-read': (...args) => account.readYYTVLibrary(...args),
    'yytv-account-library-write': (...args) => account.writeYYTVLibrary(...args),
  }));
}
module.exports = { installServices, seasonTitle };
