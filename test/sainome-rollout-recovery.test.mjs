import test from 'node:test';
import assert from 'node:assert/strict';
import {planRolloutRecovery as plan} from '../js/rollout-recovery-decision.js';
const owner={owner:'lease-a',producer:'sender-a',serverAck:4};
const rows=[{seq:5,id:'older',day:'2026-12-07'},{seq:6,id:'later',day:'2026-12-09'}];
const sent={...owner,first:5,rows};
const reply={status:'invalid',reason:'before_rollout',accepted_through:4,rejected_slot:5,first_play_day:'2026-12-08'};
test('holds only the confirmed old first row, with original ID and day',()=>{
 assert.deepEqual(plan(sent,reply,owner),{action:'hold-first',id:'older',seq:5,day:'2026-12-07'});
});
test('sends good prefix first; prefix is not assumed accepted',()=>{
 assert.deepEqual(plan({...sent,rows:[rows[1],rows[0]]},{...reply,rejected_slot:6},owner),{action:'send-prefix',count:1});
});
test('old server replies, unexpected offsets and wrong date claims do not move queues',()=>{
 for(const patch of [{rejected_slot:undefined},{rejected_slot:7},{rejected_slot:6},{accepted_through:5},{first_play_day:'2026-02-30'},{first_play_day:'2026-12-06'},{reason:'receipt_conflict'}]) assert.equal(plan(sent,{...reply,...patch},owner),null);
});
test('stale tab response and discontinuous server cursor cannot move queues',()=>{
 for(const patch of [{owner:'lease-b'},{producer:'sender-b'},{serverAck:3}]) assert.equal(plan(sent,reply,{...owner,...patch}),null);
 assert.equal(plan({...sent,first:4},reply,owner),null);
});

test('lost valid prefix acknowledgement can be reconfirmed without marking it accepted on rejection',()=>{
 const packet={...sent,rows:[{...rows[1],seq:5},{...rows[0],seq:6}]};
 const reject={...reply,accepted_through:5,rejected_slot:6};
 assert.deepEqual(plan(packet,reject,owner),{action:'send-prefix',count:1});
 assert.equal(plan(packet,{...reject,accepted_through:6},owner),null);
});
