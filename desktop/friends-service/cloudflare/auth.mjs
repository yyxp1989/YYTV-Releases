import { DAY, MINUTE, bad, bind, denied, digest, email, fail, flag, hashPassword, isToken, label, limit,
  missing, ok, password, person, publicId, random, reader, text, verifyPassword, write } from './db.mjs';

const sessionLife = 90 * DAY;
const linkLife = 20 * MINUTE;
export async function session(db, token) {
  if (!isToken(token)) fail(401, '请登录 YYTV 账号');
  const hash = digest(token);
  const row = await db.first(`SELECT a.*,s.seen FROM sessions s JOIN accounts a ON a.id=s.account
    WHERE s.digest=? AND s.expires>?`, hash, Date.now());
  if (!row) fail(401, '请登录 YYTV 账号');
  return { ...row, session: hash };
}
export function requireSetup(me) {
  if (!me.email || !me.password) fail(403, '请先设置账号');
}
function issueSession(tx, account, device) {
  const now = Date.now();
  const token = random(32);
  tx.run('INSERT INTO sessions VALUES(?,?,?,?,?)', digest(token), account.id, now + sessionLife, device, now);
  return { token, account: person(account) };
}
// Keep identity for older clients that bind an existing temporary account.
export async function identity(context, input, register = false) {
  await limit(context.db, 'identity-ip', context.ip, 30, 60 * MINUTE);
  const device = text(input.device, 48, 'Mac') || 'Mac';
  const address = register ? email(input.email) : null;
  const secret = register ? await hashPassword(password(input.password, true)) : null;
  return write(context.db, async tx => {
    let public_id;
    do { public_id = publicId(); } while (await tx.first('SELECT 1 FROM accounts WHERE public_id=?', public_id));
    const account = { id: random(), public_id, name: 'momo' };
    if (register) await checkEmail(tx, account.id, address);
    tx.run('INSERT INTO accounts(id,public_id,name,email,password) VALUES(?,?,?,?,?)',
      account.id, public_id, account.name, address, secret);
    tx.run("INSERT INTO scopes VALUES(?,'direct')",account.id);
    tx.run("INSERT INTO members(scope,account) VALUES(?1,?1)",account.id);
    return issueSession(tx, account, device);
  });
}
export async function login(context, input) {
  const address = email(input.email);
  const secret = password(input.password);
  const device = text(input.device, 48, 'Mac') || 'Mac';
  await limit(context.db, 'login-ip', context.ip, 45, 10 * MINUTE);
  await limit(context.db, 'login-email', address, 12, 10 * MINUTE);
  const match = await reader(context.db).first('SELECT * FROM accounts WHERE email=? AND password IS NOT NULL', address);
  if (!await verifyPassword(secret, match?.password)) fail(401, '邮箱或密码不正确');
  return write(context.db, async tx => {
    const latest = await tx.first('SELECT * FROM accounts WHERE id=? AND email=? AND password=?', match.id, address, match.password);
    if (!latest) fail(401, '邮箱或密码不正确');
    return issueSession(tx, latest, device);
  });
}

async function checkEmail(tx, account, address) {
  if (await tx.first('SELECT 1 FROM accounts WHERE email=? AND id<>?', address, account)) fail(409, '该邮箱已被使用');
}

function mail(context, address, kind, token) {
  const { env, origin } = context;
  const binding = kind === 'bind';
  const url = origin + '/mail/' + (binding ? 'confirm' : 'reset') + '#' + token;
  return env.EMAIL.send({
    from: { email: env.MAIL_FROM, name: '账号服务' }, to: address,
    subject: binding ? '确认账号邮箱' : '重置账号密码',
    text: '此邮件由观影好友账号服务发送。请在 20 分钟内打开链接并确认。\n\n' + url,
  });
}

export async function begin(context, input) {
  const { db, token, ip } = context;
  const address = email(input.email);
  const secret = password(input.password, true);
  const current = await session(reader(db), token);
  await limit(db, 'bind-ip', ip, 18);
  await limit(db, 'bind-account', current.id, 4);
  await checkEmail(reader(db), current.id, address);
  if (current.password && !await verifyPassword(password(input.currentPassword), current.password)) fail(403, '当前密码不正确');
  if (current.password) {
    await limit(db, 'mail-address', address, 1);
    await limit(db, 'mail-global', 'all', 24);
  }
  const proposed = await hashPassword(secret);
  const raw = random(32);
  const hash = digest(raw);
  await write(db, async tx => {
    const latest = await session(tx, token);
    if (latest.id !== current.id || latest.password !== current.password) denied();
    await checkEmail(tx, current.id, address);
    if (!latest.password) {
      tx.run('UPDATE accounts SET email=?,password=? WHERE id=?', address, proposed, latest.id);
      tx.run('DELETE FROM account_links WHERE account=?', latest.id);
      return;
    }
    tx.run("DELETE FROM account_links WHERE expires<=? OR (kind='bind' AND account=?)", Date.now(), current.id);
    tx.run("INSERT INTO account_links VALUES(?,'bind',?,?,?,?,?,?)", hash, current.id, address, proposed, current.password, current.session, Date.now() + linkLife);
  });
  if (!current.password) return { ok:true, setup:true };
  try {
    await mail(context, address, 'bind', raw);
  } catch {
    await write(db, tx => tx.run('DELETE FROM account_links WHERE digest=?', hash));
    fail(503, '确认邮件未能投递，请检查邮箱后重试');
  }
  return ok();
}

export async function recover(context, input) {
  const { db, ip, runtime } = context;
  const address = email(input.email);
  await limit(db, 'recover-ip', ip, 18);
  try {
    await limit(db, 'mail-address', address, 1);
    await limit(db, 'mail-global', 'all', 24);
  } catch (error) { if (error.status === 429) return ok(); throw error; }
  const raw = random(32);
  const sent = await write(db, async tx => {
    const current = await tx.first('SELECT id,password FROM accounts WHERE email=? AND password IS NOT NULL', address);
    if (!current) return false;
    tx.run("DELETE FROM account_links WHERE expires<=? OR (kind='reset' AND account=?)", Date.now(), current.id);
    tx.run("INSERT INTO account_links VALUES(?,'reset',?,?,NULL,?,NULL,?)", digest(raw), current.id, address, current.password, Date.now() + linkLife);
    return true;
  });
  if (sent) runtime.waitUntil(mail(context, address, 'reset', raw).catch(() => {}));
  return ok();
}

async function activeLink(db, kind, token) {
  if (!isToken(token)) bad('链接无效');
  const link = await db.first(`SELECT l.* FROM account_links l JOIN accounts a ON a.id=l.account AND a.password IS l.basis
    WHERE l.digest=? AND l.kind=? AND l.expires>?`, digest(token), kind, Date.now());
  if (!link) bad('链接已使用或失效，请在 YYTV 重新申请');
  return link;
}
export async function confirm(context, input, kind) {
  const { db, ip } = context;
  await limit(db, kind + '-ip', ip, 30);
  let hashed;
  if (kind === 'reset') {
    await activeLink(reader(db), kind, input.token);
    hashed = await hashPassword(password(input.password, true));
  }
  return write(db, async tx => {
    const link = await activeLink(tx, kind, input.token);
    if (kind === 'bind') {
      if (!await tx.first('SELECT 1 FROM sessions WHERE digest=? AND account=? AND expires>?', link.session, link.account, Date.now())) bad('绑定操作已取消，请返回 YYTV');
      await checkEmail(tx, link.account, link.email);
      tx.run('UPDATE accounts SET email=?,password=? WHERE id=?', link.email, link.proposed, link.account);
      if (link.basis) tx.run('DELETE FROM sessions WHERE account=? AND digest<>?', link.account, link.session);
    } else {
      tx.run('UPDATE accounts SET password=? WHERE id=? AND email=?', hashed, link.account, link.email);
      tx.run('DELETE FROM sessions WHERE account=?', link.account);
    }
    tx.run('DELETE FROM account_links WHERE account=?', link.account);
    return ok();
  });
}

// The Electron uploader sends a bounded JPEG thumbnail. Check the frame and cap decoded dimensions.
export function thumbnail(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && /^preset:[1-6]$/.test(value)) return value;
  if (typeof value !== 'string' || value.length > 12000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) bad('请选择有效的头像');
  const data = Buffer.from(value, 'base64');
  if (data.length < 10 || data[0] !== 255 || data[1] !== 216 || data.at(-2) !== 255 || data.at(-1) !== 217) bad('请选择有效的头像');
  let frame = false;
  for (let i = 2; i + 4 < data.length;) {
    const marker = data[i+1], length = data.readUInt16BE(i+2);
    if (data[i] !== 255 || length < 2 || i + 2 + length > data.length) bad('请选择有效的头像');
    if (marker === 218) break;
    if (marker === 192 || marker === 194) {
      if (length < 8 || data.readUInt16BE(i+5) > 128 || data.readUInt16BE(i+7) > 128) bad('头像尺寸过大');
      frame = true;
    }
    i += 2 + length;
  }
  if (!frame) bad('请选择有效的头像');
  return data.toString('base64');
}

export async function manage(tx, me, action, input) {
  switch (action) {
    case 'presence': {
      requireSetup(me);
      const title = text(input.title,200);
      if (!title) tx.run('DELETE FROM watch_presence WHERE session=?',me.session);
      else tx.run(`INSERT OR REPLACE INTO watch_presence SELECT ?,?,? WHERE NOT EXISTS(
        SELECT 1 FROM social_profile WHERE account=? AND watching=0)`,me.session,title,Date.now()+90000,me.id);
      return ok();
    }
    case 'profile': {
      const p = await tx.first('SELECT * FROM social_profile WHERE account=?',me.id);
      return { account:person(me), email:me.email, bio:p?.bio ?? '', discover:p?.discover!==0, watching:p?.watching!==0 };
    }
    case 'profile-update': {
      const name = label(input.name, 32);
      if (Object.hasOwn(input,'bio')) {
        if (input.watching===false) tx.run('DELETE FROM watch_presence WHERE session IN (SELECT digest FROM sessions WHERE account=?)',me.id);
        const bio = text(input.bio,120);
        if (/[\p{Cc}]/u.test(bio)) bad('请检查简介');
        tx.run('INSERT OR REPLACE INTO social_profile(account,bio,discover,watching) VALUES(?,?,?,?)',
          me.id,bio,Number(flag(input.discover)),Number(flag(input.watching)));
      }
      const avatar = Object.hasOwn(input, 'avatar') ? thumbnail(input.avatar) : me.avatar;
      tx.run('UPDATE accounts SET name=?,avatar=? WHERE id=?', name, avatar, me.id);
      return { account: person({ ...me, name, avatar }) };
    }
    case 'devices': return { devices: (await tx.all('SELECT digest,device,seen FROM sessions WHERE account=? AND expires>? ORDER BY (digest=?) DESC,seen DESC',
      me.id, Date.now(), me.session)).map(row => ({ id: row.digest, name: row.device, seen: row.seen, current: row.digest === me.session })) };
    case 'device-remove':
      if (!isToken(input.id) || input.id === me.session) bad('请选择其他设备');
      if (!await tx.first('SELECT 1 FROM sessions WHERE account=? AND digest=?', me.id, input.id)) missing();
      tx.run('DELETE FROM sessions WHERE account=? AND digest=?', me.id, input.id);
      tx.run('DELETE FROM account_links WHERE account=? AND session=?', me.id, input.id);
      return ok();
    case 'logout':
      tx.run('DELETE FROM account_links WHERE session=?', me.session);
      tx.run('DELETE FROM sessions WHERE digest=?', me.session);
      return ok();
    default: missing();
  }
}

export async function renew(db, me) {
  const now = Date.now();
  if (me.seen <= now - DAY) await bind(db, 'UPDATE sessions SET seen=?,expires=? WHERE digest=? AND seen<=?',
    [now, now + sessionLife, me.session, now - DAY]).run();
}
