import test from 'node:test';
import assert from 'node:assert/strict';
import {makeStartHandoff} from '../js/start-handoff.js';

async function verifyConcurrentRecovery() {
 const slug = "sainome_300_seconds", startedAt = 1796828399000, id = '33333333-3333-4333-8333-333333333333';
 const key='chameleonjp-lab:pre-client-start:v1:'+slug+':'+id;
 for(const changed of [false,true]){
  const data=new Map([[key,JSON.stringify({id,slug,startedAt})]]),seen=[],checks=[];
  const backup={
   async list(prefix){return [...data].filter(([k])=>k.startsWith(prefix)).map(([key,raw])=>({key,raw}));},
   async removeIfEqual(key,raw){if(data.get(key)===raw)data.delete(key);},
  };
  const denied={get length(){throw Error('fixture denies LocalStorage');},getItem(){throw Error('fixture denies LocalStorage');}};
  const host={location:{origin:'https://chameleonjp-lab.github.io'},navigator:{onLine:true,locks:{
   async request(key,options,run){checks.push(key);return run({name:key});},
  }}};
  let release,atImport;
  const gate=new Promise(resolve=>{release=resolve;});
  const entered=new Promise(resolve=>{atImport=resolve;});
  const sender=who=>({recordPlayStart:Object.assign(()=>false,{batchOnlyProtocol:1,durable:async(slug,record)=>{
    seen.push({who,slug,...record});return true;
  }})});
  const create=load=>makeStartHandoff({slug,host,storage:denied,backup,enabled:true,legacyOnly:true,load});
  const later=create(async()=>{atImport();await gate;return sender('later');});
  const wait=later.resume();await entered;
  try{
   await create(()=>sender('first')).resume();
   assert.equal(data.has(key),false);
   if(changed)data.set(key,JSON.stringify({id,slug,startedAt:startedAt+1000}));
  }finally{release();}
  await wait;
  assert.deepEqual(checks,[key,key]);
  assert.deepEqual(seen,[{who:'first',slug,id,startedAt,legacyOwned:true}]);
  assert.equal(data.has(key),changed);
  if(changed)assert.equal(JSON.parse(data.get(key)).startedAt,startedAt+1000);
 }
}

test('a stale tab cannot reissue an already acknowledged legacy start',verifyConcurrentRecovery);

test('saving a recovered start never bypasses the existing collector retry',async()=>{
 const slug='sainome_300_seconds', prefix='chameleonjp-lab:pre-client-start:v1:'+slug+':';
 const prior='3efcabea-796f-4aa2-a6f8-428d63596a07', fresh='711d6013-1c94-4a2c-ad59-3aef3ec9ea77';
 const start=1796914799000, rows=new Map([[prefix+prior,JSON.stringify({slug,id:prior,startedAt:start-1000})]]);
 const seen=[], delays=new Map();let ticket=0, attempts=0, writable=true, now=start;
 const storage={
  get length(){return rows.size;}, key:i=>[...rows.keys()][i],
  getItem:k=>rows.get(k)??null, removeItem:k=>rows.delete(k),
  setItem(k,v){if(!writable)throw Error('temporary quota');rows.set(k,v);},
 };
 const backup={list:async()=>[],put:async()=>{throw Error('temporary IndexedDB denial');}};
 const host={
  location:{origin:'https://chameleonjp-lab.github.io'},navigator:{onLine:true},
  setTimeout(fn,ms){delays.set(++ticket,{fn,ms});return ticket;}, clearTimeout(id){delays.delete(id);},
 };
 async function fire(ms){
  const matches=[...delays].filter(([,r])=>r.ms===ms);
  assert.equal(matches.length,1);
  const [[id,r]]=matches;delays.delete(id);r.fn();
  await new Promise(resolve=>setImmediate(resolve));
 }
 const ctl=makeStartHandoff({slug,storage,backup,host,enabled:true,now:()=>now,newId:()=>fresh,async load(){
  if(++attempts===1)throw Error('collector unavailable');
  return {recordPlayStart:Object.assign(()=>false,{batchOnlyProtocol:1,durable:async(slug,entry)=>{
   seen.push({slug,...entry});return true;
  }})};
 }});
 await ctl.resume();
 assert.equal(attempts,1);
 writable=false;host.navigator.onLine=false;
 ctl.recordStart();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(rows.size,1);
 writable=true;host.navigator.onLine=true;now+=1000;
 await fire(1000);
 assert.deepEqual(JSON.parse(rows.get(prefix+fresh)),{slug,id:fresh,startedAt:start});
 assert.equal(attempts,1);
 assert.deepEqual(seen,[]);
 now+=14000;await fire(15000);
 assert.equal(attempts,2);
 assert.deepEqual(seen,[
  {slug,id:prior,startedAt:start-1000,legacyOwned:true},
  {slug,id:fresh,startedAt:start,legacyOwned:true},
 ]);
 assert.equal(rows.size,0);
 assert.equal(delays.size,0);
 ctl.dispose();
});
