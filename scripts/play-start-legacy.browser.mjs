import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFile} from "node:fs/promises";
const {chromium,webkit}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PACKAGE||"playwright");
const engine=process.env.BROWSER_ENGINE==="webkit"?webkit:chromium;
const origin="https://chameleonjp-lab.github.io", same=origin+"/sainome/";
const keyPrefix="chameleonjp-lab:pre-client-start:v1:sainome_300_seconds:";
const expected=1796914799000;
const databaseName='chameleonjp-lab:pre-client-start-backup:v1:sainome_300_seconds';
const sourceFiles=new Set(["start-capture.js","start-handoff.js","start-backup.js"]);
const browser=await engine.launch(engine===chromium&&process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH,args:["--no-sandbox"]}:{executablePath:process.env.WEBKIT_PATH});
try {
 const context=await browser.newContext({serviceWorkers:"block"});
 const seen=[];
 let receiver="offline", blockedImports=0, oldImports=0, oldCalls=0;
 await context.route("**/*",async route=>{
   const url=new URL(route.request().url());
   if(url.origin!==origin)return route.abort();
   if(url.pathname==="/chameleonjp_lab/play-start.js"){
    if(receiver==="offline"){blockedImports++;return route.abort();}
    if(receiver==="old"){
      oldImports++;
      return route.fulfill({contentType:"text/javascript",body:"export const recordPlayStart=(...args)=>globalThis.oldReceive(args);"});
    }
    return route.fulfill({contentType:"text/javascript",body:`
      export const recordPlayStart=Object.assign(()=>{throw Error("Expected async ownership");},{
        batchOnlyProtocol:1,durable:(slug,o)=>globalThis.receive({slug,...o})
      });`});
   }
   if(url.pathname==="/sainome/"||url.pathname==="/not-sainome/")return route.fulfill({
     contentType:"text/html",body:`<script type="module">import {createSainomeLegacyStartCapture} from "/sainome/start-capture.js";window.capture=createSainomeLegacyStartCapture();</script>`
   });
   const filename=url.pathname.split("/").at(-1);
   if(url.pathname==="/sainome/"+filename&&sourceFiles.has(filename))return route.fulfill({contentType:"text/javascript",body:await readFile(new URL("../js/"+filename,import.meta.url))});
   return route.abort();
 });
 await context.exposeFunction("receive",x=>{seen.push(x);return true;});
 await context.exposeFunction("oldReceive",()=>{oldCalls++;});
 await context.addInitScript(now=>{
   Date.now=()=>now;
   const set=Storage.prototype.setItem;
   window.seedStart=([key,raw])=>set.call(localStorage,key,raw);
   Storage.prototype.setItem=function(k,v){
    if(!window.allowRecoveredLocalStart&&k.startsWith("chameleonjp-lab:pre-client-start:"))throw new DOMException("Test quota","QuotaExceededError");
    return set.call(this,k,v);
   };
 },expected);
 const foreign=await context.newPage();
 await foreign.goto(origin+"/not-sainome/");await foreign.waitForFunction(()=>window.capture);
 assert.equal(await foreign.evaluate(()=>window.capture.enabled),false);
 await foreign.close();
 const home=await context.newPage();
 await home.goto(same);await home.waitForFunction(()=>window.capture);
 const existed=await home.evaluate(name=>new Promise((resolve,reject)=>{
   let absent=false;
   const req=indexedDB.open(name,1);
   req.onupgradeneeded=()=>{absent=true;req.transaction.abort();};
   req.onerror=()=>absent?resolve(false):reject(req.error);
   req.onsuccess=()=>{req.result.close();resolve(true);};
 }),databaseName);
 assert.equal(existed,false,'a visit without starting a game must not create a receipt database');
 assert.equal(seen.length,0);
 assert.equal(blockedImports,0,'an empty home does not load the shared collector');
 await home.close();
 const first=await context.newPage();await first.goto(same);
 await first.waitForFunction(()=>window.capture);
 assert.equal(await first.evaluate(()=>window.capture.enabled),true,"published page should preserve a start before the shared module loads");
 await first.evaluate(()=>window.capture.recordStart());
 await first.waitForFunction(async prefix=>{
   const result=await new Promise((resolve,reject)=>{
    const open=indexedDB.open("chameleonjp-lab:pre-client-start-backup:v1:sainome_300_seconds");
    open.onupgradeneeded=()=>open.transaction.abort();
    open.onerror=()=>resolve(false);
    open.onsuccess=()=>{
     const r=open.result.transaction("receipts").objectStore("receipts").getAllKeys();
     r.onerror=()=>{open.result.close();reject(r.error)};
     r.onsuccess=()=>{open.result.close();resolve(r.result.length===1&&r.result[0].startsWith(prefix));};
    };
   });
   return result;
 },keyPrefix);
 const saved=await first.evaluate(async ()=>{
   const db=await new Promise((resolve,reject)=>{
    const request=indexedDB.open("chameleonjp-lab:pre-client-start-backup:v1:sainome_300_seconds");
    request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
   });
   try {
    return await new Promise((resolve,reject)=>{
     const read=db.transaction("receipts").objectStore("receipts").getAll();
     read.onsuccess=()=>resolve(read.result.map(raw=>JSON.parse(raw)));read.onerror=()=>reject(read.error);
    });
   } finally {db.close();}
 });
 assert.equal(saved.length,1);
 assert.deepEqual(saved[0],{slug:"sainome_300_seconds",id:saved[0].id,startedAt:expected});
 for(let i=0;i<100&&!blockedImports;i++)await new Promise(r=>setTimeout(r,20));
 assert.equal(blockedImports,1,"shared module must actually fail before the tab is closed");
 await first.close();
 receiver="old";
 const oldTab=await context.newPage();await oldTab.goto(same);await oldTab.waitForFunction(()=>window.capture);
 for(let i=0;i<100&&!oldImports;i++)await new Promise(r=>setTimeout(r,20));
 assert.ok(oldImports>0,"the old shared reader must actually be loaded");
 await oldTab.close();
 assert.equal(oldCalls,0,"the old reader cannot take ownership of the queued record");
 receiver="current";
 const second=await context.newPage();await second.goto(same);await second.waitForFunction(()=>window.capture);
 for(let i=0;i<100&&seen.length===0;i++)await new Promise(r=>setTimeout(r,20));
 assert.equal(seen.length,1);
 assert.deepEqual(seen[0],{slug:"sainome_300_seconds",id:saved[0].id,startedAt:expected,legacyOwned:true});
 assert.match(seen[0].id,/^[0-9a-f-]{36}$/);
 await second.reload();await second.waitForFunction(()=>window.capture);
 await second.evaluate(()=>window.dispatchEvent(new Event("online")));
 await second.waitForTimeout(150);
 assert.equal(seen.length,1,"the acknowledged start must not be handed off again after reload");
 console.log(engine.name()+": failed import + blocked local journal + close/reopen, original one legacy start recovered");
 await second.close();
 receiver="offline";
 const failedBefore=blockedImports, oldBefore=oldImports;
 const samePage=await context.newPage();
 await samePage.clock.install();
 await samePage.addInitScript(()=>{
   const native=window.setTimeout.bind(window);
   window.startRetrySchedule=[];
   window.setTimeout=(fn,ms,...args)=>{
     if(ms===15000||ms===30000) window.startRetrySchedule.push(ms);
     return native(fn,ms,...args);
   };
 });
 await samePage.goto(same);
 await samePage.waitForFunction(()=>window.capture);
 const [startFloor,startCeiling]=await samePage.evaluate(()=>{
   const lower=Date.now(); window.capture.recordStart(); return [lower,Date.now()];
 });
 for(let i=0;i<100&&blockedImports===failedBefore;i++)await new Promise(r=>setTimeout(r,20));
 assert.equal(blockedImports,failedBefore+1);
 await samePage.waitForFunction(()=>window.startRetrySchedule.join()==="15000",null,{timeout:2800});
 receiver="old";
 await samePage.clock.runFor(15000);
 for(let i=0;i<100&&oldImports===oldBefore;i++)await new Promise(r=>setTimeout(r,20));
 assert.equal(oldImports,oldBefore+1);
 assert.equal(oldCalls,0);
 await samePage.waitForFunction(()=>window.startRetrySchedule.join()==="15000,30000",null,{timeout:2800});
 receiver="current";
 assert.equal(seen.length,1);
 await samePage.clock.runFor(30000);
 for(let i=0;i<100&&seen.length===1;i++)await new Promise(r=>setTimeout(r,20));
 assert.equal(seen.length,2,"same tab must recover without another game or lifecycle event");
 assert.equal(seen[1].slug,"sainome_300_seconds");
 assert.ok(seen[1].startedAt>=startFloor&&seen[1].startedAt<=startCeiling);
 assert.equal(seen[1].legacyOwned,true);
 assert.notEqual(seen[0].id,seen[1].id);
 await samePage.clock.runFor(60000);
 assert.equal(seen.length,2);
 console.log(engine.name()+": 300s record survives network failure and old module in the same tab; retry 15s then 30s");
 await samePage.close();
 receiver='offline';
 const beforeStorage=blockedImports;
 const withReceipt=await context.newPage();await withReceipt.goto(same);await withReceipt.waitForFunction(()=>window.capture);
 await withReceipt.evaluate(at=>{Date.now=()=>at;window.capture.recordStart();},expected);
 for(let i=0;i<100&&blockedImports===beforeStorage;i++)await new Promise(r=>setTimeout(r,20));
 assert.equal(blockedImports,beforeStorage+1);
 const originalId=await withReceipt.evaluate(async()=>{
   const open=indexedDB.open('chameleonjp-lab:pre-client-start-backup:v1:sainome_300_seconds');
   const db=await new Promise((resolve,reject)=>{open.onsuccess=()=>resolve(open.result);open.onerror=()=>reject(open.error);});
   try {
     const rows=await new Promise((resolve,reject)=>{
       const r=db.transaction('receipts').objectStore('receipts').getAll();
       r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
     });
     return JSON.parse(rows[0]).id;
   }finally{db.close();}
 });
 await withReceipt.close();receiver='current';
 const fault=await context.newPage();
 await fault.addInitScript(()=>{
   const original=window.indexedDB;let allow=false;
   Object.defineProperty(window,'indexedDB',{configurable:true,get(){
     if(!allow)throw new DOMException('temporary read denial','SecurityError');
     return original;
   }});
   window.restoreIndexedDB=()=>{allow=true;};
   const native=window.setTimeout.bind(window);
   window.setTimeout=(fn,ms,...args)=>{
     if(ms===15000&&!window.runStartStorageRetry){window.runStartStorageRetry=()=>fn(...args);return 0;}
     return native(fn,ms,...args);
   };
 });
 await fault.goto(same);await fault.waitForFunction(()=>window.capture);
 await fault.waitForFunction(()=>typeof window.runStartStorageRetry==='function',null,{timeout:3500});
 await fault.evaluate(()=>{window.restoreIndexedDB();window.dispatchEvent(new Event('online'));});
 await fault.waitForTimeout(100);
 assert.equal(seen.length,2,'recovering storage or going online cannot bypass the current retry');
 await fault.evaluate(()=>window.runStartStorageRetry());
 for(let i=0;i<100&&seen.length===2;i++)await new Promise(r=>setTimeout(r,20));
 assert.equal(seen.length,3);
 assert.deepEqual(seen[2],{slug:'sainome_300_seconds',id:originalId,startedAt:expected,legacyOwned:true});
 await fault.reload();await fault.waitForFunction(()=>window.capture);
 await fault.evaluate(()=>{window.restoreIndexedDB();window.runStartStorageRetry?.();});
 await fault.waitForTimeout(150);
 assert.equal(seen.length,3);
 console.log(engine.name()+': temporary IndexedDB read denial on a cold reopen retries without minting IDs or losing the prior day');
 await fault.close();
 const fixtureId='12345678-1234-4123-8123-123456789abc';
 const conflict=await context.newPage();
 await conflict.addInitScript(({databaseName,keyPrefix,fixtureId,expected})=>{
   window.restoreSainomeKey=()=>{window.visibleStartKey=true;};
   const get=Storage.prototype.getItem;
   Storage.prototype.getItem=function(key){
     if(key===keyPrefix+fixtureId&&!window.visibleStartKey)throw new DOMException('temporary per-key denial','SecurityError');
     return get.call(this,key);
   };
   const native=window.setTimeout.bind(window);
   window.setTimeout=(fn,ms,...args)=>{
     if(ms===15000&&!window.runKeyRetry){window.runKeyRetry=()=>fn(...args);return 0;}
     return native(fn,ms,...args);
   };
 },{databaseName,keyPrefix,fixtureId,expected});
 await context.route(url=>url.pathname==='/sainome/'&&url.searchParams.has('fixture_key'),route=>route.fulfill({
   contentType:'text/html',body:'<script type="module">import {createSainomeLegacyStartCapture} from "/sainome/start-capture.js";window.createCapture=createSainomeLegacyStartCapture;</script>',
 }));
 await conflict.goto(same+'?fixture_key=1');await conflict.waitForFunction(()=>window.createCapture);
 const [storageKey,earlyRaw,lateRaw]=await conflict.evaluate(async ({databaseName,keyPrefix,fixtureId,expected})=>{
   const key=keyPrefix+fixtureId,early=JSON.stringify({id:fixtureId,slug:'sainome_300_seconds',startedAt:expected});
   const late=JSON.stringify({id:fixtureId,slug:'sainome_300_seconds',startedAt:expected+120000});
   window.seedStart([key,late]);
   const req=indexedDB.open(databaseName,1);
   const db=await new Promise((resolve,reject)=>{
     req.onupgradeneeded=()=>req.result.createObjectStore('receipts');
     req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
   });
   try {
     await new Promise((resolve,reject)=>{
       const tx=db.transaction('receipts','readwrite');
       tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);tx.objectStore('receipts').put(early,key);
     });
   }finally{db.close();}
   window.probeCapture=window.createCapture();
   return [key,early,late];
 },{databaseName,keyPrefix,fixtureId,expected});
 await conflict.waitForFunction(()=>typeof window.runKeyRetry==='function',null,{timeout:3500});
 assert.equal(seen.length,3,'an unreadable key with a conflicting day must never be handed over');
 await conflict.evaluate(()=>{window.restoreSainomeKey();window.runKeyRetry();});
 await conflict.waitForTimeout(250);
 assert.equal(seen.length,3);
 const copies=await conflict.evaluate(async ({name,key})=>{
   const req=indexedDB.open(name,1);
   const db=await new Promise((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
   try {
     const raw=await new Promise((resolve,reject)=>{
       const get=db.transaction('receipts').objectStore('receipts').get(key);
       get.onsuccess=()=>resolve(get.result);get.onerror=()=>reject(get.error);
     });
     return [raw,localStorage.getItem(key)];
   }finally{db.close();}
 },{name:databaseName,key:storageKey});
 assert.deepEqual(copies,[earlyRaw,lateRaw]);
 console.log(engine.name()+': empty home stays empty; conflicting days remain in both stores');
 const slug="sainome_300_seconds";
 const recoveryId='d8d6e138-6b3c-409b-af7a-ae7a89da49d2';
 const offlineStart=await context.newPage();
 await offlineStart.addInitScript(id=>{
   Object.defineProperty(navigator,"onLine",{configurable:true,value:false});
   Object.defineProperty(window,"indexedDB",{configurable:true,get(){throw new DOMException("Temporary database denial","SecurityError");}});
   Object.defineProperty(crypto,"randomUUID",{configurable:true,value:()=>id});
   const set=window.setTimeout.bind(window);
   window.setTimeout=(fn,ms,...args)=>{
     if(ms===1000&&!window.runVolatileStorageRetry){window.runVolatileStorageRetry=()=>fn(...args);return 0;}
     return set(fn,ms,...args);
   };
 },recoveryId);
 await offlineStart.goto(same);await offlineStart.waitForFunction(()=>window.capture);
 const priorCalls=seen.length, priorImports=blockedImports, priorOldImports=oldImports;
 // The earlier page.clock installation can also affect new pages sharing
 // the context. Set the intended instant at the actual start boundary.
 const observedStart=await offlineStart.evaluate(at=>{
   Date.now=()=>at;
   const recordedAt=Date.now();
   window.capture.recordStart();
   return recordedAt;
 },expected);
 assert.equal(observedStart,expected);
 await offlineStart.waitForFunction(()=>typeof window.runVolatileStorageRetry==="function",null,{timeout:3500});
 const got=await offlineStart.evaluate(({key,expected})=>{
   window.allowRecoveredLocalStart=true;
   Date.now=()=>expected+30000;
   window.runVolatileStorageRetry();
   return JSON.parse(localStorage.getItem(key));
 },{key:keyPrefix+recoveryId,expected});
 assert.deepEqual(got,{slug,id:recoveryId,startedAt:expected});
 await offlineStart.close();
 const reloaded=await context.newPage();
 await reloaded.addInitScript(()=>Object.defineProperty(navigator,"onLine",{configurable:true,value:false}));
 await reloaded.goto(same);await reloaded.waitForFunction(()=>window.capture);
 assert.deepEqual(await reloaded.evaluate(key=>JSON.parse(localStorage.getItem(key)),keyPrefix+recoveryId),got);
 assert.equal(seen.length,priorCalls,'durability recovery cannot contact the collector while offline');
 assert.equal(blockedImports,priorImports);
 assert.equal(oldImports,priorOldImports);
 await reloaded.close();
 console.log(engine.name()+': offline '+slug+' receipt persists on local recovery without network resume or new ID');

} finally {await browser.close();}
