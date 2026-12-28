import { API_BASE_URL } from '../../../../config/env';
import { fetchMemoryExtractionStatus, type MemoryExtractionStatus } from '../../../../services/api/memories';
import { useCachedRead } from '../../../../state/cachedRead';
import { useMemorySettingsRefresh } from '../../../../state/memory/learningStatus';
import { useSettingsResourceKey } from './useSettingsResourceKey';

/**
 * Automatic memory's status, one read for Settings › Memory and the dot on
 * its row in the navigation: Try again there clears the dot here. Read when
 * it mounts and after an agent changes memory settings; never polled.
 */
export function useMemoryLearningRead() {
  const key = useSettingsResourceKey('memory-learning', API_BASE_URL);
  const read = useCachedRead(key, async (): Promise<{ value: MemoryExtractionStatus | null }> => ({ value: await fetchMemoryExtractionStatus() }));
  useMemorySettingsRefresh(() => { void read.refresh(); });
  return { key, ...read };
}

/** Learning from conversations stopped after failures, and memory is on: Settings › Memory has something to say. */
export function useMemoryLearningStopped(): boolean {
  const status = useMemoryLearningRead().data?.value;
  return !!status && status.enabled && status.state === 'stopped';
}
