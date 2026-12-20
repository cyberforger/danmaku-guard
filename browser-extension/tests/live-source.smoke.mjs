import fs from "node:fs/promises";
import path from "node:path";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import {decodeSegment} from "../protocol.js";
const require=createRequire(import.meta.url);
const {chromium}=require("C:/Users/Chen/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright");
const extension=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const work=path.resolve(extension,"../work/extension-browser-test");
await fs.mkdir(work,{recursive:true});
const profile=await fs.mkdtemp(path.join(work,"live-profile-"));
const context=await chromium.launchPersistentContext(profile,{channel:"chromium",headless:true,
  args:[`--disable-extensions-except=${extension}`,`--load-extension=${extension}`,"--autoplay-policy=user-gesture-required"]});
try {
  const worker=context.serviceWorkers()[0]||await context.waitForEvent("serviceworker");
  const result=await worker.evaluate(async()=>{
    const metadata=await fetch("https://api.bilibili.com/x/web-interface/view?bvid=BV1GJ411x7h7",{credentials:"include",signal:AbortSignal.timeout(20000)});
    const report={metadataHTTP:metadata.status};
    if(!metadata.ok)return report;
    const payload=await metadata.json();report.apiCode=payload.code;
    if(payload.code!==0)return report;
    const cid=payload.data.cid;
    const response=await fetch(`https://api.bilibili.com/x/v2/dm/web/seg.so?type=1&oid=${cid}&segment_index=1`,{credentials:"include",signal:AbortSignal.timeout(20000)});
    report.segmentHTTP=response.status;
    if(!response.ok)return report;
    const bytes=await response.arrayBuffer();
    return {...report,bytes:bytes.byteLength,buffer:[...new Uint8Array(bytes)]};
  });
  if(result.buffer){
    const comments=decodeSegment(Uint8Array.from(result.buffer),1);
    delete result.buffer; result.decodedComments=comments.length;
    result.fields=Object.keys(comments[0]||{});
  }
  const page=await context.newPage();
  await context.route(/\.(m4s|mp4|flv)(\?|$)/,route=>route.abort());
  try {
    const response=await page.goto("https://www.bilibili.com/video/BV1GJ411x7h7/",{waitUntil:"domcontentloaded",timeout:25000});
    await page.waitForTimeout(6000);
    result.pageHTTP=response?.status();
    result.player=await page.evaluate(()=>({videos:document.querySelectorAll("video,bwp-video").length,
      nativeLayers:document.querySelectorAll(".bpx-player-dm-wrap,.bilibili-player-video-danmaku,.bili-danmaku").length,
      activation:document.documentElement.getAttribute("data-bili-ai-guard")}));
  }catch(error){result.pageError=error.name;}
  await fs.writeFile(path.join(work,"live-source.json"),JSON.stringify(result,null,2));
  console.log(JSON.stringify(result));
}finally{await context.close();}
