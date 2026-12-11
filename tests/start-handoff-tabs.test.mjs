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
