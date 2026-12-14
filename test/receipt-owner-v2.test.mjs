import test from 'node:test';
import assert from 'node:assert/strict';
import {createReceiptResultQueue} from '../js/receipt-owner-v2.js';

const owner={kind:'receipt-v2',id:'11111111-1111-4111-8111-111111111111',startedAt:1,
  displayName:'same',submissionId:'22222222-2222-4222-8222-222222222222'};
const accepted={status:'accepted',accepted:true,result_display_name:'same',result_normalized_name:'same',
  result_first_score:0,result_best_score:800,result_play_count:2,is_first_play:false,is_new_best:false};

function fixture(reply) {
  const rows=new Map(),calls=[];
  const storage={get length(){return rows.size},key:i=>[...rows.keys()][i],
    getItem:k=>rows.get(k)??null,setItem:(k,v)=>rows.set(k,v),removeItem:k=>rows.delete(k)};
  let t=0;
  const q=createReceiptResultQueue({storage,now:()=>t,finish:async payload=>{
    calls.push(payload);
    return calls.length===1?reply:accepted;
  }});
  assert.equal(q.preserve(owner,500),true);
  return {q,rows,calls,at:async time=>{t=time;await q.drain()}};
}

test('incomplete or inconsistent V2 replies preserve the original named result until confirmation',async()=>{
  for(const reply of [
    {status:'accepted'}, {...accepted,accepted:false}, {...accepted,result_display_name:'other'},
    {...accepted,result_normalized_name:''}, {...accepted,result_best_score:499},
    {...accepted,result_first_score:801}, {...accepted,result_play_count:0},
    {...accepted,is_new_best:true}, {...accepted,is_new_best:1}, {...accepted,is_first_play:null},
    {status:'invalid'}, {status:'invalid',accepted:true,reason:'receipt_owner'}
  ]) {
    const {q,rows,calls,at}=fixture(reply);
    const saved=[...rows];
    await at(0);
    assert.deepEqual([...rows],saved);
    assert.deepEqual(q.counts(),{ready:1,terminal:0});
    await at(29999);
    assert.equal(calls.length,1);
    await at(30000);
    const request={id:owner.id,submissionId:owner.submissionId,score:500};
    assert.deepEqual(calls,[request,request]);
    assert.equal(rows.size,0);
  }
});

test('definitive rejection is retained without resubmission',async()=>{
  for(const reason of ['invalid_input','receipt_owner','result_conflict','result_identity_conflict']) {
    const {q,calls,at}=fixture({status:'invalid',reason});
    await at(0);
    await at(30000);
    assert.equal(calls.length,1);
    assert.deepEqual(q.counts(),{ready:0,terminal:1});
  }
});

test('a genuine new best, a tie and a prior higher best remain valid',async()=>{
  for(const [is_new_best,result_best_score] of [[true,500],[false,500],[false,800]]) {
    const {q,rows,at}=fixture({...accepted,is_new_best,result_best_score});
    await at(0);
    assert.deepEqual(q.counts(),{ready:0,terminal:0});
    assert.equal(rows.size,0);
  }
});
