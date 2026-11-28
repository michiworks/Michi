/**
 * The backend's reads (server.ts): the service the routes use, with
 * Background work's model, and on this computer the automatic reads, which
 * look at Today's CRs each time the Companion's items change.
 *
 * The review sources provider registers itself as the loader
 * (registerReviewReadSourceLoader); until it does, a read answers 503
 * no_source_provider.
 */

import { LOCAL_AGENT_OWNER_ID } from '../../agentOwner';
import { log } from '../../logger';
import { reviewLog, reviewReadStore } from '../host';
import { companionEvents } from '../../companion/delivery';
import { listOpenItems, upsertItem } from '../../companion/repository';
import { effectiveCrAlias, getCompanionSettings } from '../../companion/settings';
import { autoReadCandidates, AutoReviewReads } from './autoRead';
import { countAutoReviewReads, latestCrReviewRead } from './repository';
import { backgroundReviewModel } from './runtimeModel';
import { ReviewReadService } from 'michi-review';
import type { ReviewReadSourceLoader } from 'michi-review';

let registeredLoader: ReviewReadSourceLoader | null = null;

/** The review sources provider's hook: the loader every read uses from now on. */
export function registerReviewReadSourceLoader(loader: ReviewReadSourceLoader | null): void {
  registeredLoader = loader;
}

export interface RunningReviewReads {
  service: ReviewReadService;
  /** After every prefs write: the automatic reads' switch. */
  applyPrefs(prefs: Record<string, unknown> | null): void;
  stop(): void;
}

/** A Today item saying automatic reads stopped, where the Companion says a source failed. */
function raiseAlert(message: string): void {
  const now = Date.now();
  try {
    const { change } = upsertItem({
      source: 'system', subtype: 'system_source_error', itemKey: 'system:review:auto-read', version: `halted:${now}`,
      bucket: 'fyi', severity: 'silent', title: message, summary: 'Turn automatic reads off and on again to retry',
      target: { kind: 'settings' }, facts: { source: 'cr', error: 'review_auto_read' }, observedAt: now,
    }, now);
    if (change !== 'unchanged') companionEvents.emitChanged('items');
  } catch (error) {
    log.warn('scheduler', 'automatic review reads: alert not stored', { err: error instanceof Error ? error.message : String(error) });
  }
  log.warn('scheduler', 'automatic review reads halted', { message });
}

export function bootReviewReads(options: { automatic: boolean }): RunningReviewReads {
  const service = new ReviewReadService({ loader: () => registeredLoader, model: backgroundReviewModel, store: reviewReadStore, log: reviewLog });
  if (!options.automatic) return { service, applyPrefs: () => {}, stop: () => service.stop() };
  const autoReads = new AutoReviewReads({
    ownerUserId: LOCAL_AGENT_OWNER_ID,
    service,
    viewer: () => effectiveCrAlias(getCompanionSettings()),
    latestCrRead: latestCrReviewRead,
    countToday: countAutoReviewReads,
    alert: raiseAlert,
    now: Date.now,
  });
  const unsubscribe = companionEvents.subscribe({
    changed: (event) => {
      if (event.reason !== 'items' || autoReads.state !== 'on' || !registeredLoader) return;
      try {
        autoReads.offer(autoReadCandidates(listOpenItems(Date.now())));
      } catch (error) {
        log.warn('scheduler', 'automatic review reads: offer failed', { err: error instanceof Error ? error.message : String(error) });
      }
    },
  });
  return {
    service,
    applyPrefs: (prefs) => autoReads.apply(prefs),
    stop: () => { unsubscribe(); autoReads.stop(); service.stop(); },
  };
}
