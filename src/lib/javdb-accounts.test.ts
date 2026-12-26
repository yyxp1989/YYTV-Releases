import { afterEach, describe, expect, it, vi } from 'vitest';
import { chmod, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { addAccount, listAccounts, publicAccount, removeAccount } from './javdb-accounts';

const dirs: string[] = [];
async function tempProfile() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'javdb-accounts-'));
  dirs.push(dir);
  vi.stubEnv('LIBRETV_METADATA_DIR', dir);
  return dir;
}
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

describe('JavDB 账号库', () => {
  it('保存多个账号并以 0600 落盘，接口只暴露用户名', async () => {
    const dir = await tempProfile();
    const first = await addAccount('user-a', 'pass-a');
    const second = await addAccount('user-b', 'pass-b');
    expect(first?.created).toBe(true);
    expect(second?.created).toBe(true);
    const accounts = await listAccounts();
    expect(accounts.map(account => account.username)).toEqual(['user-a', 'user-b']);
    expect(publicAccount(accounts[0])).not.toHaveProperty('password');
    const file = path.join(dir, 'javdb-accounts.json');
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    const stored = JSON.parse(await readFile(file, 'utf8'));
    expect(stored.accounts).toHaveLength(2);
  });

  it('同名账号更新密码而不新增', async () => {
    await tempProfile();
    await addAccount('user-a', 'old-pass');
    const updated = await addAccount('user-a', 'new-pass');
    expect(updated?.created).toBe(false);
    expect((await listAccounts()).map(account => account.password)).toEqual(['new-pass']);
  });

  it('拒绝空账号/超长密码/超过 10 个账号', async () => {
    await tempProfile();
    expect(await addAccount('', 'pass')).toBeUndefined();
    expect(await addAccount('user', '')).toBeUndefined();
    expect(await addAccount('user', 'x'.repeat(201))).toBeUndefined();
    for (let index = 0; index < 10; index++) await addAccount(`user-${index}`, 'pass');
    expect(await addAccount('user-10', 'pass')).toBeUndefined();
    expect(await listAccounts()).toHaveLength(10);
  });

  it('删除账号', async () => {
    await tempProfile();
    const added = await addAccount('user-a', 'pass-a');
    expect(await removeAccount(added!.account.id)).toBe(true);
    expect(await listAccounts()).toEqual([]);
    expect(await removeAccount('missing')).toBe(false);
  });

  it('损坏文件按空账号处理', async () => {
    const dir = await tempProfile();
    await chmod(dir, 0o700);
    const { writeFile } = await import('node:fs/promises');
    await writeFile(path.join(dir, 'javdb-accounts.json'), 'not json');
    expect(await listAccounts()).toEqual([]);
  });
});
