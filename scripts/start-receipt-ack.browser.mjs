import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright');
const src=await readFile(new URL('../js/start-receipt-outbox-v2.js',import.meta.url),'utf8');
const decision=await readFile(new URL('../js/rollout-recovery-decision.js',import.meta.url),'utf8');
const browser=await chromium.launch({...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});
try {
 const ctx=await browser.newContext({serviceWorkers:'block'});
 await ctx.route('**/*',r=>{
  const u=new URL(r.request().url());
  if(u.origin!=='https://sainome.test')return r.abort('blockedbyclient');
  if(u.pathname==='/rollout-recovery-decision.js')return r.fulfill({body:decision,contentType:'application/javascript'});
  if(u.pathname==='/receipt.js')return r.fulfill({body:src,contentType:'application/javascript'});
  return r.fulfill({body:'<script type="module">import {createReceiptOutbox} from "/receipt.js";window.box=createReceiptOutbox({indexedDB,keyRange:IDBKeyRange,uuid:()=>crypto.randomUUID()});</script>',contentType:'text/html'});
 });
 const [a,b]=await Promise.all([ctx.newPage(),ctx.newPage()]);
 for(const p of [a,b]){await p.goto('https://sainome.test/');await p.waitForFunction(()=>window.box);}
 const t=Date.parse('2026-12-08T14:59:59Z');
 const id=n=>'903b30ac-d0b2-43c2-b05f-'+String(n).padStart(12,'0');
 const add=(page,n,time,name)=> page.evaluate(([id,t,name])=>box.append(id,t,name),[id(n),time,name]);
 const claim=(page,t,force,owner)=>page.evaluate(args=>box.claim(...args),[t,force,owner]);
 const settle=(page,p,ack,t,seconds=0)=>page.evaluate(([pkt,ack,t,seconds])=>box.settle(pkt,{status:'accepted',accepted_through:ack,retry_after_seconds:seconds},t,()=>.5),[p,ack,t,seconds]);
 const status=(page,n)=>page.evaluate(id=>box.getStatus(id),id(n));
 await add(a,1,t,'first');
 const sent=await claim(a,t+60_001,false,'first');
 assert.deepEqual(sent.rows.map(x=>x.id),[id(1)]);
 await add(b,2,t+60_002,'second');
 await settle(a,sent,2,t+60_003);
 assert.equal((await status(b,1)).accepted,true);
 assert.equal((await status(b,2)).accepted,false,'unsent start cannot be accepted by a reply for the first packet');
 const next=await claim(b,t+120_004,false,'second');
 assert.equal(next.producer,sent.producer);
 assert.deepEqual(next.rows.map(x=>[x.id,x.day,x.displayName]),[[id(2),'2026-12-09','second']]);
 await settle(a,sent,2,t+120_005);
 assert.equal((await status(b,2)).accepted,false,'a stale reply cannot confirm a newer claim');
 await settle(b,next,2,t+120_006);
 assert.deepEqual(await status(a,2),{known:true,accepted:true,producerId:sent.producer});
 for(let n=3;n<=33;n++) await add(a,n,t+120_100,n===33?'last named':null);
 const full=await claim(a,t+181_000,false,'full');
 assert.equal(full.rows.length,30);
 assert.equal(full.rows.at(-1).seq,32);
 assert.equal(await settle(a,full,33,t+181_001),true);
 assert.equal((await status(b,32)).accepted,true);
 assert.equal((await status(b,33)).accepted,false);
 assert.equal(await claim(b,t+241_000,true,'before-cooldown'),null);
 const tail=await claim(b,t+241_001,false,'tail');
 assert.deepEqual(tail.rows.map(x=>[x.id,x.displayName]),[[id(33),'last named']]);
 assert.equal(await settle(b,tail,34,t+241_002),false);
 assert.equal((await status(a,33)).accepted,false);
 const retry=await claim(a,t+301_002,false,'retry-tail');
 assert.equal(retry.producer,full.producer);
 assert.equal(await settle(a,retry,33,t+301_003),true);
 assert.equal((await status(b,33)).accepted,true);
 console.log('Confirmed only the transmitted starts; later named receipt kept its owner and original Tokyo day.');
 await add(a,34,t-86400000,'pre rollout');
 await add(b,35,t+302_000,'new');
 // Reproduce the persisted terminal marker of an installed older client.
 await b.evaluate(()=>new Promise((resolve,reject)=>{
  const req=indexedDB.open('sainome-start-receipts:v2',1);
  req.onerror=()=>reject(req.error);
  req.onsuccess=()=>{
   const db=req.result,tx=db.transaction(['meta'],'readwrite'),store=tx.objectStore('meta');
   const read=store.get('s');read.onsuccess=()=>store.put({...read.result,terminal:'before_rollout'},'s');
   tx.oncomplete=()=>{db.close();resolve();};
   tx.onabort=()=>{db.close();reject(tx.error);};
  };
 }));
 const mixed=await claim(a,t+362_002,false,'new-probe');
 assert.equal(mixed.stoppedBeforeRollout,true);
 await a.evaluate(([p,t])=>box.settle(p,{status:'invalid',reason:'before_rollout',accepted_through:33,rejected_slot:34,first_play_day:'2026-12-08'},t,()=>.5),[mixed,t+362_003]);
 const bAppend=await add(b,36,t+423_000,'other tab');
 assert.equal(bAppend.seq,36);
 await a.reload();await a.waitForFunction(()=>window.box);
 const nextSend=await claim(a,t+424_000,false,'new-after-hold');
 assert.equal(nextSend.producer,mixed.producer);
 assert.equal(nextSend.first,34);
 assert.deepEqual(nextSend.rows.map(x=>[x.id,x.day]),[[id(35),'2026-12-09'],[id(36),'2026-12-09']]);
 await settle(a,nextSend,35,t+424_001);
 assert.deepEqual(await status(a,33),{known:true,accepted:true,producerId:mixed.producer});
 assert.deepEqual(await status(b,34),{known:true,accepted:false,producerId:mixed.producer});
 assert.deepEqual(await status(b,35),{known:true,accepted:true,producerId:mixed.producer});
 assert.deepEqual(await status(b,36),{known:true,accepted:true,producerId:mixed.producer});
 await b.reload();await b.waitForFunction(()=>window.box);
 assert.deepEqual(await status(b,36),{known:true,accepted:true,producerId:mixed.producer});
 assert.deepEqual(await add(a,34,t+999000,'should not replace'),{seq:34,id:id(34),day:'2026-12-07',displayName:'pre rollout',held:'before_rollout'});
 console.log('Chromium: a stopped journal resumes with the same producer and dates; the old row is retained.');
 for(let n=37;n<=39;n++) await add(a,n,t+425_000,n===39?'named suffix':null);
 const partial=await claim(a,t+485_000,false,'partial-start');
 assert.equal(partial.first,36);
 assert.equal(await settle(a,partial,36,t+485_001,90),true);
 assert.equal((await status(b,37)).accepted,true);
 assert.equal((await status(b,38)).accepted,false);
 // Installed older tabs don't know partialWait; they still use failures to honor due.
 assert.equal(await b.evaluate(early=>new Promise((resolve,reject)=>{
  const open=indexedDB.open('sainome-start-receipts:v2',1);
  open.onerror=()=>reject(open.error);
  open.onsuccess=()=>{
   const db=open.result,tx=db.transaction(['meta']),read=tx.objectStore('meta').get('s');
   read.onsuccess=()=>{const m=read.result;resolve(m.due>early&&m.failures>0);};
   read.onerror=()=>reject(read.error);
   tx.oncomplete=()=>db.close();
  };
 }),t+575_000),true);
 assert.equal(await claim(b,t+575_000,'named-result','early-name'),null);
 const part2=await claim(b,t+575_001,true,'partial-again');
 assert.equal(part2.first,37);
 assert.equal(await settle(b,part2,37,t+575_002),true);
 assert.equal(await claim(a,t+635_001,'named-result','early-name-2'),null);
 const stall=await claim(a,t+635_002,true,'stalled');
 assert.deepEqual(stall.rows.map(x=>x.id),[id(39)]);
 assert.equal(await settle(a,stall,37,t+635_003),false);
 assert.equal(await claim(b,t+665_002,'named-result','before-stall-retry'),null);
 const retryStall=await claim(b,t+665_003,'named-result','retry-stall');
 assert.deepEqual(retryStall.rows.map(x=>[x.id,x.displayName]),[[id(39),'named suffix']]);
 assert.equal(await settle(b,retryStall,38,t+665_004),true);
 assert.equal((await status(a,39)).accepted,true);
 assert.equal((await status(a,34)).accepted,false);
 console.log('Partial receipts honor 90s then 60s despite earlier holds; the named suffix is acknowledged only once.');

 // Retiring the tail temporarily empties the queue. A delayed journal entry
 // must not overwrite the receiver's hold, even on an urgent named finish.
 await add(a,40,t-86400000,'last pre-rollout');
 const oldLast=await claim(a,t+725_005,false,'hold-last');
 assert.equal(oldLast.first,39);
 await a.evaluate(([p,now])=>box.settle(p,{status:'invalid',reason:'before_rollout',
   accepted_through:38,rejected_slot:39,first_play_day:'2026-12-08',retry_after_seconds:90},now,()=>.5),[oldLast,t+725_006]);
 await add(b,41,t-500,'late valid');
 await b.reload();await b.waitForFunction(()=>window.box);
 assert.equal(await claim(b,t+725_007,true,'closing-during-recovery'),null,'closing must respect the saved recovery deadline');
 assert.equal(await claim(b,t+815_005,'named-result','named-during-recovery'),null);
 const restored=await claim(b,t+815_006,'named-result','after-recovery');
 assert.equal(restored.producer,oldLast.producer);
 assert.equal(restored.first,39);
 assert.deepEqual(restored.rows.map(r=>[r.id,r.day,r.displayName]),[[id(41),'2026-12-08','late valid']]);
 await settle(b,restored,39,t+815_007);
 assert.equal((await status(a,40)).accepted,false);
 assert.equal((await status(a,41)).accepted,true);
 console.log('A delayed dated receipt and urgent result cannot bypass recovery pacing.');
} finally {await browser.close();}
