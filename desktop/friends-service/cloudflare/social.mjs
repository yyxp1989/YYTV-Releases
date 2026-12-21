import { DAY, bad, denied, digest, email, fail, flag, id, label, missing, ok, person, publicId,
  random, selectPerson, text } from './db.mjs';
import { thumbnail } from './auth.mjs';

export const offerActive = `o.expires>?2 AND EXISTS(SELECT 1 FROM friendships f
  WHERE (f.lo=o.sender AND f.hi=o.recipient) OR (f.hi=o.sender AND f.lo=o.recipient))
  AND EXISTS(SELECT 1 FROM members mi JOIN circles ci ON ci.scope=mi.scope
    WHERE mi.scope=o.scope AND mi.account=o.sender AND (mi.role<>'member' OR ci.member_invite=1))`;
const friendshipArgs = (a, b) => a < b ? [a,b] : [b,a];
export async function friendship(db, a, b) {
  return (await db.first('SELECT scope FROM friendships WHERE lo=? AND hi=?', ...friendshipArgs(a,b)))?.scope;
}
async function prohibited(db, a, b) {
  return Boolean(await db.first('SELECT 1 FROM blocks WHERE (owner=?1 AND blocked=?2) OR (owner=?2 AND blocked=?1)', a,b));
}
async function findPerson(db, target, byEmail) {
  if (byEmail) return db.first('SELECT id,public_id,name,avatar FROM accounts WHERE email=? AND password IS NOT NULL', email(target));
  if (!/^[2-9A-HJ-NP-Z]{8}$/i.test(target)) bad('请输入 8 位好友 ID 或完整邮箱');
  return db.first('SELECT id,public_id,name,avatar FROM accounts WHERE public_id=? AND password IS NOT NULL', target.toUpperCase());
}
export async function friend(db, me, action, input) {
  if (action === 'friend-square') {
    const people = await db.all(`SELECT p.id,p.public_id,p.name,p.avatar,p.bio FROM social_people p JOIN accounts a ON a.id=p.id
      WHERE p.id>?1 AND p.id<>?2 AND p.discover=1 AND a.password IS NOT NULL
      AND EXISTS(SELECT 1 FROM sessions WHERE account=p.id AND expires>?3)
      AND NOT EXISTS(SELECT 1 FROM blocks WHERE (owner=?2 AND blocked=p.id) OR (owner=p.id AND blocked=?2))
      ORDER BY p.id LIMIT 25`,(input.after == null ? '' : id(input.after)),me,Date.now());
    return { items:people.slice(0,24).map(row=>({person:person(row),bio:row.bio,watching:row.watching_title})),
      next: people.length > 24 ? people[23].id : null };
  }
  if (action === 'friend-lookup' || action === 'friend-request') {
    const target = text(input.target,254);
    const byEmail = action==='friend-request' && target.includes('@');
    const row = await findPerson(db,target,byEmail);
    if (!row || await prohibited(db,me,row.id)) { if (byEmail) return ok(); missing(); }
    if (row.id===me) { if (byEmail) return ok(); bad('不能关注自己'); }
    const edge = await db.first(`SELECT EXISTS(SELECT 1 FROM members WHERE account=?1 AND scope=?2) AS outgoing,
      EXISTS(SELECT 1 FROM members WHERE account=?2 AND scope=?1) AS incoming`,me,row.id);
    if (action==='friend-lookup') return { person:person(row),alreadyFriends:Boolean(edge.outgoing) };
    if (!edge.outgoing) {
      db.run(`INSERT INTO members(scope,account,follow_back,joined_seq,joined_finished)
        VALUES(?,?,?,(SELECT coalesce(max(seq),0) FROM notes),(SELECT coalesce(max(id),0) FROM finished))`,row.id,me,edge.incoming);
      if (edge.incoming) {
        const scope = random();
        db.run("INSERT INTO scopes VALUES(?,'direct')",scope);
        db.run('INSERT INTO friendships VALUES(?,?,?)',scope,...friendshipArgs(me,row.id));
        db.run('INSERT INTO members(scope,account) VALUES(?1,?2),(?1,?3)',scope,me,row.id);
      }
    }
    return byEmail ? ok() : { ...ok(),state:edge.incoming?'mutual':'following' };
  }
  const other = id(input.friendId);
  const scope = await friendship(db,me,other);
  switch (action) {
    case 'friend-remove':
      if (!await db.first('SELECT 1 FROM members WHERE account=? AND scope=? AND follow_back IS NOT NULL',me,other)) missing();
      db.run('DELETE FROM members WHERE account=? AND scope=?',me,other);
      db.run('UPDATE members SET follow_back=0 WHERE account=? AND scope=?',other,me);
      if (scope) db.run('DELETE FROM scopes WHERE id=?',scope);
      break;
    case 'friend-block':
      if (me === other) bad('不能屏蔽自己');
      if (!await db.first('SELECT 1 FROM accounts WHERE id=?',other)) missing();
      if (scope) db.run('DELETE FROM scopes WHERE id=?',scope);
      db.run('DELETE FROM members WHERE follow_back IS NOT NULL AND ((account=?1 AND scope=?2) OR (account=?2 AND scope=?1))',me,other);
      db.run('INSERT OR IGNORE INTO blocks VALUES(?,?)',me,other);
      break;
    case 'friend-unblock':
      db.run('DELETE FROM blocks WHERE owner=? AND blocked=?',me,other);
      break;
    case 'friend-auto':
    case 'friend-alias':
      if (!scope) missing();
      if (action === 'friend-auto') setFinished(db,scope,me,flag(input.enabled));
      if (action === 'friend-alias') db.run("UPDATE members SET alias=nullif(?,'') WHERE scope=? AND account=?",text(input.alias,32),scope,me);
      break;
    default: missing();
  }
  return ok();
}
function setFinished(db, scope, me, enabled) {
  db.run(`UPDATE members SET finished_since=CASE WHEN ?3 IS NULL THEN NULL ELSE coalesce(finished_since,?3) END
    WHERE scope=?1 AND account=?2`,scope,me,enabled ? Date.now() : null);
}

export async function home(db, me) {
  const [friends, blocks, circles, invitations] = await Promise.all([
    db.all(`SELECT a.id,a.public_id,a.name,a.avatar,a.bio,CASE WHEN e.following THEN a.watching_title END AS watching_title,m.alias,m.finished_since,f.scope,e.following,e.fan,f.scope IS NOT NULL AS mutual
      FROM social_edges e JOIN social_people a ON a.id=e.peer
      LEFT JOIN friendships f ON f.lo=min(e.viewer,e.peer) AND f.hi=max(e.viewer,e.peer)
      LEFT JOIN members m ON m.scope=f.scope AND m.account=e.viewer WHERE e.viewer=?1
      ORDER BY coalesce(m.alias,a.name),a.id`,me),
    db.all(`SELECT ${selectPerson} FROM blocks b JOIN accounts a ON a.id=b.blocked WHERE b.owner=? ORDER BY a.name`,me),
    db.all(`SELECT c.*, m.role,(SELECT count(*) FROM members WHERE scope=c.scope) AS count,
      CASE WHEN m.role<>'member' THEN (SELECT count(*) FROM circle_requests WHERE scope=c.scope) ELSE 0 END AS pending
      FROM members m JOIN circles c ON c.scope=m.scope WHERE m.account=? ORDER BY c.name,c.scope`,me),
    db.all(`SELECT c.scope AS id,c.public_id,c.name,c.avatar,a.name AS inviter,o.expires
      FROM circle_offers o JOIN circles c ON c.scope=o.scope JOIN accounts a ON a.id=o.sender
      WHERE o.recipient=?1 AND ${offerActive} ORDER BY o.expires DESC LIMIT 50`,me,Date.now()),
  ]);
  return {
    friends: friends.map(row=>({ person:person(row), directScope:row.scope, following:Boolean(row.following),fan:Boolean(row.fan),mutual:Boolean(row.mutual),bio:row.bio,watching:row.watching_title,alias:row.alias, auto:row.finished_since !== null })),
    requests: [], blocks:blocks.map(person),
    circles:circles.map(row=>({
      ...person({ ...row,id:row.scope }), about:row.about, approval:Boolean(row.approval), memberInvite:Boolean(row.member_invite),
      role:row.role, count:row.count, pending:row.pending,
    })),
    circleInvitations:invitations.map(row=>({ ...person(row), inviter:row.inviter, expires:row.expires })),
  };
}

async function membership(db, circleId, account) {
  return db.first('SELECT c.*,m.role FROM circles c JOIN members m ON m.scope=c.scope WHERE c.scope=? AND m.account=?',circleId,account);
}
async function join(db, circleId, account, approved = false) {
  if (await membership(db,circleId,account)) return { id:circleId, state:'joined' };
  const row = await db.first('SELECT approval,(SELECT count(*) FROM members WHERE scope=c.scope) AS count FROM circles c WHERE scope=?',circleId);
  if (!row) missing();
  if (row.count >= 50) fail(409,'这个圈子已满员');
  if (row.approval && !approved) {
    db.run('INSERT OR IGNORE INTO circle_requests VALUES(?,?,?)',circleId,account,Date.now());
    return { id:circleId,state:'pending' };
  }
  db.run(`INSERT INTO members(scope,account,joined_seq,joined_finished) VALUES(?1,?2,
    (SELECT coalesce(max(n.seq),0) FROM notes n JOIN threads t ON t.id=n.thread WHERE t.scope=?1),
    (SELECT coalesce(max(f.id),0) FROM finished f JOIN threads t ON t.id=f.thread WHERE t.scope=?1))`,circleId,account);
  db.run('DELETE FROM circle_requests WHERE scope=? AND account=?',circleId,account);
  return { id:circleId,state:'joined' };
}

async function circleInfo(db, circleId, me, admin) {
  const [members, pending, prefs] = await Promise.all([
    db.all(`SELECT ${selectPerson},m.role FROM members m JOIN accounts a ON a.id=m.account WHERE m.scope=?
      ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,a.name`,circleId),
    admin ? db.all(`SELECT ${selectPerson},r.at FROM circle_requests r JOIN accounts a ON a.id=r.account
      WHERE r.scope=? ORDER BY r.at LIMIT 50`,circleId) : [],
    db.first('SELECT * FROM members WHERE scope=? AND account=?',circleId,me),
  ]);
  return {
    members:members.map(row=>({ person:person(row),role:row.role })),
    pending:pending.map(row=>({ person:person(row),at:row.at })),
    preferences:{ finished:prefs.finished_since !== null, tracking:Boolean(prefs.tracking), share:Boolean(prefs.notify_share),
      reply:Boolean(prefs.notify_reply), all:Boolean(prefs.notify_all), muted:Boolean(prefs.muted) },
  };
}
function removeMember(db, circleId, account) {
  db.run('DELETE FROM members WHERE scope=? AND account=?',circleId,account);
  db.run('DELETE FROM reads WHERE reader=? AND thread IN (SELECT id FROM threads WHERE scope=?)',account,circleId);
  db.run('DELETE FROM reactions WHERE account=? AND thread IN (SELECT id FROM threads WHERE scope=?)',account,circleId);
  db.run('DELETE FROM circle_invites WHERE scope=? AND issuer=?',circleId,account);
  db.run('DELETE FROM circle_offers WHERE scope=?1 AND (sender=?2 OR recipient=?2)',circleId,account);
}

export async function circle(db, me, action, input, rank) {
  if (action === 'circle-create') {
    const circleId = random();
    const name = label(input.name,40);
    const about = text(input.about,200,'');
    const approval = flag(input.approval);
    let code;
    do { code = publicId(); } while (await db.first('SELECT 1 FROM circles WHERE public_id=?',code));
    db.run("INSERT INTO scopes VALUES(?,'circle')",circleId);
    db.run('INSERT INTO circles(scope,public_id,name,about,avatar,approval,created) VALUES(?,?,?,?,?,?,?)',
      circleId,code,name,about,thumbnail(input.avatar),Number(approval),Date.now());
    db.run("INSERT INTO members(scope,account,role) VALUES(?,?,'owner')",circleId,me);
    return { id:circleId };
  }
  if (action === 'circle-preview' || action === 'circle-join') {
    const code = text(input.code,32).replaceAll('-','').toLowerCase();
    if (!/^[0-9a-f]{24}$/.test(code)) bad('邀请码格式无效');
    const found = await db.first(`SELECT i.scope,c.name,c.public_id,c.approval FROM circle_invites i
      JOIN circles c ON c.scope=i.scope JOIN members m ON m.scope=i.scope AND m.account=i.issuer
      WHERE i.digest=? AND i.expires>? AND (m.role<>'member' OR c.member_invite=1)`,digest(code),Date.now());
    if (!found) bad('邀请码无效或已过期');
    if (action === 'circle-preview') return { name:found.name, publicId:found.public_id, approval:Boolean(found.approval) };
    return join(db,found.scope,me);
  }
  const circleId = id(input.circleId);
  if (action === 'circle-offer-respond') {
    if (!await db.first(`SELECT 1 FROM circle_offers o WHERE o.recipient=?1 AND o.scope=?3 AND ${offerActive}`,
      me,Date.now(),circleId)) missing();
    const answer = flag(input.accept) ? await join(db,circleId,me) : ok();
    db.run('DELETE FROM circle_offers WHERE scope=? AND recipient=?',circleId,me);
    return answer;
  }

  const current = await membership(db,circleId,me);
  if (!current) missing();
  const owner = current.role === 'owner';
  const admin = current.role !== 'member';
  switch (action) {
    case 'circle-info': return circleInfo(db,circleId,me,admin);
    case 'circle-rank': return rank(db,circleId,me,input);
    case 'circle-invite': {
      if (!admin && !current.member_invite) denied();
      const code = random(12), expires = Date.now() + DAY;
      db.run('DELETE FROM circle_invites WHERE expires<=? OR (scope=? AND issuer=?)',Date.now(),circleId,me);
      db.run('INSERT INTO circle_invites VALUES(?,?,?,?)',digest(code),circleId,me,expires);
      return { code,expires };
    }
    case 'circle-revoke-invite':
      db.run('DELETE FROM circle_invites WHERE scope=? AND (issuer=? OR ?=1)',circleId,me,Number(admin));
      break;
    case 'circle-invite-friend': {
      if (!admin && !current.member_invite) denied();
      const other = id(input.friendId);
      if (!await friendship(db,me,other)) missing();
      if (await membership(db,circleId,other)) return ok();
      db.run(`INSERT INTO circle_offers VALUES(?,?,?,?)
        ON CONFLICT(scope,recipient) DO UPDATE SET sender=excluded.sender,expires=excluded.expires`,circleId,other,me,Date.now()+DAY);
      break;
    }
    case 'circle-review': {
      if (!admin) denied();
      const target = id(input.accountId);
      if (!await db.first('SELECT 1 FROM circle_requests WHERE scope=? AND account=?',circleId,target)) missing();
      if (flag(input.accept)) return join(db,circleId,target,true);
      db.run('DELETE FROM circle_requests WHERE scope=? AND account=?',circleId,target);
      break;
    }
    case 'circle-update': {
      if (!admin) denied();
      const approval = Number(flag(input.approval)), memberInvite = Number(flag(input.memberInvite));
      if (!owner && (approval !== current.approval || memberInvite !== current.member_invite)) denied();
      const avatar = Object.hasOwn(input,'avatar') ? thumbnail(input.avatar) : current.avatar;
      db.run('UPDATE circles SET name=?,about=?,avatar=?,approval=?,member_invite=? WHERE scope=?',
        label(input.name,40),text(input.about,200,''),avatar,approval,memberInvite,circleId);
      break;
    }
    case 'circle-preference': {
      const enabled = flag(input.enabled);
      if (input.preference === 'finished') { setFinished(db,circleId,me,enabled); break; }
      const column = new Map([['tracking','tracking'],['share','notify_share'],['reply','notify_reply'],['all','notify_all'],['muted','muted']]).get(input.preference);
      if (!column) bad('此设置不可用');
      db.run(`UPDATE members SET ${column}=? WHERE scope=? AND account=?`,Number(enabled),circleId,me);
      if (column === 'tracking' && !enabled) db.run(`DELETE FROM reactions WHERE account=? AND kind='tracking' AND automatic=1
        AND thread IN (SELECT id FROM threads WHERE scope=?)`,me,circleId);
      break;
    }
    case 'circle-role':
    case 'circle-transfer':
    case 'circle-remove': {
      const target = id(input.accountId);
      if (target === me || !admin || (!owner && action !== 'circle-remove')) denied();
      const member = await membership(db,circleId,target);
      if (!member) missing();
      if (member.role === 'owner' || (!owner && member.role !== 'member')) denied();
      if (action === 'circle-role') db.run('UPDATE members SET role=? WHERE scope=? AND account=?',flag(input.admin)?'admin':'member',circleId,target);
      if (action === 'circle-transfer') {
        db.run("UPDATE members SET role='member' WHERE scope=? AND account=?",circleId,me);
        db.run("UPDATE members SET role='owner' WHERE scope=? AND account=?",circleId,target);
      }
      if (action === 'circle-remove') removeMember(db,circleId,target);
      break;
    }
    case 'circle-leave':
      if (owner) bad('请先转让圈主或解散圈子');
      removeMember(db,circleId,me);
      break;
    case 'circle-delete':
      if (!owner) denied();
      db.run('DELETE FROM scopes WHERE id=?',circleId);
      break;
    default: missing();
  }
  return ok();
}
