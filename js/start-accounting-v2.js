import {createReceiptOutbox,createReceiptBatchClient} from './start-receipt-outbox-v2.js';

// Do not activate until server admission, period/lifetime reader, and immutable
// owner family in saved run + pending result are independently verified.
export const START_RECEIPT_BATCH_V2 = false;
const uuidV4=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PREFIX='sainome-receipt-start-v2:';

export function createSainomeStartAccountingV2({indexedDB,keyRange,uuid,rpc,storage,now=Date.now,
 online=()=>true,report=()=>{}}) {
 const client=createReceiptBatchClient({outbox:createReceiptOutbox({indexedDB,keyRange,uuid}),
   transport:data=>rpc('sainome_start_batch_v2',data), uuid, now, online, onError:report});
 const pending=new Map();let inFlight;
 function recover() {
   try{
     for(let i=0;i<storage.length;i++){
       const key=storage.key(i);
       if(!key?.startsWith(PREFIX)||pending.has(key))continue;
       const x=JSON.parse(storage.getItem(key));
       if(!x||x.owner!=='receipt-v2'||key!==PREFIX+x.id||!uuidV4.test(x.id)||!Number.isSafeInteger(x.time))continue;
       pending.set(key,x);
     }
   }catch(e){report(e);}
 }
 async function journal({id,displayName,startedAt=now()}) {
   if(!uuidV4.test(id??'')||!Number.isSafeInteger(startedAt)||startedAt<0)
     throw new TypeError('invalid start receipt identity or timestamp');
   const key=PREFIX+id; recover();
   if(pending.has(key)) {
     if ((await client.getStatus(id)).known)return true;
     try {return storage.getItem(key)!==null;} catch(e){report(e);return false;}
   }
   // Write ingress synchronously before opening IndexedDB so midnight/reload
   // between event and first async operation cannot change the recorded day.
   const x={owner:'receipt-v2',id,time:startedAt,displayName:displayName||null};
   pending.set(key,x);
   try {storage.setItem(key,JSON.stringify(x));}
   catch(e){report(e);}
   await drain(false);
   if ((await client.getStatus(id)).known)return true;
   try {return storage.getItem(key)!==null;} catch(e){report(e);return false;}
 }
 function drain(early=false) {
   if(inFlight)return inFlight;
   inFlight=(async()=>{
     recover();
     for(const [key,x] of pending){
       await client.append(x.id,x.time,x.displayName);
       try{storage.removeItem(key);pending.delete(key);}catch(e){report(e);}
     }
     await client.flush(early);
   })().catch(e=>{report(e);return false;}).finally(()=>inFlight=undefined);
   return inFlight;
 }
 async function finish({id,submissionId,score}) {
   if(!uuidV4.test(id??'')||!uuidV4.test(submissionId??'')||!Number.isInteger(score)||score<0||score>100000000)
     return {status:'invalid',reason:'invalid_input'};
   await drain(true);
   if(!await client.ensureReceipt(id))return {status:'retry',reason:'receipt_pending'};
   const r=await client.getStatus(id);
   return rpc('sainome_finish_receipt_v2',{p_producer_id:r.producerId,p_play_id:id,p_submission_id:submissionId,p_score:score});
 }
 return Object.freeze({journal,finish,drain});
}
