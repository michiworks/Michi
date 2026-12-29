import type { ToolCallState } from '../../../state/chatTypes';
import type { BucketKey, PhraseKind } from './toolKind';
import { KINDS, toolKind } from './toolKind';
import { failedToolCount } from './toolStatus';
import { toolPhrase } from './toolPhrase';

function pluralize(noun: string, count: number): string {
  if (count === 1) return noun;
  return `${noun}s`;
}

/** Phrase order for the agent block header: changes first, then commands
 *  and delegation, then lookups, so a long run's edits survive truncation. */
const WORK_PHRASE_ORDER: ReadonlyArray<BucketKey | 'subagent'> = [
  'edit', 'write', 'bash', 'subagent', 'grep', 'read', 'glob', 'unknown',
];
const WORK_SUMMARY_MAX_PHRASES = 3;

/**
 * What an agent block did, for its collapsed header: "Edited 3 files, ran 5
 * commands, read 12 files". `visible` is what the block shows
 * (subagentPresentation.ownGroupTools); `failed` counts among them so the
 * caller can color it apart.
 */
export function summarizeWork(visible: readonly ToolCallState[]): { text: string; failed: number } {
  const failed = failedToolCount(visible);
  if (visible.length === 0) return { text: '', failed };

  const counts = new Map<PhraseKind, number>();
  for (const tool of visible) {
    const key = toolKind(tool);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  // A lone tool we can't classify says what it did, as everywhere else, not "used 1 tool".
  if (visible.length === 1 && counts.has('unknown')) {
    return { text: toolPhrase(visible[0]).text, failed };
  }

  const phrases: string[] = [];
  let rest = 0;
  for (const key of WORK_PHRASE_ORDER) {
    const count = counts.get(key);
    if (!count) continue;
    if (phrases.length === WORK_SUMMARY_MAX_PHRASES) {
      rest += count;
      continue;
    }
    phrases.push(`${KINDS[key].verb} ${count} ${pluralize(KINDS[key].noun, count)}`);
  }
  if (rest > 0) phrases.push(`+${rest} more`);
  const text = phrases.join(', ');
  return { text: text.charAt(0).toUpperCase() + text.slice(1), failed };
}
