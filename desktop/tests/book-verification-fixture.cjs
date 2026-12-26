'use strict';
// Test-process preload only. Never imported by the App or copied to resources.
const fs = require('node:fs');
const realFetch = global.fetch;
const image = fs.readFileSync(process.env.YYTV_VERIFICATION_FIXTURE_IMAGE);
const blank = fs.readFileSync(process.env.YYTV_VERIFICATION_FIXTURE_BLANK);
const counts = { images: 0, automaticSubmissions: 0, manualSubmissions: 0, verifiedReads: 0, sameOriginRedirectCookies: 0 };
const imageCounts = new Map();
const form = group => `<form action="/${group}/verify"><input name="nonce" value="fixture-csrf"><input name="yzm"><input name="button" value="确认"></form>`;
global.fetch = async (input, options = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url || input.toString());
  if (url.hostname !== 'example.com') return realFetch(input, options);
  const group = url.pathname.split('/')[1] || 'auto', manual = group.startsWith('manual'), headers = new Headers(options.headers), cookies = headers.get('cookie') || '';
  if (url.pathname.endsWith('/captcha')) return new Response('', { status: 302, headers: { Location: `/${group}/image`, 'Set-Cookie': `fixture_sid=${group}; Path=/; HttpOnly; Secure` } });
  if (url.pathname.endsWith('/image')) { counts.images++; imageCounts.set(group, (imageCounts.get(group) || 0) + 1); if (!cookies.includes('fixture_sid=' + group)) return new Response('missing session', { status: 403 }); counts.sameOriginRedirectCookies++; return new Response(manual || group === 'retry' && imageCounts.get(group) === 1 ? blank : image, { headers: { 'Content-Type': 'image/bmp' } }); }
  if (url.pathname.endsWith('/verify')) {
    const values = new URLSearchParams(String(options.body || '')); if (manual) counts.manualSubmissions++; else counts.automaticSubmissions++;
    if (group === 'reject' || values.get('nonce') !== 'fixture-csrf' || !cookies.includes('fixture_sid=' + group) || values.get('yzm') !== (manual ? '4321' : '4827')) return new Response(form(group));
    return new Response('<article class="book"><a href="/'+group+'/detail">山海来信</a><span class="author">林川</span></article>', { headers: { 'Set-Cookie': `fixture_ok=${group}; Path=/; HttpOnly; Secure` } });
  }
  if (!cookies.includes('fixture_ok=' + group)) return new Response(form(group));
  counts.verifiedReads++;
  if (url.pathname.endsWith('/detail')) return new Response('<h1>山海来信</h1><p class="intro">一部自行编写的测试作品</p><a id="toc" href="/'+group+'/toc">目录</a>');
  if (url.pathname.endsWith('/toc')) return new Response('<div class="toc"><a href="/'+group+'/chapter1">第一章 山海</a><a href="/'+group+'/chapter2">第二章 来信</a></div>');
  if (/chapter/.test(url.pathname)) return new Response('<div id="content">' + '这是自行编写的测试正文，验证通过后应能在新请求中继续阅读。'.repeat(30) + '</div>');
  return new Response('<article class="book"><a href="/'+group+'/detail">山海来信</a><span class="author">林川</span></article>');
};
process.on('SIGTERM', () => { fs.writeFileSync(process.env.YYTV_VERIFICATION_FIXTURE_STATS, JSON.stringify(counts)); process.exit(0); });
