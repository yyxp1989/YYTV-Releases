import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/**
 * JavDB 账号库：只落本机资料目录（0600），供 APP-API 自动登录与网页登录预填。
 * 密码不会出现在接口响应、页面或日志里；接口只返回用户名。
 */
export interface JavDbAccount {
  id: string;
  username: string;
  password: string;
  addedAt: number;
}

export interface PublicJavDbAccount {
  id: string;
  username: string;
  addedAt: number;
}

const MAX_ACCOUNTS = 10;
const MAX_USERNAME = 120;
const MAX_PASSWORD = 200;

function metadataRoot() {
  return process.env.LIBRETV_METADATA_DIR || path.join(os.homedir(), '.cache', 'libretv', 'metadata');
}

function accountsFile() {
  return path.join(metadataRoot(), 'javdb-accounts.json');
}

function cleanUsername(value: unknown) {
  if (typeof value !== 'string') return '';
  const username = value.trim();
  if (!username || username.length > MAX_USERNAME) return '';
  // 账号里不应出现控制字符；其余字符交给 JavDB 自己校验。
  if (/[\u0000-\u001f\u007f]/.test(username)) return '';
  return username;
}

function cleanPassword(value: unknown) {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_PASSWORD ? value : '';
}

export async function listAccounts(): Promise<JavDbAccount[]> {
  try {
    const parsed = JSON.parse(await readFile(accountsFile(), 'utf8')) as { accounts?: unknown };
    if (!Array.isArray(parsed?.accounts)) return [];
    return parsed.accounts.flatMap(row => {
      const record = row as Partial<JavDbAccount>;
      const username = cleanUsername(record.username), password = cleanPassword(record.password);
      if (!username || !password) return [];
      return [{ id: typeof record.id === 'string' ? record.id : randomUUID(), username, password,
        addedAt: Number.isFinite(record.addedAt) ? Number(record.addedAt) : 0 }];
    }).slice(0, MAX_ACCOUNTS);
  } catch { return []; }
}

async function writeAccounts(accounts: JavDbAccount[]) {
  const root = metadataRoot();
  await mkdir(root, { recursive: true, mode: 0o700 });
  const file = accountsFile();
  await writeFile(file, JSON.stringify({ version: 1, accounts }, null, 2) + '\n', { mode: 0o600 });
  await chmod(file, 0o600).catch(() => {});
}

export function publicAccount(account: JavDbAccount): PublicJavDbAccount {
  return { id: account.id, username: account.username, addedAt: account.addedAt };
}

/** 添加账号；同名账号改为更新密码（保留位置与 id）。 */
export async function addAccount(rawUsername: unknown, rawPassword: unknown): Promise<{ account: JavDbAccount; created: boolean } | undefined> {
  const username = cleanUsername(rawUsername), password = cleanPassword(rawPassword);
  if (!username || !password) return;
  const accounts = await listAccounts();
  const existing = accounts.find(account => account.username === username);
  if (existing) {
    existing.password = password;
    await writeAccounts(accounts);
    return { account: existing, created: false };
  }
  if (accounts.length >= MAX_ACCOUNTS) return;
  const account: JavDbAccount = { id: randomUUID(), username, password, addedAt: Date.now() };
  accounts.push(account);
  await writeAccounts(accounts);
  return { account, created: true };
}

export async function removeAccount(id: unknown): Promise<boolean> {
  if (typeof id !== 'string' || !id) return false;
  const accounts = await listAccounts();
  const next = accounts.filter(account => account.id !== id);
  if (next.length === accounts.length) return false;
  await writeAccounts(next);
  return true;
}
