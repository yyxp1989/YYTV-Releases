const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { isLvguoDenied } = require('./lvguo-core.cjs');

function safeName(s) {
  return Array.from(String(s).normalize('NFC').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim().replace(/^\.+/, '')).slice(0,65).join('') || '短剧';
}
const same = (t,key,index) => t.hongguoInfo?.series_id === key && Number(t.hongguoInfo.vid_index) === index;
async function fileInfo(file) {
  if (!file || !path.isAbsolute(file) || !file.endsWith('.mp4')) return null;
  const stat = await fsp.lstat(file).catch(() => null);
  return stat?.isFile() && stat.size ? { file, size: stat.size } : null;
}

async function mergeEpisodes(binary, tasks, name, job) {
  // Ignore stale tasks left behind when an episode was downloaded again.
  const files = new Map();
  for (const task of tasks) {
    const index = Number(task.hongguoInfo.vid_index);
    if (!Number.isSafeInteger(index) || index < 1 || index > 10000) throw Error('分集编号无效');
    if (!files.has(index) || await fileInfo(task.savePath)) files.set(index, task.savePath);
  }
  const numbers = [...files.keys()].sort((a,b) => a-b);
  const first = numbers[0], last = numbers.at(-1);
  if (numbers.length < 2 || last - first + 1 !== numbers.length) throw Error('请先补齐缺少的分集');
  const inputs = numbers.map(n => files.get(n));
  for (const file of inputs) {
    if (!await fileInfo(file)) throw Error('分集文件缺失，请重新下载');
  }
  const directory = path.dirname(inputs[0]);
  const staging = await fsp.mkdtemp(path.join(directory, '.yytv-merge-'));
  const output = path.join(staging, 'merged.mp4');
  try {
    job.controller.signal.throwIfAborted();
    await new Promise((resolve, reject) => {
      const child = spawn(binary, ['--merge'], { signal:job.controller.signal, stdio:['pipe','pipe','pipe'] });
      let message = '';
      child.on('error', () => { message = '合并进程已停止'; });
      child.stdin.on('error', () => { message = '合并进程无法读取任务'; });
      child.stderr.on('data', bytes => {
        if (/不一致|不兼容/.test(bytes.toString())) message = '分集的编码、画质或音频参数不一致，无法无损合并';
      });
      createInterface({ input:child.stdout }).on('line', line => {
        try {
          const { done, total } = JSON.parse(line);
          if (total === numbers.length && Number.isInteger(done)) job.progress = Math.min(99, Math.floor(done * 100 / total));
        } catch { /* Only the exit status and output file determine success. */ }
      });
      child.once('close', code => code === 0 ? resolve() : reject(Error(message || '合并失败，请检查分集文件和磁盘空间')));
      child.stdin.end(JSON.stringify([inputs, output]));
    });
    if (!await fileInfo(output)) throw Error('未生成有效视频');
    job.controller.signal.throwIfAborted();
    const stem = safeName(name) + ' 第' + first + '-' + last + '集';
    for (let n = 1; n <= 100; n++) {
      const target = path.join(directory, stem + (n === 1 ? '' : ' (' + n + ')') + '.mp4');
      try {
        // Publish without overwriting an existing movie, including on non-APFS volumes.
        try { await fsp.link(output, target); }
        catch (error) {
          if (!['ENOTSUP','EPERM','ENOSYS','EOPNOTSUPP'].includes(error.code)) throw error;
          await fsp.copyFile(output, target, fs.constants.COPYFILE_EXCL);
        }
        return target;
      } catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    throw Error('合并文件名已被占用');
  } finally {
    await fsp.unlink(output).catch(() => {});
    await fsp.rmdir(staging).catch(() => {});
  }
}

class ShortDownloads {
  merges = new Map();

  get merging() {
    return [...this.merges.values()].some(job => job.running);
  }

  mergeState(key) {
    const job = this.merges.get(key);
    if (!job) return undefined;
    return { progress:job.progress, error:job.error, filename:job.file && path.basename(job.file) };
  }

  async merge(key, reveal) {
    const prior = this.merges.get(key);
    if (reveal) {
      if (!await fileInfo(prior?.file)) throw Error('未找到合并文件');
      this.electron.shell.showItemInFolder(prior.file);
      return { success:true };
    }
    if (this.closed || this.merging) throw Error('已有合并任务');
    const tasks = this.store.data.tasks.filter(t => t.hongguoInfo?.series_id === key && t.status === 'completed');
    if (tasks.length < 2) throw Error('至少需要两集');
    if (this.store.data.tasks.some(t => t.hongguoInfo?.series_id === key &&
        (this.jobs.has(t.id) || ['pending','downloading'].includes(t.status)))) throw Error('请等待分集下载完成');
    const job = { progress:0, controller:new AbortController(), running:true };
    this.merges.set(key, job);
    job.promise = mergeEpisodes(this.host.lvguo.binary, tasks, tasks[0].hongguoInfo.series_title, job)
      .then(file => { job.file = file; job.progress = 100; })
      .catch(error => { job.error = error.code ? '合并失败，请检查目录权限与剩余空间' : error.message; })
      .finally(() => { job.running = false; });
    return { success:true };
  }

  jobs = new Map();
  stopping = new Set();
  constructor(host, electron) {
    this.host = host;
    this.store = host.store;
    this.electron = electron;
    const channels = {
      'get-download-tasks': () => this.store.data.tasks.map(t => this.jobs.has(t.id)
        ? { ...t, progress: this.jobs.get(t.id).progress, status:'downloading' } : t),
      'yytv-download-prefs': patch => this.preferences(patch),
      'yytv-download-episodes': (key, indices) => this.enqueue(key, indices),
      'merge-downloads': key => this.merge(key, false),
      'reveal-merged': key => this.merge(key, true),
      'stop-download': id => this.action(id,'stop'),
      'retry-task': id => this.action(id,'retry'),
      'open-folder': id => this.action(id,'reveal'),
      'yytv-cache-access': clear => this.cache(clear),
    };
    for (const [name,handler] of Object.entries(channels)) host.services.set(name, async (...args) => {
      await this.store.ready();
      return handler(...args);
    });
  }
  async preferences(patch) {
    if (patch) {
      if (patch.root != null && !path.isAbsolute(patch.root)) throw Error('请选择有效的目录');
      if (patch.name_format != null && (!patch.name_format.trim() || patch.name_format.length > 80 ||
          /[\\/:*?"<>|\x00-\x1f]/.test(patch.name_format))) throw Error('文件名格式无效');
      await this.store.change('data', data => { data.settings = { ...data.settings, ...patch }; });
    }
    const { root, name_format } = this.store.data.settings;
    return { root: root || path.join(this.electron.app.getPath('downloads'),'YYTV'), nameFormat: name_format || '剧名 集数' };
  }
  async local(key, index, exactQuality) {
    const task = this.store.data.tasks.find(t => same(t,key,index) && t.status === 'completed' && fs.existsSync(t.savePath));
    const local = await fileInfo(task?.savePath);
    if (local) return local;
    const stem = key + '_' + String(index).padStart(3,'0');
    for (const suffix of exactQuality ? ['_' + exactQuality] : ['_1080p','_720p','']) {
      const cached = await fileInfo(path.join(this.host.data,'compat-cache',stem + suffix + '.mp4'));
      if (cached) return { ...cached, cached:true, quality:suffix.slice(1) || 'auto' };
    }
    return null;
  }
  async enqueue(key, indices) {
    const row = this.store.series(key);
    if (!row) throw Error('请先读取分集');
    const { root, nameFormat } = await this.preferences();
    const suffix = createHash('sha256').update(key).digest('hex').slice(0,12);
    const dir = path.join(root, '红果短剧', safeName(row.series_title) + '-' + suffix);
    const selected = indices && new Set(indices);
    const count = await this.store.change('data', data => {
      const tasks = [...data.tasks];
      const paths = new Set(tasks.map(t => t.savePath));
      for (const ep of row.episodes) {
        const index = ep.vid_index;
        if (ep.locked || (selected && !selected.has(index)) || tasks.some(t => same(t,key,index) &&
            (['downloading','pending'].includes(t.status) || (t.status === 'completed' && fs.existsSync(t.savePath))))) continue;
        const num = String(index).padStart(3,'0');
        const title = safeName(nameFormat.replace(/剧名|集数|标题/g, token => ({剧名:row.series_title,集数:num,标题:ep.title})[token]));
        let file = path.join(dir,title + '.mp4');
        if (paths.has(file)) file = path.join(dir,title + '-' + num + '.mp4');
        if (fs.existsSync(file)) continue;
        paths.add(file);
        tasks.push({ id:randomUUID(), title:('《' + row.series_title + '》第' + num + '集 ' + (ep.title || '')).trim(), filename:path.basename(file), savePath:file, status:'pending', progress:0,
          downloadQuality:data.settings.download_quality || 'auto', hongguoInfo:{ series_id:key, series_title:row.series_title,
            vid_index:index, vid:ep.vid, ep_title:ep.title } });
      }
      const added = tasks.length - data.tasks.length;
      data.tasks = tasks;
      return added;
    });
    this.pump();
    return count;
  }
  update(id, patch) {
    return this.store.change('data', data => {
      data.tasks = data.tasks.map(t => t.id === id ? { ...t, ...patch } : t);
    });
  }
  async action(id, action) {
    const task = this.store.data.tasks.find(t => t.id === id);
    if (!task?.hongguoInfo) throw Error('下载任务不存在');
    if (action === 'reveal') {
      if (!await fileInfo(task.savePath)) throw Error('未找到下载文件');
      this.electron.shell.showItemInFolder(task.savePath);
    } else if (action === 'stop' && ['pending','downloading'].includes(task.status)) {
      // A pending task can become runnable while its stop is waiting for disk.
      this.stopping.add(id);
      try {
        const job = this.jobs.get(id);
        if (job) {
          job.controller.abort();
          // The worker owns the final status once the completed file is linked.
          await job.promise;
        } else await this.update(id,{status:'stopped'});
      } finally {
        this.stopping.delete(id);
        this.pump();
      }
    } else if (action === 'retry' && ['failed','stopped'].includes(task.status)) {
      await this.jobs.get(id)?.promise;
      await this.update(id,{status:'pending', error:''});
      this.pump();
    }
    return { success:true };
  }
  pump() {
    if (this.closed || !this.store.data) return;
    const { tasks, settings } = this.store.data;
    const limit = Math.max(1,Math.min(Number(settings.max_concurrent) || 3,5));
    for (const task of tasks) {
      if (this.jobs.size >= limit) break;
      if (!task.hongguoInfo || this.stopping.has(task.id) || this.jobs.has(task.id) || !['pending','downloading'].includes(task.status)) continue;
      const job = { controller:new AbortController(), progress:0 };
      this.jobs.set(task.id,job);
      job.promise = this.run(task,job).catch(() => { this.closed = true; this.host.log('短剧下载任务存储失败'); })
        .finally(() => { this.jobs.delete(task.id); this.pump(); });
    }
  }
  async run(task,job) {
    const { signal } = job.controller;
    const dest = task.savePath;
    const part = dest + '.' + task.id + '.part';
    try {
      if (!path.isAbsolute(dest) || !dest.endsWith('.mp4') || !/^[\w-]+$/.test(task.id)) throw Error('下载路径无效');
      await this.update(task.id,{status:'downloading', error:''});
      await fsp.mkdir(path.dirname(dest),{recursive:true});
      if (await fileInfo(dest)) throw Error('目标文件已存在');
      const quality = ['720p','1080p'].includes(task.downloadQuality) ? task.downloadQuality : 'auto';
      let { partialSize, partialQuality } = task;
      for (let retry = 0; retry < 2; retry++) {
        signal.throwIfAborted();
        try {
          const entry = await this.host.lvguo.prepare(task.hongguoInfo.vid, quality, signal,
            {fresh:retry > 0,prefetch:true,exact720:quality === '720p',exact1080:quality === '1080p'});
          if (!entry || (quality !== 'auto' && quality !== entry.quality)) throw Error('未取得所选画质');
          const prior = await fsp.lstat(part).catch(e => { if (e.code !== 'ENOENT') throw e; });
          if (prior && !prior.isFile()) throw Error('无效的临时文件');
          const resume = prior && prior.size < entry.size && partialSize === entry.size && partialQuality === entry.quality;
          let offset = resume ? prior.size : 0;
          partialSize = entry.size;
          partialQuality = entry.quality;
          if (!resume && prior) await fsp.unlink(part);
          await this.update(task.id, { partialSize, partialQuality });
          const {data, status, headers} = await this.host.lvguo.downloadStream(entry, {
            signal, headers: offset ? { Range: 'bytes=' + offset + '-' } : {},
          });
          if (status !== 200 && status !== 206) {
            data.destroy(); throw Error('下载响应异常');
          }
          if (status === 200) offset = 0;
          if (status === 206 && !headers['content-range']?.startsWith('bytes ' + offset + '-')) {
            data.destroy(); throw Error('续传位置不匹配');
          }
          let bytes = offset;
          data.on('data', chunk => { bytes += chunk.length; job.progress = Math.min(99,Math.floor(bytes * 100 / entry.size)); });
          const flags = fs.constants.O_NOFOLLOW | fs.constants.O_CREAT | fs.constants.O_WRONLY |
            (offset ? fs.constants.O_APPEND : fs.constants.O_TRUNC);
          await pipeline(data,fs.createWriteStream(part,{ flags,mode:0o600 }),{ signal });
          if ((await fsp.stat(part)).size !== entry.size) throw Error('短剧下载不完整');
          signal.throwIfAborted();
          await fsp.link(part,dest);
          await fsp.unlink(part).catch(() => this.host.log('短剧下载临时文件未能清理'));
          break;
        } catch(error) {
          if (retry || signal.aborted || isLvguoDenied(error)) throw error;
        }
      }
      await this.update(task.id,{status:'completed',progress:100,endTime:Date.now()});
    } catch {
      await this.update(task.id,{status:signal.aborted ? this.closed ? 'pending' : 'stopped' : 'failed',
        progress:job.progress,error:signal.aborted ? '' : '下载未完成，请检查存储空间和网络后重试'});
    }
  }
  async cache(clear) {
    if (clear) this.host.player.warm.clear();
    const names = new Map(this.store.data.series.map(s => [s.series_id,s.series_title]));
    return { online:await this.host.player.cache.summary(clear,names), compatNames:[...names],compatBusy:false };
  }
  async close() {
    this.closed = true;
    for (const job of this.merges.values()) if (job.running) job.controller.abort();
    for (const job of this.jobs.values()) job.controller.abort();
    await Promise.allSettled([...this.jobs.values(), ...this.merges.values()].map(job => job.promise));
  }
}
module.exports = { ShortDownloads };
