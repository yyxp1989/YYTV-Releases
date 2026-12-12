const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');

const dropCommand = /^\{"action":"drop","index":(\d{1,10})\}$/;
const maxSignatureBytes = 2 + 20 * 40;
const maxAppendBytes = 1 + 96 * (1 + 2 * maxSignatureBytes);
const pixelPacketBytes = 8 + 20 * 9 * 8 * 4;

class CoverMatcher {
  constructor(executable, { idleMs = 15_000, stalledMs = 90_000 } = {}) {
    this.executable = executable;
    this.idleMs = idleMs;
    this.stalledMs = stalledMs;
    this.pending = new Map();
    this.tasks = new Map();
    this.nextId = 0;
    this.nextTask = 0;
  }

  beginTask(onTimeout) {
    clearTimeout(this.idle);
    const id = ++this.nextTask;
    const timer = setTimeout(() => {
      this.endTask(id);
      onTimeout(id);
    }, this.stalledMs);
    timer.unref();
    this.tasks.set(id, { timer, indexes: new Set() });
    return id;
  }

  progressTask(id) {
    const task = this.tasks.get(id);
    task?.timer.refresh();
    return !!task;
  }

  endTask(id) {
    const task = this.tasks.get(id);
    if (!task) return;
    clearTimeout(task.timer);
    this.tasks.delete(id);
    const child = this.child;
    if (child) {
      for (const index of task.indexes) {
        this.send(child, JSON.stringify({ action: 'drop', index })).catch(() => {});
      }
    }
    this.armIdle();
  }

  request(payload, taskId) {
    if (this.pending.size >= 24) throw new Error('封面匹配队列已满');
    let action, index, body;
    if (payload instanceof Uint8Array) {
      const code = payload[0];
      const bytes = payload.byteLength - 5;
      if (code === 1 && bytes >= 2 && bytes <= maxAppendBytes) action = 'append';
      else if (code === 2 && bytes >= 42 && bytes <= maxSignatureBytes) action = 'match';
      else if (code === 3 && bytes === pixelPacketBytes) action = 'hashPixels';
      else throw new Error('封面索引数据无效');
      index = new DataView(payload.buffer, payload.byteOffset, payload.byteLength).getUint32(1, true);
      body = Buffer.from(payload.buffer, payload.byteOffset + 5, bytes);
      payload = JSON.stringify({ action, index, bytes });
    } else if (typeof payload === 'string' && payload.length <= 48 && !/[\r\n]/.test(payload)) {
      const drop = dropCommand.exec(payload);
      if (drop) { action = 'drop'; index = Number(drop[1]); }
    }
    if (!action) throw new Error('封面匹配参数无效');
    const task = this.tasks.get(taskId);
    if (taskId !== undefined && !task) throw new Error('封面匹配任务已结束');
    if (action !== 'hashPixels') {
      if (!task || !Number.isInteger(index) || index > 0xffffffff) throw new Error('封面索引参数无效');
      if (action === 'append') task.indexes.add(index);
      else if (action === 'drop') {
        if (!task.indexes.delete(index) || !this.child) return null;
      } else if (!task.indexes.has(index)) throw new Error('封面索引不可用');
    }
    return this.send(this.child || this.start(), payload, body);
  }

  send(child, payload, body) {
    clearTimeout(this.idle);
    const id = this.nextId = (this.nextId + 1) >>> 0;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.stop(), 8000);
      this.pending.set(id, { resolve, reject, timer });
      const onWrite = error => {
        if (error && this.child === child) this.stop();
      };
      if (body) child.stdin.cork();
      child.stdin.write('{"id":' + id + ',' + payload.slice(1) + '\n', onWrite);
      if (body) {
        child.stdin.write(body, onWrite);
        child.stdin.uncork();
      }
    });
  }

  start() {
    const child = spawn(this.executable, [], { stdio: ['pipe', 'pipe', 'ignore'] });
    this.child = child;
    const abort = () => { if (this.child === child) this.stop(); };
    child.on('error', abort);
    child.on('exit', abort);
    child.stdin.on('error', abort);
    const lines = createInterface({ input: child.stdout });
    lines.on('line', line => {
      if (this.child !== child) return;
      let reply;
      try { reply = JSON.parse(line); }
      catch { return this.stop(); }
      const pending = this.pending.get(reply.id);
      if (!pending) return;
      this.pending.delete(reply.id);
      clearTimeout(pending.timer);
      if (reply.error) pending.reject(new Error('本地封面索引请求失败'));
      else pending.resolve(reply.result);
      this.armIdle();
    });
    return child;
  }

  armIdle() {
    if (!this.child || this.pending.size || this.tasks.size) return;
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.stop(), this.idleMs);
    this.idle.unref();
  }

  stop() {
    clearTimeout(this.idle);
    const child = this.child;
    this.child = undefined;
    child?.kill();
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(new Error('本地封面匹配服务已停止'));
    }
    this.pending.clear();
    for (const { indexes } of this.tasks.values()) indexes.clear();
  }

  reset() {
    for (const { timer } of this.tasks.values()) clearTimeout(timer);
    this.tasks.clear();
    this.stop();
  }
}

module.exports = { CoverMatcher };
