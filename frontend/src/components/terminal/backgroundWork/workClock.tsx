import React, { createContext, useContext } from 'react';
import { useNow } from '../../../hooks/useNow';
import { Duration, liveDuration, settledDuration } from '../AgentLineBlocks';

/** One clock for the list, or for the item inside: only the times read it, so a tick renders no row. */
const ClockContext = createContext(0);

export function WorkClock({ ticking, children }: { ticking: boolean; children: React.ReactNode }) {
  return <ClockContext.Provider value={useNow(1_000, ticking)}>{children}</ClockContext.Provider>;
}

export function useWorkClock(): number {
  return useContext(ClockContext);
}

/**
 * Since `startedAt` while it runs, else how long it took; nothing when neither
 * is known. `minutes`: whole minutes past the first, where seconds say nothing.
 */
export function WorkTime({ active, startedAt, durationMs, minutes = false }: { active: boolean; startedAt?: number; durationMs?: number; minutes?: boolean }) {
  const now = useContext(ClockContext);
  if (active) {
    if (startedAt === undefined) return null;
    const age = Math.max(0, now - startedAt);
    return <Duration {...liveDuration(minutes && age >= 60_000 ? age - age % 60_000 : age)} />;
  }
  return durationMs === undefined ? null : <Duration {...settledDuration(durationMs)} />;
}
