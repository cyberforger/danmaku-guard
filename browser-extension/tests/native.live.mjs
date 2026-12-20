// Real Bilibili renderer and source; only AI responses are controlled fixtures.
// The local fixture never reaches the user's service or writes classification cache.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=require('C:/Users/Chen/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const extension=path.resolve(import.meta.dirname,'..');
const work=path.resolve(extension,'../work/extension-browser-test');
const profile=await fs.mkdtemp(path.join(work,'native-live-'));
const context=await chromium.launchPersistentContext(profile,{channel:'chromium',headless:true,
 viewport:{width:1300,height:950},args:[`--disable-extensions-except=${extension}`,`--load-extension=${extension}`]});
const jobs=new Map();let submissions=0,sourceComments=0;
try{
 await context.route('http://127.0.0.1:17861/**',async route=>{
  const url=new URL(route.request().url());
  if(url.pathname==='/api/browser/test-hook')return route.fulfill({json:{hook:true}});
  if(url.pathname==='/api/browser/connect')return route.fulfill({json:{version:1,token:'isolated-test'}});
  if(url.pathname==='/api/browser/segments'){
   const body=route.request().postDataJSON();submissions++;sourceComments+=body.comments.length;
   const id=String(submissions).padStart(64,'a');
   const comments=body.comments.filter((_,i)=>i%2===0);
   const result={id,profile:'test-only-not-model-judgments',state:'ready',total:body.comments.length,done:body.comments.length,
    kept:comments.length,hidden:body.comments.length-comments.length,comments};
   jobs.set(id,result);return route.fulfill({json:result});
  }
  const id=url.pathname.split('/').at(-1);
  if(jobs.has(id))return route.fulfill({json:jobs.get(id)});
  return route.fulfill({status:404,json:{error:'test route missing'}});
 });
 const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker');
 assert.equal(await worker.evaluate(async()=> (await(await fetch('http://127.0.0.1:17861/api/browser/test-hook')).json()).hook),true);
 const page=await context.newPage();
 const response=await page.goto('https://www.bilibili.com/video/BV1GJ411x7h7/',{waitUntil:'domcontentloaded',timeout:25000});
 await page.locator('video').evaluate(async v=>{v.muted=true;await v.play();});
 await page.waitForFunction(()=>document.querySelectorAll('.bili-danmaku-x-dm').length>=4,{},{timeout:20000});
 await page.locator('video').evaluate(v=>v.pause());
 const initial=await page.evaluate(()=>{
  const styles=n=>{const s=getComputedStyle(n);return {size:s.fontSize,family:s.fontFamily,weight:s.fontWeight,shadow:s.textShadow,opacity:s.opacity,duration:s.animationDuration,inline:n.getAttribute('style')};};
  return [...document.querySelectorAll('.bili-danmaku-x-dm')].map((n,i)=>{n.dataset.qaNative=String(i);return {id:String(i),style:styles(n)};});
 });
 const popup=await context.newPage();await popup.goto(`chrome-extension://${new URL(worker.url()).host}/popup.html`);
 const tabId=await worker.evaluate(async()=> (await chrome.tabs.query({url:'https://www.bilibili.com/video/*'}))[0].id);
 await popup.waitForFunction(()=>typeof refresh==='function');await popup.evaluate(value=>{tabId=value;refresh();},tabId);
 await popup.waitForFunction(()=>!document.querySelector('#enabled').disabled);await popup.locator('#enabled').check();
 await page.waitForFunction(()=>document.querySelectorAll('[data-bili-ai-approved="yes"]').length>0,{},{timeout:20000});
 const checked=await page.evaluate(before=>{
  const styles=n=>{const s=getComputedStyle(n);return {size:s.fontSize,family:s.fontFamily,weight:s.fontWeight,shadow:s.textShadow,opacity:s.opacity,duration:s.animationDuration,inline:n.getAttribute('style')};};
  const result={approved:0,blocked:0,preserved:0,changes:[],unknownVisible:0};
  for(const old of before){
   const n=document.querySelector(`[data-qa-native="${old.id}"]`);if(!n)continue;
   if(n.dataset.biliAiApproved==='yes'){
    result.approved++;const current=styles(n);
    if(JSON.stringify(current)===JSON.stringify(old.style))result.preserved++;
    else result.changes.push({old:old.style,current});
   }else {result.blocked++;if(Number(getComputedStyle(n).opacity)!==0)result.unknownVisible++;}
  }
  return result;
 },initial);
 assert.ok(checked.approved>0);assert.ok(checked.blocked>0);assert.equal(checked.preserved,checked.approved);
 assert.equal(checked.unknownVisible,0);assert.deepEqual(checked.changes,[]);
 await popup.locator('body').screenshot({path:path.join(work,'native-live-popup.png')});
 const report={passed:true,pageHTTP:response.status(),submissions,sourceComments,...checked,model:'controlled fixture; no production AI request'};
 await fs.writeFile(path.join(work,'native-live-result.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}finally{await context.close();}
