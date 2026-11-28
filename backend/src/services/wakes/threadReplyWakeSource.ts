/**
 * The send_to_thread reply as a wake source (thread_reply): a message sent
 * with wake whose target turn ended fired its wake (agents/
 * threadMessageWakes.ts fireThreadWake), which moved its record
 * (thread_message_wakes) to delivering and owed this wakes row on the sender,
 * owed to the sender's turn that asked for it. source_ref is the target turn.
 *
 * The reply is rendered at delivery from the record: the target's outcome
 * and answer, its hop and the trust it carries (renderThreadReply). A Stop of
 * the asking turn withdraws it (withdrawOnCallerStop). The record's final
 * state is written with each settle and begin of this row (wakeStore.ts
 * dualWrite); this source only reads it.
 */
import { renderThreadReply } from '../../agents/threadMessageWakes';
import { getThreadWake } from '../threadMessageWakeStore';
import type { WakeSource } from './wakeSources';

export function createThreadReplyWakeSource(): WakeSource {
  return {
    kind: 'thread_reply',
    enabled: () => true,
    withdrawOnCallerStop: true,
    stillWanted(wake) {
      const record = getThreadWake(wake.sourceRef);
      if (!record) return { state: 'undeliverable', detail: 'registration_gone' };
      // Fired and not yet settled: the reply is still owed.
      return record.state === 'delivering' ? null : { state: 'withdrawn', detail: record.detail ?? record.state };
    },
    async render(wake) {
      const record = getThreadWake(wake.sourceRef);
      if (!record) return { state: 'undeliverable', detail: 'registration_gone' };
      const reply = renderThreadReply(record);
      return typeof reply === 'string' ? { state: 'undeliverable', detail: reply } : reply;
    },
  };
}
