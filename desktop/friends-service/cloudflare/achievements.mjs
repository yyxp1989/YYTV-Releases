import { bad, denied, flag, id, missing, ok } from './db.mjs';
import catalog from '../../../src/lib/achievement-catalog.json';
import profileSql from '../src/achievement-profile.sql';
import finishedSql from '../src/achievement-finished.sql';
import friendsSql from '../src/achievement-friends.sql';
import recommendationsSql from '../src/achievement-recommendations.sql';
import sharedSql from '../src/achievement-shared.sql';

const badges = new Set(catalog.map(row => row.id));
const profileBadgeLimit = 8;
const sharedBadge = 'shared-finish';
async function sharedAccounts(db, accounts) {
  if (!accounts.length) return new Set();
  return new Set((await db.all(sharedSql, JSON.stringify(accounts))).map(row => row.account));
}

async function friendAwards(db, me, peer, limit) {
  const awards = await db.all(friendsSql, me, peer, limit);
  const shared = await sharedAccounts(db, awards.filter(row => row.badge === sharedBadge).map(row => row.account));
  return awards.map(row => ({
    accountId:row.account, id:row.badge, at:row.at, verified:row.badge === sharedBadge && shared.has(row.account),
  }));
}

export async function achievement(db, me, action, input) {
  if (action === 'achievement-state') {
    const [awards, visibility, friends, totals] = await Promise.all([
      db.all('SELECT badge AS id,at FROM achievement_awards WHERE account=? ORDER BY at DESC,badge', me),
      db.first('SELECT visible,featured FROM achievement_visibility WHERE account=?', me),
      friendAwards(db, me, null, 48),
      db.first('SELECT finished FROM achievement_totals WHERE account=?', me),
    ]);
    return { awards, visible:visibility?.visible !== 0, featured:visibility?.featured ? JSON.parse(visibility.featured) : null,
      friends, finishedCount:totals?.finished ?? null, badgeIds:[...badges] };
  }
  if (action === 'achievement-profile') {
    const other = id(input.friendId);
    const profile = await db.first(profileSql, me, other);
    if (!profile) return { awards:[] };
    const awards = await friendAwards(db, me, other, badges.size);
    const totals = { finishedCount:profile.finished, achievementCount:profile.earned };
    if (profile.following === 1 && input.all === true) return { awards, ...totals };
    const featured = profile.featured
      ? JSON.parse(profile.featured).flatMap(key => awards.filter(row => row.id === key)) : awards;
    return { awards:featured.slice(0, profileBadgeLimit), ...totals };
  }
  if (action === 'achievement-evidence') {
    const [rows, shared] = await Promise.all([db.all(recommendationsSql, me), sharedAccounts(db, [me])]);
    return { recommended:rows.map(row => JSON.parse(row.media)), shared:shared.has(me) };
  }
  if (action === 'achievement-update') {
    if (id(input.accountId) !== me) denied();
    if (Object.hasOwn(input, 'finishedCount')) {
      const count = input.finishedCount;
      if (!Number.isInteger(count) || count < 0 || count > 1_000_000) bad('看完部数无效');
      db.run(finishedSql, me, count);
    }
    if (Object.hasOwn(input, 'ids')) {
      if (!Array.isArray(input.ids) || input.ids.length > badges.size || input.ids.some(value => !badges.has(value))) bad('徽章编号无效');
      const at = Date.now();
      for (const badge of new Set(input.ids)) db.run('INSERT OR IGNORE INTO achievement_awards VALUES(?,?,?)', me, badge, at);
    }
    if (Object.hasOwn(input, 'visible')) db.run(
      'INSERT INTO achievement_visibility(account,visible) VALUES(?,?) ON CONFLICT(account) DO UPDATE SET visible=excluded.visible', me, Number(flag(input.visible)));
    if (Object.hasOwn(input, 'featured')) {
      const featured = input.featured;
      if (featured !== null) {
        if (!Array.isArray(featured) || featured.length > profileBadgeLimit) bad(`最多展示 ${profileBadgeLimit} 枚徽章`);
        if (new Set(featured).size !== featured.length || featured.some(badge => !badges.has(badge))) bad('请选择已获得的不同徽章');
        const owned = new Set((await db.all('SELECT badge FROM achievement_awards WHERE account=?', me)).map(row => row.badge));
        if (featured.some(badge => !owned.has(badge))) bad('请选择已获得的不同徽章');
      }
      db.run('INSERT INTO achievement_visibility(account,visible,featured) VALUES(?,1,?) ON CONFLICT(account) DO UPDATE SET featured=excluded.featured',
        me, featured === null ? null : JSON.stringify(featured));
    }
    return ok();
  }
  missing();
}
