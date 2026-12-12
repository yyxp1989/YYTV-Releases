import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { cmsRequestHeaders } from './cms-parser';
import { fetchUpstream } from './fetch-utils';

type Mode = 'actor' | 'search' | 'detail' | 'catalog' | 'html';
export interface CmsVideo { vodId: string; name: string; totalEpisodes?: number; isEnd?: boolean }
export interface CmsEpisodes { episodes: string[]; episodeLabels?: string[] }
interface CmsPage {
  status: number;
  body?: unknown;
  error?: string;
  videos?: CmsVideo[];
  episodes?: CmsEpisodes;
  catalogEpisodes?: CmsEpisodes[];
}

interface Reply extends Partial<CmsPage> { id: number; timeout?: boolean }
interface Pending {
  resolve(reply: Reply): void;
  reject(error: unknown): void;
}

const CAPACITY = 24;
let occupied = 0;
const waiting = new Set<() => void>();
let service: VodWorker | undefined;
let shuttingDown = false;
let nextId = 0;

class VodWorker {
  private child: ChildProcessWithoutNullStreams;
  private pending = new Map<number, Pending>();
  private finished: Promise<void>;
  private failed = false;
  private resolveReady?: () => void;
  private rejectReady?: (error: Error) => void;
  readonly ready: Promise<void>;
  readonly socket: string;

  constructor(executable: string) {
    const directory = mkdtempSync('/tmp/yytv-vod-');
    this.socket = path.join(directory, 'service.sock');
    this.ready = new Promise((resolve, reject) => { this.resolveReady = resolve; this.rejectReady = reject; });
    void this.ready.catch(() => {});
    this.child = spawn(executable, [this.socket]);
    this.child.stderr.resume();
    this.finished = new Promise<void>(resolve => this.child.once('close', resolve))
      .then(() => rm(directory, { recursive: true, force: true }).catch(() => {}));
    this.child.once('close', () => this.fail());
    this.child.once('error', () => this.fail());
    this.child.stdin.on('error', () => this.fail());
    const lines = createInterface({ input: this.child.stdout, crlfDelay: Infinity });
    lines.on('line', line => {
      try {
        const reply = JSON.parse(line) as Reply & { ready?: boolean };
        if (reply.ready === true) this.resolveReady?.();
        else this.pending.get(reply.id)?.resolve(reply);
      } catch { this.fail(); this.child.kill(); }
    });
  }

  private fail() {
    this.failed = true;
    if (service === this) service = undefined;
    const error = new Error('点播源服务暂不可用');
    this.rejectReady?.(error);
    for (const request of this.pending.values()) request.reject(error);
  }

  async fetch(url: string, mode: Mode, timeout: number, signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.failed) throw new Error('点播源服务暂不可用');
    const id = ++nextId;
    const send = (message: object) => this.child.stdin.write(JSON.stringify(message) + '\n');
    const cancel = () => {
      this.pending.get(id)?.reject(signal.reason);
      if (!this.failed) send({ action: 'cancel', id });
    };
    try {
      return await new Promise<Reply>((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        signal.addEventListener('abort', cancel, { once: true });
        send({ action: 'fetch', id, url, mode, timeout });
      });
    } finally {
      signal.removeEventListener('abort', cancel);
      this.pending.delete(id);
    }
  }

  async stop() {
    this.fail();
    this.child.stdin.end();
    const deadline = setTimeout(() => this.child.kill('SIGKILL'), 1500);
    try { await this.finished; }
    finally { clearTimeout(deadline); }
  }
}

async function reserve(signal: AbortSignal) {
  signal.throwIfAborted();
  if (occupied < CAPACITY) {
    occupied++;
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const wake = () => {
      signal.removeEventListener('abort', abort);
      resolve();
    };
    const abort = () => {
      waiting.delete(wake);
      reject(signal.reason);
    };
    waiting.add(wake);
    signal.addEventListener('abort', abort, { once: true });
  });
}

export async function closeCmsService() {
  shuttingDown = true;
  await service?.stop();
}

async function waitForReady(worker: VodWorker, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    void worker.ready.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

export async function nativeVodSocket(signal: AbortSignal) {
  const executable = process.env.LIBRETV_VOD_SERVICE_BIN;
  if (shuttingDown || !executable) throw new Error('点播源服务暂不可用');
  const worker = service ??= new VodWorker(executable);
  await waitForReady(worker, AbortSignal.any([signal, AbortSignal.timeout(5000)]));
  return worker.socket;
}

export function usesNativeCms() {
  return !!process.env.LIBRETV_VOD_SERVICE_BIN;
}

export async function readCmsPage(url: string, mode: Mode, timeoutMs: number, signal: AbortSignal, nativeAllowed = true): Promise<CmsPage> {
  const executable = nativeAllowed && process.env.LIBRETV_VOD_SERVICE_BIN;
  if (!executable) {
    const headers = cmsRequestHeaders();
    const res = await fetchUpstream(url, {
      timeoutMs, signal, headers: mode === 'html' ? { 'User-Agent': headers['User-Agent'] } : headers,
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return { status: res.status };
    }
    try {
      if (mode === 'html') return { status: res.status, body: await res.text() };
      if (mode !== 'catalog') return { status: res.status, body: await res.json() };
      const { readSourceListText } = await import('./source-list-input');
      const raw = await readSourceListText(res);
      try { return { status: res.status, body: JSON.parse(raw) }; }
      catch { return { status: res.status, error: raw.trimStart().startsWith('<') ? '接口返回网页' : '接口返回的 JSON 无效' }; }
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof SyntaxError) return { status: res.status, error: '接口返回的 JSON 无效' };
      throw error;
    }
  }
  if (url.length > 16_384) throw new Error('点播源请求地址过长');
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
  await reserve(requestSignal);
  try {
    if (shuttingDown) throw new Error('点播源服务正在关闭');
    const reply = await (service ??= new VodWorker(executable)).fetch(url, mode, timeoutMs, requestSignal);
    if (reply.timeout) throw new DOMException(reply.error || '点播源请求超时', 'TimeoutError');
    if (!reply.status) throw new Error(reply.error || '点播源服务暂不可用');
    return { ...reply, status: reply.status };
  } finally {
    const next = waiting.values().next().value;
    if (next) { waiting.delete(next); next(); }
    else occupied--;
  }
}

export function cmsPageOk(page: CmsPage) {
  return page.status >= 200 && page.status < 300;
}
