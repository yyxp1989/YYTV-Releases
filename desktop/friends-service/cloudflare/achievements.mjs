import { bad, denied, flag, id, missing, ok } from './db.mjs';
import catalog from '../../../src/lib/achievement-catalog.json';
import friendsSql from '../src/achievement-friends.sql';
import recommendationsSql from '../src/achievement-recommendations.sql';
import sharedSql from '../src/achievement-shared.sql';

const badges = new Set(catalog.map(row => row.id));
async function friendAwards(db, me, peer, limit) {
  return (await db.all(friendsSql, me, peer, limit)).map(row => ({ accountId:row.account, id:row.badge, at:row.at }));
}

export async function achievement(db, me, action, input) {
  if (action === 'achievement-state') {
    const [awards, visibility, friends] = await Promise.all([
      db.all('SELECT badge AS id,at FROM achievement_awards WHERE account=? ORDER BY at DESC,badge', me),
      db.first('SELECT visible,featured FROM achievement_visibility WHERE account=?', me),
      friendAwards(db, me, null, 48),
    ]);
    return { awards, visible:visibility?.visible !== 0, featured:visibility?.featured ? JSON.parse(visibility.featured) : null, friends };
  }
  if (action === 'achievement-profile') {
    const other = id(input.friendId);
    const awards = await friendAwards(db, me, other, badges.size);
    if (!awards.length) return { awards };
    const settings = await db.first('SELECT featured FROM achievement_visibility WHERE account=?', other);
    if (!settings?.featured) return { awards:awards.slice(0,3) };
    const order = JSON.parse(settings.featured);
    return { awards:order.flatMap(key => awards.filter(row => row.id === key)) };
  }
  if (action === 'achievement-evidence') {
    const [rows, { shared }] = await Promise.all([db.all(recommendationsSql, me), db.first(sharedSql, me)]);
    return { recommended:rows.map(row => JSON.parse(row.media)), shared:Boolean(shared) };
  }
  if (action === 'achievement-update') {
    if (id(input.accountId) !== me) denied();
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
        if (!Array.isArray(featured) || featured.length > 3 || new Set(featured).size !== featured.length ||
          featured.some(badge => !badges.has(badge))) bad('最多展示三枚不同徽章');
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
