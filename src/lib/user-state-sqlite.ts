import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { SyncPersistence, SyncState, SyncStateMetadata, SyncStoredDocument } from './user-state-store';

type ChangedDocuments = Array<[string, SyncStoredDocument]>;
const DOCUMENTS_PER_MESSAGE = 256;

class SyncWorker {
  private child: ChildProcessWithoutNullStreams;
  private ended: Promise<void>;
  private active?: { resolve(value: unknown): void; reject(error: Error): void };
  private failed = false;

  constructor(executable: string, file: string, create = false) {
    this.child = spawn(executable, create ? [file, '--create'] : [file]);
    this.child.stderr.resume();
    const lines = createInterface({ input: this.child.stdout, crlfDelay: Infinity });
    this.ended = new Promise(resolve => this.child.once('close', resolve));
    this.child.once('close', () => this.fail());
    this.child.on('error', () => this.fail());
    this.child.stdin.on('error', () => this.fail());
    lines.on('line', line => {
      if (!this.active || this.failed) return;
      try {
        const reply = JSON.parse(line);
        if (!Object.hasOwn(reply, 'result')) throw new Error('同步数据库操作失败');
        this.active.resolve(reply.result);
      } catch {
        this.fail();
      }
    });
  }

  private fail() {
    this.failed = true;
    this.active?.reject(new Error('同步数据库操作失败'));
  }

  async request(input: object): Promise<unknown> {
    if (this.failed || this.active) throw new Error('同步数据库未就绪');
    const body = JSON.stringify(input) + '\n';
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise((resolve, reject) => {
        this.active = { resolve, reject };
        timeout = setTimeout(() => {
          this.fail();
          this.child.kill('SIGKILL');
        }, 30_000);
        this.child.stdin.write(body);
      });
    } finally {
      clearTimeout(timeout);
      this.active = undefined;
    }
  }

  async commit(metadata: SyncStateMetadata, documents: ChangedDocuments) {
    if (documents.length <= DOCUMENTS_PER_MESSAGE) {
      await this.request({ action: 'commit', metadata, documents });
      return;
    }
    await this.request({ action: 'begin', metadata });
    for (let start = 0; start < documents.length; start += DOCUMENTS_PER_MESSAGE) {
      await this.request({ action: 'append', documents: documents.slice(start, start + DOCUMENTS_PER_MESSAGE) });
    }
    await this.request({ action: 'finish' });
  }

  async close() {
    if (this.child.stdin.writableEnded) return this.ended;
    this.child.stdin.end();
    const timeout = setTimeout(() => this.child.kill('SIGKILL'), 2500);
    try { await this.ended; } finally { clearTimeout(timeout); }
  }
}

async function fileExists(file: string) {
  const stat = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (stat && !stat.isFile()) throw new Error('同步资料文件不可用');
  return !!stat;
}

export class SqliteSyncPersistence implements SyncPersistence {
  private database: string;
  private marker: string;
  private worker?: SyncWorker;
  private marked = false;

  constructor(private directory: string, private executable: string) {
    this.database = path.join(directory, 'state.sqlite');
    this.marker = this.database + '.ready';
  }

  private async markReady() {
    if (this.marked) return;
    if (!await fileExists(this.marker)) {
      const file = await fs.open(this.marker, 'wx', 0o600);
      try { await file.sync(); } finally { await file.close(); }
    }
    this.marked = true;
  }

  private async run(input: object) {
    const worker = this.worker ??= new SyncWorker(this.executable, this.database);
    try { return await worker.request(input); }
    catch (error) { await this.close(); throw error; }
  }

  async read() {
    if (!await fileExists(this.database)) {
      if (await fileExists(this.marker)) throw new Error('找不到已迁移的同步数据库');
      return undefined;
    }
    const state = await this.run({ action: 'load' });
    if (state == null) throw new Error('同步数据库未初始化');
    return state as SyncState;
  }

  async initialize({ documents, ...metadata }: SyncState) {
    await fs.mkdir(this.directory, { mode: 0o700, recursive: true });
    const staging = await fs.mkdtemp(path.join(this.directory, '.sqlite-import-'));
    const temporary = path.join(staging, 'state.sqlite');
    const importer = new SyncWorker(this.executable, temporary, true);
    try {
      await importer.commit(metadata, Object.entries(documents));
      await importer.close();
      await fs.rename(temporary, this.database);
      await this.markReady();
    } finally {
      await importer.close();
      await fs.rm(staging, { recursive: true, force: true });
    }
  }

  async commit(metadata: SyncStateMetadata, documents: ChangedDocuments) {
    await this.markReady();
    const worker = this.worker ??= new SyncWorker(this.executable, this.database);
    try { await worker.commit(metadata, documents); }
    catch (error) { await this.close(); throw error; }
  }

  async close() {
    const worker = this.worker;
    this.worker = undefined;
    await worker?.close();
  }
}
