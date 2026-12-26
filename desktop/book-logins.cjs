const crypto = require('node:crypto');
const dns = require('node:dns/promises');
const net = require('node:net');
const blocked = new net.BlockList();
for (const [ip, bits] of [['0.0.0.0',8],['10.0.0.0',8],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.168.0.0',16],['100.64.0.0',10],['192.0.0.0',24],['224.0.0.0',4],['240.0.0.0',4]]) blocked.addSubnet(ip,bits,'ipv4');
for (const [ip,bits] of [['::',96],['::1',128],['fc00::',7],['fe80::',10],['ff00::',8]]) blocked.addSubnet(ip,bits,'ipv6');
function privateIP(value) {
 let ip=value.replace(/^\[|\]$/g,'');
 if(/^::ffff:/i.test(ip)){ const tail=ip.slice(7);if(net.isIPv4(tail))ip=tail;else{const m=/^([\da-f]{1,4}):([\da-f]{1,4})$/i.exec(tail);if(m){const n=(parseInt(m[1],16)*65536+parseInt(m[2],16))>>>0;ip=[n>>>24,n>>>16&255,n>>>8&255,n&255].join('.');}} }
 const type=net.isIP(ip);return !type || blocked.check(ip,type===4?'ipv4':'ipv6');
}
async function publicLoginUrl(raw, lookup=dns.lookup) {
 let u;try{u=new URL(raw);}catch{throw Error('登录地址无效');}
 const host=u.hostname.replace(/^\[|\]$/g,'').toLowerCase();
 if(!['https:','http:'].includes(u.protocol)||u.username||u.password||host==='libretv.localhost'||host==='localhost'||host.endsWith('.localhost')||host.endsWith('.local')||!host.includes('.')&&!net.isIP(host))throw Error('登录只支持公网网站');
 if(net.isIP(host)){if(privateIP(host))throw Error('登录地址不允许访问本机或内网');}
 else{const addresses=await Promise.race([lookup(host,{all:true}),new Promise((_,reject)=>{const t=setTimeout(()=>reject(Error('登录域名查询超时')),5000);t.unref?.();})]);if(!addresses.length||addresses.some(a=>privateIP(a.address)))throw Error('登录地址不允许访问本机或内网');}
 return u;
}
function validateSource(source){if(!source||typeof source!=='object'||typeof source.id!=='string'||!/^(?:comic|book)-source-[a-z0-9]{1,40}$/.test(source.id)||typeof source.bookSourceName!=='string'||typeof source.bookSourceUrl!=='string'||Buffer.byteLength(JSON.stringify(source))>10*1024*1024)throw Error('来源资料无效');}
const redacted = data => ({hasSession:data.hasSession===true,...(Number.isFinite(data.expiresAt)?{expiresAt:data.expiresAt}:{})});
/** Remote login pages have no preload, Node access, app session or renderer IPC. */
class BookLogins {
 constructor({BrowserWindow,session,parent,bridge,checkUrl=publicLoginUrl}){Object.assign(this,{BrowserWindow,session,parent,bridge,checkUrl});this.active=null;this.opening=null;}
 async status(source){validateSource(source);return redacted(await this.bridge('status',source));}
 async clear(source){validateSource(source);await this.cancel(source.id);return redacted(await this.bridge('clear',source));}
 async open(source){
  validateSource(source);
  if(this.active){if(this.active.source.id!==source.id)throw Error('请先关闭当前网站登录窗口');this.active.window.show();this.active.window.focus();return this.active.promise;}
  if(this.opening)throw Error('正在打开网站登录，请稍候');const pending={sourceId:source.id,cancelled:false};this.opening=pending;let temporary;const ensureCurrent=()=>{if(pending.cancelled)throw Error('登录已取消');};
  try{
   const data=await this.bridge('read',source);ensureCurrent();const origin=new URL(data.origin).origin,target=await this.checkUrl(data.loginUrl);ensureCurrent();
   if(target.origin!==origin)throw Error('登录入口必须属于同一来源网站');
   const ses=this.session.fromPartition('yytv-book-login-'+crypto.randomUUID(),{cache:false});temporary=ses;
   ses.setPermissionRequestHandler((_wc,_permission,callback)=>callback(false));ses.setPermissionCheckHandler(()=>false);ses.on('will-download',event=>event.preventDefault());
   const verdicts=new Map();
   ses.webRequest.onBeforeRequest({urls:['<all_urls>']},(details,callback)=>{
    if(!/^https?:/.test(details.url)){callback({cancel:!/^data:|^blob:/.test(details.url)||details.resourceType==='mainFrame'});return;}
    let u;try{u=new URL(details.url);}catch{callback({cancel:true});return;}
    if(details.resourceType==='mainFrame'&&u.origin!==origin){callback({cancel:true});return;}
    const prior=verdicts.get(u.origin);if(prior&&prior.until>Date.now()){callback({cancel:!prior.ok});return;}
    this.checkUrl(u.href).then(()=>{verdicts.set(u.origin,{until:Date.now()+30000,ok:true});callback({cancel:false});},()=>{verdicts.set(u.origin,{until:Date.now()+30000,ok:false});callback({cancel:true});});
   });
   for(const c of data.cookies||[])try{await ses.cookies.set({url:origin+(c.path||'/'),name:c.name,value:c.value,path:c.path,secure:c.secure,httpOnly:c.httpOnly,...(Number.isFinite(c.expirationDate)?{expirationDate:c.expirationDate}:{}),sameSite:c.sameSite});}catch{/* An expired browser cookie can be omitted; never log its value. */}
   ensureCurrent();
   const title='YYTV · 网站登录 · 完成后关闭窗口', win=new this.BrowserWindow({width:1000,height:780,minWidth:700,minHeight:500,parent:this.parent(),title,backgroundColor:'#101010',webPreferences:{session:ses,contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true,allowRunningInsecureContent:false,devTools:false}});
   let resolve;const promise=new Promise(done=>{resolve=done;}),entry={window:win,source,session:ses,origin,promise,resolve,finishing:false};this.active=entry;
   win.webContents.setWindowOpenHandler(()=>({action:'deny'}));win.webContents.on('will-attach-webview',event=>event.preventDefault());
   win.webContents.on('will-navigate',(event,url)=>{try{if(new URL(url).origin!==origin)event.preventDefault();}catch{event.preventDefault();}});
   win.on('page-title-updated',event=>{event.preventDefault();win.setTitle(title);});
   win.on('close',event=>{if(entry.finishing)return;event.preventDefault();void this.finish(entry,true);});
   win.on('closed',()=>{if(!entry.finishing)void this.finish(entry,false);});
   void win.loadURL(target.href).catch(()=>{/* The browser displays its normal load error; closing remains available. */});
   return await promise;
  }catch(error){if(temporary&&!this.active){try{await temporary.clearStorageData();await temporary.clearCache();}catch{}}throw error;}finally{if(this.opening===pending)this.opening=null;}
 }
 async finish(entry,save){
  if(entry.finishing)return;entry.finishing=true;let result={cancelled:true,hasSession:false};
  try{
   if(save){
    const host=new URL(entry.origin).hostname,all=await entry.session.cookies.get({}),cookies=all.filter(c=>{const d=c.domain.replace(/^\./,'');return d===host||!c.hostOnly&&d.includes('.')&&host.endsWith('.'+d);});
    const value=await this.bridge('replace',entry.source,cookies);result={...redacted(value),cancelled:!value.hasSession};
   }
  }catch{result={cancelled:true,hasSession:false,error:'网站会话未能保存，请重新登录'};}
  finally{if(!entry.window.isDestroyed())entry.window.destroy();try{await entry.session.clearStorageData();await entry.session.clearCache();}catch{}if(this.active===entry)this.active=null;entry.resolve(result);}
 }
 async cancel(id){if(id!==undefined&&(typeof id!=='string'||!/^(?:comic|book)-source-[a-z0-9]{1,40}$/.test(id)))throw Error('来源标识无效');if(this.opening&&(!id||this.opening.sourceId===id))this.opening.cancelled=true;const entry=this.active;if(entry&&(!id||entry.source.id===id)){await this.finish(entry,false);await entry.promise;}return{cancelled:true};}
}
module.exports={BookLogins,publicLoginUrl,privateIP,validateSource};
