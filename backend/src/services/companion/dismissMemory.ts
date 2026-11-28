import { createHash } from 'node:crypto';
import { companionGroupMatches, type CompanionCardKind, type CompanionRememberedChoice } from 'michi-shared';
import { companionMemoryRows, upsertCompanionMemory } from '../memory/memoryRepository';
import { announceMemoryChanges } from '../memory/memoryService';
import { memoryDay } from '../memory/memoryRefs';
import { withoutCredentials } from '../memory/secrets';
import { localMidnightInDays } from '../memory/validity';
import { invalidRequest, notFound } from './errors';
import { COMPANION_OWNER, companionTransaction, deleteTodayGroup, listOpenItems, listTodayGroups } from './repository';
import { inertText } from './sources/common';

function normalized(value: unknown): string {
  return String(value ?? '').normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

/** Only validated card payloads reach this function. Direction and workspace distinguish opposite or unrelated changes. */
function proposalSubject(kind: CompanionCardKind, payload: Record<string, unknown>): string {
  let subject: unknown;
  switch (kind) {
    case 'conversation.start': subject = [payload.workspaceId, normalized(payload.title)]; break;
    case 'goal.add': case 'reminder.add': subject = normalized(payload.text); break;
    case 'goal.update': case 'goal.remove': subject = payload.goalId; break;
    case 'pipeline.watch': subject = ['add', 'remove'].map((direction) => [...(payload[direction] as string[] ?? [])].sort()); break;
    case 'watch.add': subject = [payload.itemId, payload.until]; break;
    case 'watches.update': subject = [
      ((payload.add as Array<{ kind?: unknown; subject?: unknown }> | undefined) ?? []).map((watch) => `${String(watch.kind)}:${String(watch.subject)}`).sort(),
      [...(payload.remove as string[] ?? [])].sort(),
    ]; break;
    case 'source.update': subject = [payload.source, payload.enabled]; break;
    case 'session.send': subject = payload.nodeId; break;
    case 'rules.update': subject = 'rules'; break;
    case 'group.add': subject = [payload.basis, payload.match]; break;
  }
  return `proposal:${kind}:${createHash('sha256').update(JSON.stringify(subject)).digest('hex')}`;
}

export function checkProposalMemory(kind: CompanionCardKind, payload: Record<string, unknown>, now: number): void {
  const blocked = companionMemoryRows(COMPANION_OWNER, now, { material: true, subject: proposalSubject(kind, payload), limit: 1 })[0];
  if (blocked) throw invalidRequest(`The user turned this proposal down${blocked.record.validUntil ? ` until ${memoryDay(blocked.record.validUntil)}` : ''}.`);
  if (kind === 'group.add' && companionMemoryRows(COMPANION_OWNER, now, { material: false, subject: `group-basis:${payload.basis}`, limit: 1 }).length) {
    throw invalidRequest(`The user chose to stop grouping by ${payload.basis}.`);
  }
}

export function rememberProposal(kind: CompanionCardKind, payload: Record<string, unknown>, summary: string, now: number,
  itemIds: string[] = typeof payload.itemId === 'string' ? [payload.itemId] : []): CompanionRememberedChoice | undefined {
  const text = Array.from(inertText(withoutCredentials(summary)).replace(/\s+/gu, ' ').trim()).slice(0, 200).join('');
  const record = upsertCompanionMemory({ ownerUserId: COMPANION_OWNER, sourceRef: proposalSubject(kind, payload),
    body: `Turned down: ${text}`, sourceRisk: 'untrusted', validUntil: kind === 'group.add' && !itemIds.length ? now : localMidnightInDays(now, 14), now, itemIds });
  if (record) announceMemoryChanges([record], record.version === 1 ? 'created' : 'updated');
  return record ? { id: record.id, until: record.validUntil ?? null, version: record.version } : undefined;
}

export function disbandTodayGroup(id: string, stopGrouping: boolean, now: number): CompanionRememberedChoice | undefined {
  return companionTransaction(() => {
    const group = listTodayGroups().find((entry) => entry.id === id);
    if (!group || !deleteTodayGroup(id)) throw notFound('The group has already been removed');
    if (stopGrouping) {
      const record = upsertCompanionMemory({ ownerUserId: COMPANION_OWNER, sourceRef: `group-basis:${group.basis}`,
        body: `Do not group On your plate by ${group.basis}.`, sourceRisk: null, validUntil: null, now });
      if (!record) throw invalidRequest('Memory is off. Turn it on to keep this grouping preference.');
      announceMemoryChanges([record], record.version === 1 ? 'created' : 'updated');
      return { id: record.id, until: null, version: record.version };
    }
    const members = listOpenItems(now).filter((item) => companionGroupMatches(group, item, now));
    return rememberProposal('group.add', { ...group }, `Disbanded the group “${group.name}”`, now, members.map((item) => item.id));
  });
}
