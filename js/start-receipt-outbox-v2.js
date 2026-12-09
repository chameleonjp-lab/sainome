import {planRolloutRecovery} from './rollout-recovery-decision.js';
// Receipt-preserving sender adapted from Chinchiro for Sainome.
const uuidV4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const max = 2147483647;
const minute = 60_000;
const request = q => new Promise((yes,no)=>{q.onsuccess=()=>yes(q.result);q.onerror=()=>no(q.error);});
export function playDayJst(t) {
  if (!Number.isFinite(t) || t<0 || t>253402214399999) throw new TypeError('Invalid start timestamp');
  return new Date(t + 9*60*minute).toISOString().slice(0,10);
}
export function createReceiptOutbox({indexedDB, keyRange, uuid, dbName='sainome-start-receipts:v2'}) {
  let opening;
  const open = async () => {
    if (!opening) {
      opening = (async () => {
        const q = indexedDB.open(dbName,1);
        q.onupgradeneeded=()=>{
          const db=q.result;
          db.createObjectStore('meta');
          db.createObjectStore('entries',{keyPath:'seq'}).createIndex('id','id',{unique:true});
        };
        return request(q);
      })();
    }
    try { return await opening; } catch (e) { opening=undefined; throw e; }
  };
  async function tx(work) {
    const transaction=(await open()).transaction(['meta','entries'],'readwrite');
    const done=new Promise((yes,no)=>{
      transaction.oncomplete=yes;
      transaction.onabort=()=>no(transaction.error??new Error('Start transaction aborted'));
    });
    const action=work(transaction.objectStore('meta'),transaction.objectStore('entries'))
      .catch(e=>{try {transaction.abort();} catch {} throw e;});
    return (await Promise.all([action,done]))[0];
  }
  return {
    append(id, startedAt, displayName=null) {
      if (typeof id!=='string' || !uuidV4.test(id)) throw new TypeError('Invalid receipt UUID');
      const day=playDayJst(startedAt);
      return tx(async(m,e)=>{
        const old=await request(e.index('id').get(id)); if(old) return old;
        const meta=await request(m.get('s'))??{producer:uuid(),last:0,ack:0,due:0,failures:0};
        if(!uuidV4.test(meta.producer)||meta.last>=max) throw new Error('Invalid or exhausted receipt stream');
        if(meta.last===(meta.recovery?.localAck??meta.ack)) meta.due=Math.max(meta.due,startedAt+minute);
        const row={seq:++meta.last,id,day,displayName};
        await request(e.add(row));await request(m.put(meta,'s'));return row;
      });
    },
    getStatus(id) {
      return tx(async (m,e)=>{
        const row=await request(e.index('id').get(id)); if(!row) return {known:false,accepted:false};
        const meta=await request(m.get('s'));return {known:true,accepted:!row.held && row.seq<=(meta.recovery?.localAck??meta.ack),producerId:meta.producer};
      });
    },
    claim(now,force,owner) {
      return tx(async(m,e)=>{
        const meta=await request(m.get('s'));
        const named=force==='named-result';
        const early=force===true || named;
        // Lifecycle flush may start an idle stream, but must not bypass a recent receipt.
        // An explicit result may need the receipt first; it still respects failure backoff.
        const localAck=meta?.recovery?.localAck??meta?.ack;
        const stoppedBeforeRollout=meta?.terminal==='before_rollout' && meta.rolloutProbeClosed!==true;
        const recovering=meta?.recovery && meta.terminal==='rollout-recovery';
        if(!meta || meta.last<=localAck || (meta.terminal && !recovering && !stoppedBeforeRollout) || meta.leaseUntil>now ||
            (!named && meta.lastAcceptedAt!==undefined && now<meta.lastAcceptedAt+minute) ||
            (meta.due>now && (!early || meta.failures>0 || meta.partialWait===true))) return null;
        const localFirst=localAck+1;
        const first=localFirst-(meta.recovery?.excluded??0);
        const rows=await request(e.getAll(keyRange.lowerBound(localFirst),meta.recovery?.prefix??30));
        if(rows.length===0 || rows[0].seq!==localFirst ||
            rows.some((row,i)=>row.seq!==localFirst+i)) throw new Error('Start journal has a sequence gap');
        meta.owner=owner;meta.leaseUntil=now+20_000;
        await request(m.put(meta,'s'));return {owner,producer:meta.producer,first,rows,stoppedBeforeRollout};
      });
    },
    settle(sent, data, now, random) {
      return tx(async(m,e)=>{
        const s=await request(m.get('s'));if(!s||s.owner!==sent.owner||s.producer!==sent.producer) return false;
        const flow=s.recovery;
        const localAck=flow?.localAck??s.ack;
        const excluded=flow?.excluded??0;
        const decision=planRolloutRecovery(sent,data,{owner:s.owner,producer:s.producer,serverAck:localAck-excluded});
        s.owner=null;s.leaseUntil=0;
        if(decision) {
          const moving=flow??{localAck,excluded};
          if(decision.action==='hold-first') {
            const row=await request(e.get(decision.seq));
            if(!row||row.seq!==localAck+1||row.id!==decision.id||row.day!==decision.day) throw new Error('Recovery journal changed');
            await request(e.put({...row,held:'before_rollout'}));
            moving.localAck++;moving.excluded++;delete moving.prefix;
          } else {
            moving.prefix=decision.count;
          }
          // Old tabs still append but must never send remapped slots or see held rows as accepted.
          s.terminal='rollout-recovery';s.recovery=moving;
          s.partialWait=true;s.failures=1;s.due=Math.max(now+minute,retryAt(now,0,data,random));
          await request(m.put(s,'s'));return false;
        }
        const serverAck=data?.accepted_through;
        if(data?.status==='accepted' && Number.isSafeInteger(serverAck) && serverAck>=localAck-excluded && serverAck<=s.last-excluded) {
          const lastSent=sent.rows.at(-1).seq;
          // Another tab can append while this packet is in flight. Only this packet
          // can prove its own prefix, even if the reply exposes a higher cursor.
          const ack=Math.min(serverAck+excluded,lastSent);
          const progressed=ack>localAck; const complete=ack>=s.last;
          const partial=ack<lastSent;
          if(sent.stoppedBeforeRollout && progressed) {
            s.terminal=flow?'rollout-recovery':null;
            delete s.rolloutProbeClosed;
          }
          if(flow) {
            flow.localAck=ack;
            if(flow.prefix && progressed) {
              flow.prefix-=ack-localAck;
              if(flow.prefix===0) delete flow.prefix;
            }
          } else s.ack=ack;
          if(progressed)s.lastAcceptedAt=now;
          const previousFailures=s.partialWait===true?0:s.failures;
          s.partialWait=partial&&progressed;
          // Keep a nonzero marker during the hold so installed older tabs also honor due.
          // Only genuine no-progress events grow the new client's failure backoff.
          s.failures=progressed?(s.partialWait?1:0):previousFailures+1;
          s.due=complete?0:s.partialWait
            ?Math.max(now+minute,retryAt(now,0,data,random))
            :partial?retryAt(now,s.failures,data,random):now+minute;
          await request(m.put(s,'s'));return progressed;
        }
        if(data?.status==='invalid'&&['invalid_input','slot_conflict','receipt_conflict',
          'before_rollout'].includes(data.reason)) {
          s.terminal=data.reason;
          // An old or ambiguous permanent rejection never shifts sequence numbers.
          if(data.reason==='before_rollout') s.rolloutProbeClosed=true;
          await request(m.put(s,'s'));return false;
        }
        s.failures=(s.partialWait===true?0:s.failures)+1;
        s.partialWait=false;s.due=retryAt(now,s.failures,data,random);
        await request(m.put(s,'s'));return false;
      });
    },
  };
}
function retryAt(now, attempt, data, random) {
  const jitter=0.75+Math.max(0,Math.min(1,random()))*0.5;
  const given=Number(data?.retry_after_seconds);
  return now+Math.max(jitter*Math.min(15*minute,15_000*2**Math.min(6,attempt)),
    Number.isFinite(given)?Math.min(3600,Math.max(0,given))*1000:0,
    data?.status==='disabled'?5*minute:0);
}
export function createReceiptBatchClient({outbox,transport,uuid,now=Date.now,online=()=>true,random=Math.random,onError=()=>{}}) {
  let active;
  async function flush(force=false) {
    if(active||!online()) return active;
    active=(async()=>{
      const sent=await outbox.claim(now(),force,uuid()); if(!sent) return false;
      let reply;
      try {
        reply=await transport({
          p_producer_id:sent.producer,p_from:sent.first,
          p_ids:sent.rows.map(x=>x.id),p_days:sent.rows.map(x=>x.day),p_names:sent.rows.map(x=>x.displayName)
        });
      } catch { reply={status:'retry'}; }
      return outbox.settle(sent,reply,now(),random);
    })().catch(error=>{onError(error);return false;}).finally(()=>{active=undefined;});
    return active;
  }
  return {
    append:outbox.append,getStatus:outbox.getStatus,flush,
    async ensureReceipt(id) {
      for(let i=0;i<2;i++){
        const status=await outbox.getStatus(id);
        if(status.accepted || !status.known) return status.accepted;
        if(!await flush('named-result')) break;
      }
      return (await outbox.getStatus(id)).accepted;
    }
  };
}
