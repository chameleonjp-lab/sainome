import {validatePlayerName} from './player-profile.js';
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MODE='300-seconds';
const prefix='sainome-receipt-result-v2:';

export function normalizeReceiptOwner(value, modeId=MODE) {
  if(!value||value.kind!=='receipt-v2'||modeId!==MODE||!UUID.test(value.id??'')
      ||!Number.isSafeInteger(value.startedAt)||value.startedAt<0)throw new TypeError('Invalid saved receipt start owner');
  const name=value.displayName;
  if(name===null) {
    if(value.submissionId!==null)throw new TypeError('Anonymous receipt cannot own a ranked result');
  } else {
    const n=validatePlayerName(name);
    if(!n.ok||n.name!==name||!UUID.test(value.submissionId??''))throw new TypeError('Invalid saved named receipt owner');
  }
  return Object.freeze({kind:'receipt-v2',id:value.id,startedAt:value.startedAt,
    displayName:name,submissionId:value.submissionId});
}

// finish_v2 echoes the display name, not the submitted score or IDs.
// A high score already held by this player can exceed the current result.
function confirmsFinish(answer,owner,score) {
  return answer?.status==='accepted' && answer.accepted===true
    && answer.result_display_name===owner.displayName
    && typeof answer.result_normalized_name==='string' && answer.result_normalized_name.trim()!==''
    && Number.isSafeInteger(answer.result_first_score) && answer.result_first_score>=0
    && Number.isSafeInteger(answer.result_best_score) && answer.result_best_score<=100000000
    && answer.result_best_score>=Math.max(score,answer.result_first_score)
    // finish_receipt_v2 sets best_score to this score whenever it reports a new best.
    && (!answer.is_new_best || answer.result_best_score===score)
    && Number.isSafeInteger(answer.result_play_count) && answer.result_play_count>=1
    && typeof answer.is_first_play==='boolean' && typeof answer.is_new_best==='boolean';
}

export function createReceiptResultQueue({storage,finish,report=()=>{},now=Date.now}) {
  let active;
  const waits=new Map();
  function preserve(owner,score) {
    const r=normalizeReceiptOwner(owner);
    if(r.displayName===null)return true;
    if(!Number.isInteger(score)||score<0||score>100000000)throw new TypeError('Invalid result score');
    const key=prefix+r.id, current=storage.getItem(key);
    const value=JSON.stringify({owner:r,score,terminal:false});
    if(current!==null) {
      const old=JSON.parse(current);
      if(old.owner?.submissionId!==r.submissionId||old.score!==score)throw new Error('Conflicting pending result');
      return true;
    }
    storage.setItem(key,value);
    return storage.getItem(key)===value;
  }
  function hasPending() {
    try {for(let i=0;i<storage.length;i++)if(storage.key(i)?.startsWith(prefix))return true;}catch(e){report(e);}
    return false;
  }
  function counts({only=null}={}) {
    const result={ready:0,terminal:0};
    try {
      for(let i=0;i<storage.length;i++){
        const k=storage.key(i);
        if(!k?.startsWith(prefix)||(only!==null&&k!==prefix+only))continue;
        try{
          const x=JSON.parse(storage.getItem(k));
          if(!x||normalizeReceiptOwner(x.owner).id!==k.slice(prefix.length))continue;
          if(x.terminal)result.terminal+=1;else result.ready+=1;
        }catch(e){report(e);}
      }
    } catch(e){report(e);}
    return result;
  }
  function drain({only=null}={}) {
    if(active)return active;
    active=(async()=>{
      const keys=[];
      for(let i=0;i<storage.length;i++){const k=storage.key(i);if(k?.startsWith(prefix)&&(only===null||k===prefix+only)) keys.push(k);}
      let tried=0;
      for(const key of keys){
        const previous=waits.get(key);
        if(previous?.due>now())continue;
        const raw=storage.getItem(key);
        if(raw===null)continue;
        try{
          const item=JSON.parse(raw), owner=normalizeReceiptOwner(item.owner);
          if(item.terminal||key!==prefix+owner.id||!Number.isInteger(item.score)||item.score<0||item.score>100000000)continue;
          if (tried>=10)break;
          tried+=1;
          const answer=await finish({id:owner.id,submissionId:owner.submissionId,score:item.score});
          if(confirmsFinish(answer,owner,item.score)) {
            if(storage.getItem(key)===raw)storage.removeItem(key);
            waits.delete(key);continue;
          }
          if(answer?.status==='invalid' && answer.accepted!==true
              && ['invalid_input','receipt_owner','result_conflict','result_identity_conflict'].includes(answer.reason)) {
            if(storage.getItem(key)===raw)storage.setItem(key,JSON.stringify({...item,terminal:true}));
            waits.delete(key);report(new Error(answer.reason??'Receipt rejected'));continue;
          }
          const attempt=(previous?.attempt??0)+1;
          const delay=Number(answer?.retry_after_seconds);
          waits.set(key,{attempt,due:now()+Math.max(Number.isFinite(delay)?Math.min(900,Math.max(0,delay))*1000:0,Math.min(900000,15000*2**Math.min(6,attempt)))});
        }catch(e){
          const attempt=(previous?.attempt??0)+1;
          waits.set(key,{attempt,due:now()+Math.min(900000,15000*2**Math.min(6,attempt))});
          report(e);
        }
      }
    })().catch(report).finally(()=>active=undefined);
    return active;
  }
  return Object.freeze({preserve,drain,hasPending,counts});
}
