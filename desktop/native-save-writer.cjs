const { spawn } = require('node:child_process');

class NativeSaveWriter {
  constructor(executable, args, fd, operation) {
    this.diagnostics = '';
    this.operation = operation;
    this.child = spawn(executable, args, { detached: true, stdio: ['pipe', 'ignore', 'pipe', fd] });
    this.child.stdin.on('error', () => {});
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', chunk => { this.diagnostics = (this.diagnostics + chunk).slice(-1024); });
    this.result = new Promise(resolve => {
      this.child.once('error', error => resolve(error.message));
      this.child.once('close', code => resolve(code === 0 ? '' : this.diagnostics.trim() || `${operation}进程已退出`));
    });
  }

  async write(data) {
    const written = new Promise(resolve => this.child.stdin.write(data, error => {
      resolve(error ? this.result.then(diagnostics => diagnostics || error.message) : '');
    }));
    await this.wait(written);
  }

  async finish() {
    this.child.stdin.end();
    await this.wait(this.result);
  }

  async wait(operation) {
    let timeout;
    try {
      const error = await Promise.race([operation, new Promise(resolve => {
        timeout = setTimeout(() => resolve(`${this.operation}处理超时`), 30_000);
      })]);
      if (error) throw new Error(error);
    } finally {
      clearTimeout(timeout);
    }
  }

  async abort() {
    if (this.child.pid && this.child.exitCode === null && this.child.signalCode === null) {
      try { process.kill(-this.child.pid, 'SIGKILL'); }
      catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
    await this.result;
  }
}

module.exports = { NativeSaveWriter };
