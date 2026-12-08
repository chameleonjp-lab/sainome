import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright');
const src=await readFile(new URL('../js/start-receipt-outbox-v2.js',import.meta.url),'utf8');
const browser=await chromium.launch({...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});
try {
 const ctx=await browser.newContext({serviceWorkers:'block'});
 await ctx.route('**/*',r=>{
  const u=new URL(r.request().url());
  if(u.origin!=='https://sainome.test')return r.abort('blockedbyclient');
  if(u.pathname==='/receipt.js')return r.fulfill({body:src,contentType:'application/javascript'});
  return r.fulfill({body:'<script type="module">import {createReceiptOutbox} from "/receipt.js";window.box=createReceiptOutbox({indexedDB,keyRange:IDBKeyRange,uuid:()=>crypto.randomUUID()});</script>',contentType:'text/html'});
 });
 const [a,b]=await Promise.all([ctx.newPage(),ctx.newPage()]);
 for(const p of [a,b]){await p.goto('https://sainome.test/');await p.waitForFunction(()=>window.box);}
 const t=Date.parse('2026-12-08T14:59:59Z');
 const id=n=>'903b30ac-d0b2-43c2-b05f-'+String(n).padStart(12,'0');
 const add=(page,n,time,name)=> page.evaluate(([id,t,name])=>box.append(id,t,name),[id(n),time,name]);
 const claim=(page,t,force,owner)=>page.evaluate(args=>box.claim(...args),[t,force,owner]);
 const settle=(page,p,ack,t)=>page.evaluate(([pkt,ack,t])=>box.settle(pkt,{status:'accepted',accepted_through:ack},t,()=>.5),[p,ack,t]);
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
 console.log('Confirmed only the transmitted starts; later named receipt kept its owner and original Tokyo day.');
} finally {await browser.close();}
