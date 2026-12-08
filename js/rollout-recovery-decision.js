// A rejection is not an acknowledgement. Only act on the specific row of the claimed packet.
export function planRolloutRecovery(sent, reply, current) {
  if (reply?.status !== 'invalid' || reply.reason !== 'before_rollout'
      || !sent?.rows?.length || sent.owner !== current.owner
      || sent.producer !== current.producer || !Number.isSafeInteger(current.serverAck)) return null;
  const {accepted_through: cursor, rejected_slot: slot, first_play_day: day} = reply;
  if (!Number.isSafeInteger(cursor) || cursor < current.serverAck || cursor >= slot
      || sent.first !== current.serverAck + 1
      || !Number.isSafeInteger(slot) || slot < sent.first || slot >= sent.first + sent.rows.length
      || typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const ms=Date.parse(day+'T00:00:00Z');
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0,10)!==day) return null;
  const ix=slot-sent.first;
  const rejected=sent.rows[ix];
  if (!rejected || rejected.day>=day || sent.rows.slice(cursor-sent.first+1,ix).some(row=>row.day<day)) return null;
  return ix===0
    ? {action:'hold-first', id:rejected.id, seq:rejected.seq, day:rejected.day}
    : {action:'send-prefix', count:ix};
}
