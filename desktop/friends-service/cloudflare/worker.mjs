import { DAY, MINUTE, bad, cleanupIfDue, fail, limit, missing, reader, write } from './db.mjs';
import { begin, confirm, identity, login, manage, recover, renew, requireSetup, session } from './auth.mjs';
import { circle, friend, home } from './social.mjs';
import { achievement } from './achievements.mjs';
import { content, rank, status } from './content.mjs';
import temporarySql from '../src/temporary-identity.sql';
import mailPage from '../src/mail.html';
import mailScript from '../src/mail.js';
import mailStyles from '../src/mail.css';

const headers = {
  'cache-control':'private, no-store',
  'referrer-policy':'no-referrer',
  'x-content-type-options':'nosniff',
  'content-security-policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};
const profileActions = new Set(['presence','profile','profile-update','devices','device-remove','logout']);
const lookupActions = new Set(['friend-request','friend-lookup','circle-preview','circle-join']);
const contentActions = new Set(['share-index','share-edit','share-remove','feed','share','finished','finished-auto','recent-read','thread','note','note-delete','read','react','finished-remove']);
const sharingActions = new Set(['share','share-edit','finished','finished-auto']);
const interactionActions = new Set(['note','react']);

async function boundedJson(request) {
  if (request.headers.get('content-type')?.split(';',1)[0].trim().toLowerCase() !== 'application/json') fail(415,'请提交 JSON');
  if (!request.body || Number(request.headers.get('content-length')) > 32*1024) fail(413,'请求内容过长');
  const stream = request.body.getReader();
  const body = new Uint8Array(32*1024);
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await stream.read();
      if (done) break;
      if (length + value.length > body.length) fail(413,'请求内容过长');
      body.set(value,length);
      length += value.length;
    }
  } finally { await stream.cancel().catch(()=>{}); }
  let input;
  try { input = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body.subarray(0,length))); }
  catch { bad('请求格式无效'); }
  if (!input || typeof input !== 'object' || Array.isArray(input)) bad('请求格式无效');
  return input;
}

async function rpc(context, action, input) {
  const { db, token, ip, runtime } = context;
  switch (action) {
    case 'identity': return identity(context,input);
    case 'account-register': return identity(context,input,true);
    case 'password-login': return login(context,input);
    case 'account-begin': return begin(context,input);
    case 'account-recover': return recover(context,input);
    case 'account-confirm': return confirm(context,input,'bind');
    case 'account-reset': return confirm(context,input,'reset');
  }
  if (lookupActions.has(action)) {
    const me = await session(reader(db),token);
    requireSetup(me);
    await limit(db,action,me.id,24);
    await limit(db,action+'-ip',ip,90);
  }
  const sharing = sharingActions.has(action);
  if (sharing || interactionActions.has(action)) {
    const me = await session(reader(db),token);
    requireSetup(me);
    await limit(db,sharing ? 'social-sharing' : 'social-interaction',me.id,sharing ? 60 : 120,MINUTE);
  }
  return write(db, async tx=>{
    const me = await session(tx,token);
    if (action === 'retire-temporary') {
      if (!await tx.first(temporarySql,me.id)) return { retired:false };
      tx.run('DELETE FROM scopes WHERE id=?',me.id);
      tx.run('DELETE FROM accounts WHERE id=? AND email IS NULL AND password IS NULL',me.id);
      return { retired:true };
    }
    if (action === 'status') {
      if (me.seen <= Date.now() - DAY) runtime.waitUntil(renew(db,me).catch(()=>{}));
      return status(tx,me,input.includeBooks);
    }
    if (profileActions.has(action)) return manage(tx,me,action,input);
    if (action === 'home') return home(tx,me.id);
    requireSetup(me);
    if (action.startsWith('achievement-')) return achievement(tx,me.id,action,input);
    if (action.startsWith('friend-')) return friend(tx,me.id,action,input);
    if (action.startsWith('circle-')) return circle(tx,me.id,action,input,rank);
    if (contentActions.has(action)) return content(tx,me.id,action,input);
    missing();
  });
}

function asset(body, type) { return new Response(body,{headers:{...headers,'content-type':type}}); }

let nextCleanup = 0;
function queueCleanup(db, runtime) {
  const now = Date.now();
  if (now < nextCleanup) return;
  // Suppress concurrent checks and back off briefly if D1 is unavailable.
  nextCleanup = now + MINUTE;
  runtime.waitUntil(cleanupIfDue(db, now).then(next => {
    nextCleanup = next;
  }).catch(() => console.warn('Friends cleanup failed')));
}

const worker = {
  async fetch(request, env, runtime) {
    const url = new URL(request.url);
    const origin = env.PUBLIC_ORIGIN?.replace(/\/$/,'');
    const source = request.headers.get('origin');
    try {
      if (url.origin !== origin || (source && source !== origin)) deniedRequest();
      if (request.method === 'GET') {
        if (url.pathname === '/healthz') {
          await reader(env.DB).first('SELECT revision FROM write_revision WHERE id=1');
          return Response.json({ ok:true,service:'YYTV 好友',stage:'staging' },{ headers });
        }
        if (url.pathname === '/mail/confirm' || url.pathname === '/mail/reset') return asset(mailPage,'text/html; charset=utf-8');
        if (url.pathname === '/mail/app.css') return asset(mailStyles,'text/css; charset=utf-8');
        if (url.pathname === '/mail/app.js') return asset(mailScript,'text/javascript; charset=utf-8');
      }
      const match = /^\/v1\/([a-z-]+)$/.exec(url.pathname);
      if (!match || request.method !== 'POST') missing();
      const authorization = request.headers.get('authorization') || '';
      const context = { env, runtime, origin, db:env.DB, ip:request.headers.get('cf-connecting-ip') || 'unknown',
        token: authorization.startsWith('Bearer ') ? authorization.slice(7) : '' };
      const data = await rpc(context, match[1], await boundedJson(request));
      queueCleanup(env.DB, runtime);
      return Response.json(data,{ headers });
    } catch (error) {
      const safe = Number.isInteger(error.status) && error.status >= 400 && error.status < 600;
      return Response.json({error:safe ? error.message : '网络或服务连接异常，请稍后再试或联系开发者'}, {status:safe?error.status:500,headers});
    }
  },
};

function deniedRequest() { fail(403,'请从 YYTV 打开'); }

export default worker;
