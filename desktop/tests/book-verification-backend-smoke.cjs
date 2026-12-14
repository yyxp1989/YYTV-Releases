'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const crypto = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '../..');
const executable = path.resolve(process.env.YYTV_TEST_APP || path.join(root, 'dist/mac-arm64/YYTV.app/Contents/MacOS/YYTV'));
const resources = path.resolve(path.dirname(executable), '../Resources');
const output = path.resolve(process.env.YYTV_TEST_OUTPUT || path.join(root, 'test-results/book-verification-backend'));
let child, closed, profile, server, origin, cookie;
const report = { checks: [], passed: false };
const pass = label => { report.checks.push(label); console.log('PASS ' + label); };

async function extractServer() {
  const buildId = (await fs.readFile(path.join(resources, 'server-build-id'), 'utf8')).trim();
  assert.ok(buildId, 'The selected App is missing its server build ID');
  server = path.join(profile, 'server');
  await fs.mkdir(server);
  execFileSync('/usr/bin/tar', ['-xzf', path.join(resources, 'server.tar.gz'), '-C', server]);
  const idFile = path.join(server, buildId.startsWith('node-') ? 'BUILD_ID' : '.next/BUILD_ID');
  const extractedId = (await fs.readFile(idFile, 'utf8')).trim();
  assert.equal(extractedId, buildId, 'Service archive does not match the selected App');
  report.app = executable;
  report.serverBuildId = buildId;
  console.log('Server build ID:', buildId);
}

const source=group=>({bookSourceName:'验证码验收 '+group,bookSourceUrl:'https://example.com/'+group+'/',searchUrl:`/${group}/search?q={{key}}`,ruleSearch:{bookList:'.book',name:'a@text',author:'.author@text',bookUrl:'a@href'},ruleBookInfo:{intro:'.intro@text',tocUrl:'#toc@href'},ruleToc:{chapterList:'.toc a',chapterName:'text',chapterUrl:'href'},ruleContent:{content:'#content@text'},imageVerification:{kind:'form',imageUrl:`/${group}/captcha`,field:'yzm',length:4,characters:'0123456789'}});
async function start() {
  const port = await new Promise((resolve, reject) => {
    const socket = net.createServer();
    socket.on('error', reject);
    socket.listen(0, '127.0.0.1', () => {
      const { port } = socket.address();
      socket.close(error => error ? reject(error) : resolve(port));
    });
  });
  origin = 'http://127.0.0.1:' + port;
  const password = crypto.randomBytes(24).toString('hex');
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    HOSTNAME: '127.0.0.1',
    PORT: String(port),
    PASSWORD: password,
    COOKIE_SECURE: 'false',
    LIBRETV_METADATA_DIR: path.join(profile, 'Metadata'),
    LIBRETV_BOOK_OCR_DIR: path.join(server, 'book-ocr'),
    YYTV_VERIFICATION_FIXTURE_IMAGE: path.join(profile, 'code.bmp'),
    YYTV_VERIFICATION_FIXTURE_BLANK: path.join(profile, 'blank.bmp'),
    YYTV_VERIFICATION_FIXTURE_STATS: path.join(profile, 'stats.json'),
  };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'NODE_PATH']) delete env[key];
  child = spawn(process.execPath, ['--require', path.join(__dirname, 'book-verification-fixture.cjs'), path.join(server, 'server.js')], {
    cwd: server, env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  closed = new Promise(resolve => child.once('close', resolve));
  let logs = '', spawnError, ready = false;
  child.once('error', error => { spawnError = error; });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { logs = (logs + chunk).slice(-4000); });
  for (let i = 0; i < 160; i++) {
    if (spawnError) throw spawnError;
    if (child.exitCode !== null) break;
    const status = await fetch(origin + '/api/status', { signal: AbortSignal.timeout(500) }).catch(() => null);
    if (status?.ok) { ready = true; break; }
    await delay(100);
  }
  assert.ok(ready, 'Fixture server is not ready: ' + logs);
  const auth = await fetch(origin + '/api/auth', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }),
  });
  assert.ok(auth.ok);
  cookie = auth.headers.getSetCookie().find(value => value.startsWith('ltv_session=')).split(';')[0];
}

async function stop() {
  if (!child) return;
  child.kill('SIGTERM');
  await closed;
  child = null;
}
async function call(route,body){const response=await fetch(origin+route,{method:'POST',headers:{'Content-Type':'application/json',Cookie:cookie,Origin:origin},body:JSON.stringify(body)});return {status:response.status,data:await response.json()};}
async function book(s,action,data={}){return call('/api/books',{source:s,action,keyword:'山海来信',...data});}
(async()=>{await fs.mkdir(output,{recursive:true});profile=await fs.mkdtemp(path.join(os.tmpdir(),'yytv-verification-packaged-'));
 await extractServer();
 const sharp=require('sharp');async function bmp(png,name){const {data,info}=await sharp(png).removeAlpha().raw().toBuffer({resolveWithObject:true}),stride=Math.ceil(info.width*3/4)*4,b=Buffer.alloc(54+stride*info.height);b.write('BM');b.writeUInt32LE(b.length,2);b.writeUInt32LE(54,10);b.writeUInt32LE(40,14);b.writeInt32LE(info.width,18);b.writeInt32LE(info.height,22);b.writeUInt16LE(1,26);b.writeUInt16LE(24,28);for(let y=0;y<info.height;y++)for(let x=0;x<info.width;x++){const a=(y*info.width+x)*3,o=54+(info.height-1-y)*stride+x*3;b[o]=data[a+2];b[o+1]=data[a+1];b[o+2]=data[a];}await fs.writeFile(path.join(profile,name),b);}
 const png=await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="130" height="42"><rect width="130" height="42" fill="white"/><text x="10" y="32" font-family="Arial" font-weight="bold" font-size="29">4827</text></svg>')).png().toBuffer();await bmp(png,'code.bmp');await bmp(await sharp({create:{width:100,height:25,channels:3,background:'#fff'}}).png().toBuffer(),'blank.bmp');
 await start();const auto=source('auto'),manual=source('manual');let r=await book(auto,'search');assert.equal(r.status,200,JSON.stringify(r.data));assert.equal(r.data.result[0].name,'山海来信');pass('Packaged server loads native OCR/models, decodes BMP and automatically submits accepted CAPTCHA');
 let b=r.data.result[0];r=await book(source('retry'),'search');assert.equal(r.status,200,JSON.stringify(r.data));assert.equal(r.data.result[0].name,'山海来信');
 let diagnostics=JSON.parse(await fs.readFile(path.join(profile,'Metadata/books/verification/diagnostics-v1.json'),'utf8'));assert.ok(diagnostics.sources.some(s=>s.last.outcome==='accepted'&&s.last.attempts===2&&s.last.submissions===1&&s.outcomes.unrecognized===1));pass('Real model retries a fresh image after an unreadable first BMP, then passes server verification without manual input');
 r=await book(source('reject'),'search');assert.equal(r.status,409);assert.deepEqual(r.data.challenge.automatic,{reason:'rejected',attempts:2});pass('Server rejection is distinguished from model recognition failure with a bounded two-submit fallback');
 r=await book(auto,'detail',{book:b});assert.equal(r.status,200);b=r.data.result;r=await book(auto,'chapters',{book:b});assert.equal(r.data.result.length,2);r=await book(auto,'content',{book:b,chapter:r.data.result[0]});assert.ok(r.data.result.length>200);pass('Fresh API actions retain verification through search, detail, TOC and content');
 r=await book(manual,'search');assert.equal(r.status,409);const challenge=r.data.challenge;assert.ok(challenge.image.startsWith('data:image/png;base64,'));assert.ok(!JSON.stringify(challenge).includes('fixture-csrf'));assert.deepEqual(challenge.automatic,{reason:'unrecognized',attempts:2});pass('Different source stays isolated and low-quality OCR returns a safe manual challenge after both images fail');
 r=await call('/api/books/verification',{id:challenge.id,answer:'4321'});assert.equal(r.status,200);assert.equal(r.data.verified,true);r=await book(manual,'search');assert.equal(r.status,200);pass('Manual submission verifies same session and the original search can continue');
 r=await book(source('auto-probe'),'probe');assert.equal(r.status,200);assert.ok(r.data.result.steps.some(s=>s.stage==='content'&&s.status==='ok'));assert.equal(r.data.result.verification,undefined);pass('Source probing uses real automatic CAPTCHA submission and continues through actual text');
 const probeManual=source('manual-probe');r=await book(probeManual,'probe');assert.equal(r.status,200);assert.equal(r.data.result.status,'access');assert.ok(r.data.result.verification?.expiresAt>Date.now());const pending=r.data.challenge;assert.ok(pending?.image.startsWith('data:image/png;base64,'));assert.ok(!JSON.stringify(r.data.result).includes('base64'));
 r=await book(probeManual,'probe');assert.equal(r.status,200);assert.equal(r.data.challenge.id,pending.id);assert.equal(r.data.result.steps[0].code,'verification');assert.deepEqual(r.data.result.verification.automatic,{reason:'unrecognized',attempts:2});assert.ok(r.data.result.steps[0].message.includes('未能识别出有效验证码'));pass('Repeated pending probes return structured waiting health with the actual failure reason rather than 409 or a stale failure');
 r=await call('/api/books/verification',{id:pending.id,answer:'4321'});assert.equal(r.data.verified,true);r=await book(probeManual,'probe');assert.equal(r.status,200);assert.equal(r.data.result.verification,undefined);assert.ok(r.data.result.steps.some(s=>s.stage==='content'&&s.status==='ok'));pass('A verified reprobe clears waiting state only after readable content succeeds');
 const compatible=source('auto-compatible');compatible.searchUrl='/auto-compatible/search,{method:"POST",charset:"gbk",body:"keyword={{key}}"}\n@js:java.put("key",key);result';compatible.ruleSearch.bookList='.book\n<js>result.toArray().filter(x=>x.text().includes(java.get("key")))</js>';compatible.ruleBookInfo.init='<js>cache.put("detail-checked",true,60);result</js>';compatible.ruleToc.chapterList='<js>if(!cache.get("detail-checked"))throw new Error("source cache missing");result</js>.toc a';
 r=await book(compatible,'search');assert.equal(r.status,200,JSON.stringify(r.data));b=r.data.result[0];assert.equal(b.name,'山海来信');r=await book(compatible,'detail',{book:b});assert.equal(r.status,200);b=r.data.result;r=await book(compatible,'chapters',{book:b});assert.equal(r.status,200,JSON.stringify(r.data));assert.equal(r.data.result.length,2);r=await book(compatible,'content',{book:b,chapter:r.data.result[0]});assert.ok(r.data.result.length>200);pass('Compiled App backend runs URL post-scripts, DOM list helpers and source cache through search, detail, TOC and body');
 diagnostics=JSON.parse(await fs.readFile(path.join(profile,'Metadata/books/verification/diagnostics-v1.json'),'utf8'));assert.ok(diagnostics.sources.some(s=>s.outcomes.rejected===2));assert.ok(diagnostics.sources.some(s=>s.outcomes.unrecognized===2));assert.ok(!JSON.stringify(diagnostics).includes('data:image'));assert.equal((await fs.stat(path.join(profile,'Metadata/books/verification/diagnostics-v1.json'))).mode&0o777,0o600);pass('Packaged backend persists bounded per-rule diagnostic counts without CAPTCHA images, answers or cookies');
 await stop();const stats=JSON.parse(await fs.readFile(path.join(profile,'stats.json'),'utf8'));assert.ok(stats.automaticSubmissions>=1);assert.ok(stats.sameOriginRedirectCookies>=2);report.fixtureStats=stats;
 const files=await fs.readdir(path.join(profile,'Metadata/books/verification'));for(const file of files.filter(x=>x.endsWith('.json'))){const text=await fs.readFile(path.join(profile,'Metadata/books/verification',file),'utf8');assert.ok(!text.includes('fixture_sid')&&!text.includes('fixture_ok'));}pass('Persisted cookies are encrypted rather than copied into source JSON');
 await start();r=await book(auto,'search');assert.equal(r.status,200);await stop();const fresh=JSON.parse(await fs.readFile(path.join(profile,'stats.json'),'utf8'));assert.equal(fresh.images,0);pass('Restart reuses valid encrypted session without requesting another CAPTCHA');report.passed=true;
})().catch(error=>{report.error=error.stack;process.exitCode=1;console.error(error.message);}).finally(async()=>{await stop();if(profile)await fs.rm(profile,{recursive:true,force:true});await fs.writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));});
