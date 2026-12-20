import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url);
const {chromium}=require('C:/Users/Chen/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const extension=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const work=path.resolve(extension,'../work/extension-browser-test');
await fs.mkdir(work,{recursive:true});
const profile=await fs.mkdtemp(path.join(work,'native-fixture-'));
const context=await chromium.launchPersistentContext(profile,{channel:'chromium',headless:true,viewport:{width:1100,height:800},
 args:[`--disable-extensions-except=${extension}`,`--load-extension=${extension}`]});
const jobId='b'.repeat(64);let phase='processing',submissions=0,expireOnce=false;
function uint(value){let n=BigInt(value),out=[];do{let b=Number(n&127n);n>>=7n;out.push(n?b|128:b);}while(n);return out;}
const field=(f,v)=>[...uint(f*8),...uint(v)];
const blob=(f,b)=>[...uint(f*8+2),...uint(b.length),...b];
const text=(f,t)=>blob(f,[...new TextEncoder().encode(t)]);
const elem=(id,t)=>blob(1,[...field(1,id),...field(2,1000),...field(3,1),...field(4,25),...field(5,0xffffff),...text(7,t)]);
const proto=Buffer.from([...elem(1,'SAFE_VISIBLE'),...elem(2,'BLOCKED_SECRET')]);
const fixture=`<!doctype html><html><head><meta charset="utf-8"><style>
@keyframes nativeRoll{from{transform:translateX(600px)}to{transform:translateX(-200px)}}
.bili-danmaku-x-dm{position:absolute;white-space:pre;font:300 24px/1.2 serif;opacity:.4;text-shadow:none;animation:nativeRoll 20s linear infinite}
.bpx-player-render-dm-wrap{position:absolute;inset:0}.bpx-player-row-dm-wrap{position:absolute;inset:0;transform:scale(.75);transform-origin:top left}
</style></head><body><div style="position:relative;width:800px;height:450px;background:#203d38"><video style="width:800px;height:450px"></video><div class="bpx-player-render-dm-wrap"><div class="bpx-player-dm-mask-wrap"><div class="bpx-player-row-dm-wrap"><div id="native-safe" class="bili-danmaku-x-dm bili-danmaku-x-roll">SAFE_VISIBLE</div><div id="native-blocked" class="bili-danmaku-x-dm bili-danmaku-x-roll" style="top:55px">BLOCKED_SECRET</div><canvas id="native-canvas"></canvas></div></div></div></div></body></html>`;
const result=()=>({id:jobId,profile:'native-test',state:phase,total:2,done:phase==='ready'?2:0,kept:phase==='ready'?1:0,hidden:phase==='ready'?1:0,error:null,
 comments:phase==='ready'?[{id:'1',at:1000,mode:1,color:16777215,size:25,text:'SAFE_VISIBLE'}]:[]});
const effective=async(locator)=>locator.evaluate(node=>{
 let opacity=1;for(let p=node;p;p=p.parentElement){const s=getComputedStyle(p);if(s.visibility==='hidden'||s.display==='none')return 0;opacity*=Number(s.opacity);}return opacity;
});
try{
 await context.route('**/*',async route=>{
  const url=new URL(route.request().url());
  if(url.protocol==='chrome-extension:')return route.continue();
  if(url.host==='www.bilibili.com')return route.fulfill({contentType:'text/html',body:fixture});
  if(url.host==='api.bilibili.com'){
   if(url.pathname.includes('seg.so'))return route.fulfill({contentType:'application/octet-stream',body:proto});
   return route.fulfill({json:{code:0,data:{pages:[{page:1,cid:123,duration:30},{page:2,cid:456,duration:30}]}}});
  }
  if(url.origin==='http://127.0.0.1:17861'){
   if(url.pathname==='/api/browser/test-hook')return route.fulfill({json:{hook:true}});
   if(url.pathname==='/api/browser/connect')return route.fulfill({json:{token:'fixture',version:1}});
   if(url.pathname==='/api/browser/segments'){submissions++;return route.fulfill({json:result()});}
   if(url.pathname===`/api/browser/jobs/${jobId}`){
    if(expireOnce){expireOnce=false;return route.fulfill({status:404,json:{detail:'expired'}});}
    return route.fulfill({json:result()});
   }
   if(url.pathname===`/api/browser/jobs/${jobId}/retry`){phase='processing';return route.fulfill({json:result()});}
  }
  return route.abort();
 });
 const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker');
 assert.equal(await worker.evaluate(async()=> (await (await fetch('http://127.0.0.1:17861/api/browser/test-hook')).json()).hook),true);
 const extensionId=new URL(worker.url()).host;
 const page=await context.newPage();await page.goto('https://www.bilibili.com/video/BV1GJ411x7h7/');
 const safe=page.locator('#native-safe'),blocked=page.locator('#native-blocked');
 await page.waitForTimeout(300);assert.equal(submissions,0);assert.equal(await effective(safe),.4);
 const before=await safe.evaluate(el=>{const s=getComputedStyle(el);return {font:s.fontSize,family:s.fontFamily,weight:s.fontWeight,shadow:s.textShadow,duration:s.animationDuration,height:el.getBoundingClientRect().height,inline:el.getAttribute('style')};});
 const popup=await context.newPage();await popup.goto(`chrome-extension://${extensionId}/popup.html`);
 const tabId=await worker.evaluate(async()=> (await chrome.tabs.query({url:'https://www.bilibili.com/video/*'}))[0].id);
 await popup.waitForFunction(()=>typeof refresh==='function');await popup.evaluate(value=>{tabId=value;refresh();},tabId);
 await popup.waitForFunction(()=>!document.querySelector('#enabled').disabled);await popup.locator('#enabled').check();
 await page.waitForFunction(()=>document.documentElement.dataset.biliAiGuard==='on');
 assert.equal(await effective(safe),0);assert.equal(await effective(blocked),0);
 phase='failed';await popup.waitForFunction(()=>!document.querySelector('#retry').hidden);
 assert.equal(await effective(safe),0);assert.equal(await effective(blocked),0);
 await popup.locator('#retry').click();await popup.waitForFunction(()=>document.querySelector('#retry').hidden);
 phase='ready';await popup.waitForFunction(()=>document.querySelector('#kept').textContent==='1');
 await page.waitForFunction(()=>{
  const n=document.querySelector('#native-safe');let opacity=1;
  for(let p=n;p;p=p.parentElement){const s=getComputedStyle(p);if(s.visibility==='hidden'||s.display==='none')return false;opacity*=Number(s.opacity);}return opacity>.3;
 },{},{timeout:3000});
 assert.equal(await effective(safe),.4);assert.equal(await effective(blocked),0);
 const after=await safe.evaluate(el=>{const s=getComputedStyle(el);return {font:s.fontSize,family:s.fontFamily,weight:s.fontWeight,shadow:s.textShadow,duration:s.animationDuration,height:el.getBoundingClientRect().height,inline:el.getAttribute('style')};});
 assert.deepEqual(after,before); // Includes ancestor scaling and the original native animation.
 // A still-open tab recovers if periodic cache retention deletes its old job.
 const oldSubmissions=submissions;expireOnce=true;
 const deadline=Date.now()+10000;
 while(submissions===oldSubmissions&&Date.now()<deadline)await new Promise(r=>setTimeout(r,50));
 assert.ok(submissions>oldSubmissions,'expired job did not resubmit');
 assert.equal(await effective(safe),.4);
 assert.equal(await page.locator('#bili-ai-guard-overlay .dm').count(),0);
 // Player settings act on original native nodes, without copying or polling fonts.
 await safe.evaluate(el=>{el.style.fontSize='36px';el.style.opacity='.65';el.style.animationDuration='11s';});
 assert.equal(await safe.evaluate(el=>getComputedStyle(el).fontSize),'36px');
 assert.equal(await effective(safe),.65);
 assert.equal(await safe.evaluate(el=>getComputedStyle(el).animationDuration),'11s');
 // Native player visibility still takes precedence over approval.
 await page.locator('.bpx-player-render-dm-wrap').evaluate(el=>{el.style.display='none';});
 assert.equal(await effective(safe),0);
 await page.locator('.bpx-player-render-dm-wrap').evaluate(el=>{el.style.display='';});
 assert.equal(await effective(safe),.65);
 // Native node recycling must revoke approval before the next paint.
 const changed=await safe.evaluate(async el=>{el.textContent='BLOCKED_SECRET';await new Promise(requestAnimationFrame);return getComputedStyle(el).opacity;});
 assert.equal(Number(changed),0);
 await safe.evaluate(el=>{el.textContent='SAFE_VISIBLE';});await page.waitForFunction(()=>document.querySelector('#native-safe').dataset.biliAiApproved==='yes');
 assert.equal(await effective(safe),.65);
 await safe.evaluate(el=>{el.className='recycled';el.textContent='BLOCKED_SECRET';});
 await page.waitForFunction(()=>!document.querySelector('#native-safe').hasAttribute('data-bili-ai-approved'));
 const immediate=await page.evaluate(()=>{const n=document.createElement('div');n.id='late-unknown';n.className='bili-danmaku-x-dm';n.textContent='UNKNOWN_TEXT';document.querySelector('.bpx-player-row-dm-wrap').append(n);return getComputedStyle(n).opacity;});
 assert.equal(Number(immediate),0);
 // A former structural ancestor cannot keep its exemption when recycled as text.
 const recycled=await page.evaluate(async()=>{
  const parent=document.querySelector('.bpx-player-row-dm-wrap');
  const n=document.createElement('div');parent.append(n);
  const child=document.createElement('div');child.className='bili-danmaku-x-dm';child.textContent='SAFE_VISIBLE';n.append(child);
  await new Promise(requestAnimationFrame);
  if(n.dataset.biliAiStructure!=='yes')throw Error('fixture structure not approved');
  n.className='bili-danmaku-x-dm';n.textContent='BLOCKED_SECRET';
  await new Promise(requestAnimationFrame);
  return getComputedStyle(n).opacity;
 });
 assert.equal(Number(recycled),0);
 assert.equal(await effective(page.locator('#native-canvas')),0);
 await popup.locator('#enabled').uncheck();await page.waitForFunction(()=>!document.documentElement.hasAttribute('data-bili-ai-guard'));
 assert.equal(await effective(blocked),.4);
 await popup.locator('#enabled').check();phase='ready';await popup.waitForFunction(()=>document.querySelector('#kept').textContent==='1');
 await page.reload();await page.waitForFunction(()=>document.documentElement.dataset.biliAiGuard==='on');
 await page.evaluate(()=>history.pushState({},'','?p=2'));await page.waitForFunction(()=>!document.documentElement.hasAttribute('data-bili-ai-guard'));
 await popup.evaluate(()=>refresh());assert.equal(await popup.locator('#enabled').isChecked(),false);
 await popup.locator('body').screenshot({path:path.join(work,'native-popup.png')});
 const report={passed:true,submissions,checks:['default off','pending/failed hidden','retry','native font/opacity/ancestor scaling preserved','native animation timing preserved','native settings unchanged','expired cache automatically resubmitted','native player visibility respected','no self-rendered danmaku','recycled text hidden before paint','recycled structural wrapper hidden','new unknown nodes hidden immediately','canvas hidden','manual off restores original','reload scope','part change off']};
 await fs.writeFile(path.join(work,'native-fixture-result.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}finally{await context.close();}
