'use strict';
const {_electron,expect}=require('@playwright/test');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const root=process.cwd(),output=path.join(root,'test-results/book-verification-ui');let app,profile,page;
const report={checks:[],errors:[],passed:false},pass=text=>{report.checks.push(text);console.log('PASS '+text);};
(async()=>{
 await fs.mkdir(output,{recursive:true});profile=await fs.mkdtemp(path.join(os.tmpdir(),'yytv-verification-ui-'));const env={...process.env,LIBRETV_DESKTOP_DATA_DIR:profile};for(const key of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','LIBRETV_DESKTOP_APP_DATA_DIR'])delete env[key];
 app=await _electron.launch({executablePath:process.env.YYTV_TEST_APP || path.join(root,'dist/mac-arm64/YYTV.app/Contents/MacOS/YYTV'),env,timeout:60000});page=await app.firstWindow();page.on('pageerror',e=>report.errors.push(e.message));await page.waitForURL('https://libretv.localhost/**',{timeout:60000});await page.waitForFunction(async()=>(await fetch('/api/status').then(r=>r.json())).verified);
 const png=await require('sharp')({create:{width:100,height:25,channels:3,background:'#fff'}}).png().toBuffer(),image='data:image/png;base64,'+png.toString('base64');
 await page.addInitScript(({image})=>{
  const original=window.fetch.bind(window);window.__verificationFixture={verified:false,otherRead:false,cancelled:false};
  window.fetch=async(input,init)=>{
   const state=window.__verificationFixture;
   if(String(input)==='/api/books/verification'){
    const body=JSON.parse(init.body);if(body.cancel){state.cancelled=true;return Response.json({cancelled:true});}
    if(body.answer!=='4321')return Response.json({error:'验证失败'},{status:400});
    state.verified=true;return Response.json({verified:true,sourceId:'manual'});
   }
   if(String(input)!=='/api/books')return original(input,init);
   const body=JSON.parse(init.body);if(body.action!=='search')return Response.json({result:[]});
   if(body.source.id==='healthy'){state.otherRead=true;return Response.json({result:[{id:'book-healthy',sourceId:'healthy',sourceName:'其他来源',name:'其他来源结果',author:'林川',bookUrl:'https://example.com/book',cover:'',intro:'测试',kind:'文学',latestChapter:'',wordCount:''}]});}
   if(!state.verified)return Response.json({error:'请输入验证码',challenge:{id:'a'.repeat(48),sourceId:body.source.id,sourceName:'图片验证来源',image,expiresAt:Date.now()+120000,automatic:{reason:'unrecognized',attempts:2}}},{status:409});
   return Response.json({result:[{id:'book-verified',sourceId:body.source.id,sourceName:'图片验证来源',name:'验证后书籍',author:'林川',bookUrl:'https://example.com/verified',cover:'',intro:'测试',kind:'文学',latestChapter:'',wordCount:''}]});
  };
 },{image});
 await page.goto('https://libretv.localhost/library?q=验证码验收');await page.waitForFunction(()=>new Promise(resolve=>{const r=indexedDB.open('yytv-library');r.onsuccess=()=>{const ok=r.result.objectStoreNames.contains('sources');r.result.close();resolve(ok);};}));
 await page.evaluate(()=>new Promise((resolve,reject)=>{const r=indexedDB.open('yytv-library');r.onsuccess=()=>{const db=r.result,tx=db.transaction(['sources','sourceGroups'],'readwrite');for(const id of ['manual','healthy'])tx.objectStore('sources').put({id,bookSourceName:id,bookSourceUrl:'https://example.com/'+id+'/',enabled:true,searchUrl:'/search',ruleSearch:{bookList:'.book'}});tx.objectStore('sourceGroups').put({id:'book-sources-individual',kind:'individual',name:'独立书源',sourceIds:['manual','healthy'],createdAt:Date.now(),updatedAt:Date.now()});tx.oncomplete=()=>{db.close();resolve()};tx.onerror=()=>reject(tx.error);};}));
 await page.reload();const dialog=page.getByRole('alertdialog',{name:'输入图片验证码'});await expect(dialog).toBeVisible();await expect(dialog).toContainText('未能识别出有效验证码（已尝试 2 次）');await expect.poll(()=>page.evaluate(()=>window.__verificationFixture.otherRead)).toBe(true);await expect(page.getByRole('button',{name:'查看 其他来源结果',exact:true})).toHaveCount(1);pass('Manual fallback explains unreadable images and does not block healthy source queries or their results');
 for(const width of [390,1365]){await page.setViewportSize({width,height:844});assert.equal(await dialog.evaluate(el=>el.scrollWidth>el.clientWidth+1),false);await page.screenshot({path:path.join(output,'captcha-'+width+'.png')});}pass('Verification image, input and actions fit narrow and desktop windows');
 await dialog.getByRole('textbox',{name:'图片验证码'}).fill('4321');await dialog.getByRole('button',{name:'验证并继续'}).click();await expect(dialog).not.toBeVisible();await expect(page.getByRole('button',{name:'查看 验证后书籍',exact:true})).toHaveCount(1);pass('User input verifies and automatically refreshes the original book search');
 await page.goto('https://libretv.localhost/library?q=再次验收');await expect(dialog).toBeVisible();await dialog.getByRole('button',{name:'暂时跳过'}).click();await expect(dialog).not.toBeVisible();await expect.poll(()=>page.evaluate(()=>window.__verificationFixture.cancelled)).toBe(true);assert.equal(await page.locator('[role=alertdialog]').count(),0);pass('Skipping cancels the challenge and removes the alert role so other drawers retain Escape handling');
 for(const [reason,attempts,text]of [['model-error',1,'本地验证码识别暂不可用（已尝试 1 次）'],['rejected',2,'网站未接受自动识别结果（已尝试 2 次）'],[null,0,'自动识别未通过']]){await page.evaluate(({reason,attempts,image})=>window.dispatchEvent(new CustomEvent('yytv:book-verification',{detail:{challenge:{id:'b'.repeat(48),sourceId:'reason-check',sourceName:'原因显示验收',image,expiresAt:Date.now()+120000,...(reason?{automatic:{reason,attempts}}:{})},complete:()=>{}}})),{reason,attempts,image});await expect(dialog).toBeVisible();await expect(dialog).toContainText(text);await dialog.getByRole('button',{name:'暂时跳过'}).click();await expect(dialog).not.toBeVisible();}pass('Model errors, website rejections and older challenges each show the appropriate explanation');
 assert.deepEqual(report.errors,[]);report.passed=true;
})().catch(async e=>{report.error=e.stack;process.exitCode=1;if(page&&!page.isClosed())await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});console.error(e.message);}).finally(async()=>{if(app)await app.close();if(profile)await fs.rm(profile,{recursive:true,force:true});await fs.writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));});
