#!/usr/bin/env node
'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { LvguoCore } = require('../lvguo-core.cjs');
const { parseCoreEpisodeDirectory } = require('../hongguo/episode-directory.cjs');

async function main() {
  const [id, episode = '1', binary = '.desktop/lvguo-core/yytv-lvguo'] = process.argv.slice(2);
  if (!/^\d{1,30}$/.test(id || '') || !/^[1-9]\d*$/.test(episode)) {
    throw new Error('用法：node desktop/scripts/diagnose-hongguo-source.cjs <短剧 ID> [集数] [Core 可执行文件]');
  }
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-core-diagnose-'));
  const core = new LvguoCore(path.resolve(binary), directory);
  let step = '分集目录';
  try {
    const detail = parseCoreEpisodeDirectory(await core.directoryFor(id), id);
    const target = detail.episodes.find(row => !row.locked && row.vid_index === Number(episode));
    if (!target) throw new Error('该集不存在或不可播放');
    step = '播放准备';
    const media = await core.prepare(target.vid, 'auto', AbortSignal.timeout(8500));
    step = '媒体 Range';
    const response = await core.stream(media, 'GET', 'bytes=0-63', AbortSignal.timeout(5500), () => {});
    const bytes = (await response.arrayBuffer()).byteLength;
    if (response.status !== 206 || !bytes) throw new Error('媒体未返回有效播放分段');
    console.log(JSON.stringify({ ok: true, episodes: detail.total, episode: Number(episode),
      status: response.status, bytes, quality: media.quality, codec: media.codec }, null, 2));
  } catch (error) {
    console.log(JSON.stringify({ ok: false, step, status: error.mediaStatus ?? null }, null, 2));
    process.exitCode = 1;
  } finally {
    const stopped = core.child && once(core.child.process, 'exit');
    await core.stop();
    await stopped;
    await fs.rm(directory, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
