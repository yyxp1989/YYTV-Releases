const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { localFetch } = require('./local-fetch.cjs');

const COVER_ROUTE = '/__yytv/hongguo-cover';
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_CONVERSIONS = 3;
const run = promisify(execFile);

function signedCoverUrl(value) {
  if (typeof value !== 'string' || value.length > 3072) return null;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash
        && /^p[0-9]+-reading-sign\.fqnovelpic\.com$/.test(url.hostname)
        && /^\/novel-pic\/[a-z0-9_.:-]+(?:~[a-z0-9_.:-]+)?\.hei[cf]$/i.test(url.pathname)
        && url.searchParams.has('x-signature') && url.searchParams.has('x-expires')) return url;
  } catch {}
  return null;
}

async function downloadCover(url, fetchCover) {
  const response = await fetchCover(url.href, {
    credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(7000),
  });
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > MAX_BYTES
      || !/^image\/hei[cf](?:$|;)/i.test(response.headers.get('content-type') || '')) {
    await response.body?.cancel();
    throw new Error('红果封面响应无效');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > MAX_BYTES) throw new Error('红果封面文件过大');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

async function convertCover(bytes) {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-hongguo-cover-'));
  try {
    const input = path.join(temporary, 'source.heic');
    const output = path.join(temporary, 'cover.jpg');
    await fs.writeFile(input, bytes);
    await run('/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '86', '-Z', '520', input, '--out', output], {
      timeout: 4000,
    });
    return await fs.readFile(output);
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
}

function createHongguoCoverRoute(origin, { fetchCover = localFetch, decode = convertCover } = {}) {
  const pending = new Map();
  let active = 0;
  const queue = [];
  const dispatch = () => {
    while (active < MAX_CONVERSIONS && queue.length) {
      const { url, resolve, reject } = queue.shift();
      active++;
      void downloadCover(url, fetchCover).then(decode).then(resolve, reject).finally(() => { active--; dispatch(); });
    }
  };
  return async (request, inbound) => {
    if (request.method !== 'GET') return new Response(null, { status: 405 });
    const referrer = request.headers.get('referer') || request.referrer;
    try {
      const page = new URL(referrer);
      if (page.origin !== origin) return new Response(null, { status: 403 });
    } catch { return new Response(null, { status: 403 }); }
    const url = signedCoverUrl(inbound.searchParams.get('url'));
    if (!url) return new Response(null, { status: 400 });
    let job = pending.get(url.href);
    if (!job) {
      if (pending.size >= 80) return new Response(null, { status: 503 });
      job = new Promise((resolve, reject) => { queue.push({ url, resolve, reject }); dispatch(); })
        .finally(() => pending.delete(url.href));
      pending.set(url.href, job);
    }
    try {
      const bytes = await job;
      return new Response(bytes, { headers: {
        'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=1800',
        'Cross-Origin-Resource-Policy': 'same-origin',
      } });
    } catch { return new Response(null, { status: 502 }); }
  };
}

module.exports = { COVER_ROUTE, createHongguoCoverRoute };
