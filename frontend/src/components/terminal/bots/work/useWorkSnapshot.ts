import { useSyncExternalStore } from 'react';
import type { BotsSnapshot } from 'michi-shared';
import { getWorkStore, subscribeWorkStore } from '../../../../state/bots/workStore';

const snapshot = () => getWorkStore().snapshot;

/** The whole of it, for a component that draws from a snapshot; it renders on every change. */
export const useWorkSnapshot = (): BotsSnapshot => useSyncExternalStore(subscribeWorkStore, snapshot, snapshot);
