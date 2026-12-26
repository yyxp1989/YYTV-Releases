/**
 * zustand persist 用的节流 localStorage 包装（独立成模块的原因：
 * db.ts 的 importConfig 需要 flush 节流缓冲，而运行时依赖方向是 store → db，
 * db.ts 不能反向 import store，故把两者共用的存储逻辑放在这个无依赖的底层模块）。
 */

import type { StateStorage } from 'zustand/middleware';

/** store 持久化在 localStorage 中的键（store.ts 的 persist name 与 importConfig 共用） */
export const PERSIST_KEY = 'libretv-settings';

// 旧版本曾持久化 H 入口。读旧配置和备份时只去掉该开关，保留其他偏好。
export function withoutSessionSettings(raw: string): string {
  if (!raw.includes('adultPageEnabled')) return raw;
  const snapshot = JSON.parse(raw);
  if (!snapshot?.state || !Object.hasOwn(snapshot.state, 'adultPageEnabled')) return raw;
  delete snapshot.state.adultPageEnabled;
  return JSON.stringify(snapshot);
}

/** 节流窗口：搜索/测活等高频 set 合并为 800ms 一次落盘 */
const THROTTLE_MS = 800;

let timer: ReturnType<typeof setTimeout> | null = null;
let pending: [string, string] | null = null;

function writePending(strict = false): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (!pending) return;
  const [key, value] = pending;
  pending = null;
  try {
    localStorage.setItem(key, value);
  } catch (error) {
    if (strict) { pending = [key, value]; throw error; }
    // 配额不足 / 隐私模式下静默放弃持久化，内存态仍可用
  }
}
function flush(): void { writePending(); }

if (typeof window !== 'undefined') {
  window.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush();
  });
  window.addEventListener('beforeunload', flush);
}

/** 导入配置或升级前必须写入待保存设置，写入失败时中止操作。 */
export function flushPendingPersistStrict(): void { writePending(true); }

/**
 * 节流写入的 localStorage 包装。
 * 搜索会逐源写健康度、测活每 200ms 合并写回，这些都会触发 persist 的整份序列化 + 写盘；
 * 这里把写入合并为 800ms 一次，并在页面隐藏/卸载时立即 flush，确保不丢最后一次修改。
 */
export function createThrottledStorage(): StateStorage {
  return {
    getItem: (name) => {
      try {
        const raw = localStorage.getItem(name);
        if (!raw || name !== PERSIST_KEY) return raw;
        const cleaned = withoutSessionSettings(raw);
        if (cleaned !== raw) {
          try { localStorage.setItem(name, cleaned); } catch { /* 下次正常保存时再移除旧字段。 */ }
        }
        return cleaned;
      } catch {
        return null;
      }
    },
    setItem: (name, value) => {
      pending = [name, value];
      if (!timer) timer = setTimeout(flush, THROTTLE_MS);
    },
    removeItem: (name) => {
      try {
        localStorage.removeItem(name);
      } catch {
        // 忽略
      }
    },
  };
}
