import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

export const MINUTE = 60_000;
export const DAY = MINUTE * 1440;
const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const derive = promisify(scrypt);
const scryptOptions = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const passwordFormat = /^scrypt-32768-8-3\$([0-9a-f]{32})\$([0-9a-f]{64})$/;
export const ok = () => ({ ok: true });
export const random = (bytes = 16) => randomBytes(bytes).toString('hex');
export const publicId = () => Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join('');
export const digest = value => createHash('sha256').update(value).digest('hex');
export const isToken = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export function fail(status, message) { throw Object.assign(new Error(message), { status }); }
export function bad(message) { fail(400, message); }
export function missing() { fail(404, '该内容已不可用'); }
export function denied() { fail(403, '你没有权限执行此操作'); }
export function text(value, limit, fallback) {
  if (value == null && fallback !== undefined) return fallback;
  if (typeof value !== 'string' || value.includes('\0') || [...value.trim()].length > limit) bad('请检查填写内容');
  return value.trim();
}
export function label(value, limit) {
  const name = text(value, limit);
  if (!name || /[\p{Cc}]/u.test(name)) bad('请输入有效的名称');
  return name;
}
export function flag(value) {
  if (typeof value !== 'boolean') bad('请选择要使用的设置');
  return value;
}
export function id(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{32}$/.test(value)) bad('操作编号无效');
  return value;
}
export function email(value) {
  const address = text(value, 254).toLowerCase();
  const [local, host, extra] = address.split('@');
  if (extra !== undefined || !local || !host || local.length > 64 || !/^[a-z\d][a-z\d._+-]*$/.test(local) ||
      !host.includes('.') || host.split('.').some(s => !/^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/.test(s))) bad('请输入有效的邮箱');
  return address;
}
export function password(value, create = false) {
  if (typeof value !== 'string' || Buffer.byteLength(value) > 512 || value.includes('\0')) bad('请输入有效的密码');
  if (create && !/^[A-Za-z0-9@_]{6,12}$/.test(value)) bad('密码须为 6～12 位，仅限英文字母、数字、@ 和下划线');
  return value;
}
export async function hashPassword(value) {
  const salt = random(16);
  const hash = await derive(value, Buffer.from(salt, 'hex'), 32, scryptOptions);
  return 'scrypt-32768-8-3$' + salt + '$' + hash.toString('hex');
}
export async function verifyPassword(value, expected) {
  const entry = passwordFormat.exec(expected || '');
  const salt = Buffer.from(entry?.[1] || '0'.repeat(32), 'hex');
  const key = Buffer.from(entry?.[2] || '0'.repeat(64), 'hex');
  return timingSafeEqual(await derive(value, salt, 32, scryptOptions), key) && Boolean(entry);
}

export function person(row) {
  return { id: row.id, publicId: row.public_id, name: row.name, avatar: row.avatar ?? null };
}
export const selectPerson = 'a.id,a.public_id,a.name,a.avatar';

export function bind(db, sql, params) { return db.prepare(sql).bind(...params); }
export function reader(db) {
  return {
    first: (sql, ...params) => bind(db, sql, params).first(),
    all: async (sql, ...params) => (await bind(db, sql, params).all()).results,
  };
}

// The revision makes reads performed before a batch part of its commit condition.
export async function write(db, build) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const read = reader(db);
    const { revision } = await read.first('SELECT revision FROM write_revision WHERE id=1');
    const statements = [];
    const result = await build({ ...read, run: (sql, ...params) => statements.push(bind(db, sql, params)) });
    if (!statements.length) {
      if ((await read.first('SELECT revision FROM write_revision WHERE id=1')).revision === revision) return result;
      continue;
    }
    try {
      await db.batch([
        bind(db, 'UPDATE write_revision SET revision=CASE WHEN revision=? THEN revision+1 ELSE -1 END WHERE id=1', [revision]),
        ...statements,
      ]);
      return result;
    } catch (error) {
      if (!String(error.message).includes('friends_revision')) throw error;
    }
  }
  fail(503, '大家正在操作，请稍后重试');
}

export async function limit(db, category, subject, maximum, duration = MINUTE) {
  const now = Date.now();
  const row = await bind(db, `INSERT INTO rate_windows VALUES(?1,?2,1)
    ON CONFLICT(key) DO UPDATE SET count=CASE WHEN since<=?3 THEN 1 ELSE min(count+1,?4) END,
    since=CASE WHEN since<=?3 THEN ?2 ELSE since END RETURNING count`,
    [digest(category + ':' + subject), now, now - duration, maximum + 1]).first();
  if (!row || row.count > maximum) fail(429, '操作次数较多，请稍后再试');
}

// Ordinary rate keys are hex digests. Reserve a separate window for the whole database.
const cleanupKey = 'maintenance:cleanup';
const cleanupWindow = 3 * DAY;
const lastCleanup = 'SELECT since FROM rate_windows WHERE key=?';

export async function cleanupIfDue(db, now = Date.now()) {
  const last = await reader(db).first(lastCleanup, cleanupKey);
  if (last && now < last.since + cleanupWindow) return last.since + cleanupWindow;

  // Recheck on every revision retry. The timestamp and deletes commit together.
  return write(db, async tx => {
    const current = await tx.first(lastCleanup, cleanupKey);
    if (current && now < current.since + cleanupWindow) return current.since + cleanupWindow;
    tx.run('INSERT INTO rate_windows(key,since,count) VALUES(?,?,1) ON CONFLICT(key) DO UPDATE SET since=excluded.since', cleanupKey, now);
    tx.run('DELETE FROM account_links WHERE expires<=?', now);
    tx.run('DELETE FROM sessions WHERE expires<=?', now);
    tx.run('DELETE FROM deliveries WHERE at<?', now - 30 * DAY);
    tx.run('DELETE FROM rate_windows WHERE since<? AND key<>?', now - DAY, cleanupKey);
    return now + cleanupWindow;
  });
}
