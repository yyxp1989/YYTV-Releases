const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');

const command = /^\{"action":"(hash|append|match|drop)"(?:,"index":(\d{1,10})(?=[,}]))?/;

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
    const match = typeof payload === 'string' && command.exec(payload);
    if (!match || Buffer.byteLength(payload) > 825_000 || /[\r\n]/.test(payload) ||
        this.pending.size >= 24) throw new Error('封面匹配参数无效或队列已满');
    const [, action, key] = match;
    const index = Number(key);
    const task = this.tasks.get(taskId);
    if (taskId !== undefined && !task) throw new Error('封面匹配任务已结束');
    if (action !== 'hash') {
      if (!task || !Number.isInteger(index) || index > 0xffffffff) throw new Error('封面索引参数无效');
      if (action === 'append') task.indexes.add(index);
      else if (action === 'drop') {
        if (!task.indexes.delete(index) || !this.child) return null;
      } else if (!task.indexes.has(index)) throw new Error('封面索引不可用');
    }
    return this.send(this.child || this.start(), payload);
  }

  send(child, payload) {
    clearTimeout(this.idle);
    const id = this.nextId = (this.nextId + 1) >>> 0;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.stop(), 8000);
      this.pending.set(id, { resolve, reject, timer });
      child.stdin.write('{"id":' + id + ',' + payload.slice(1) + '\n', error => {
        if (error && this.child === child) this.stop();
      });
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
