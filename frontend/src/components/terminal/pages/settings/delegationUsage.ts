import type { DelegationUsageV1 } from '../../../../services/api/delegationPolicies';
import { largestParts, type SummaryPart } from './summaryParts';

/** The routes Settings › Delegation names in its bar; the rest are Other. */
const NAMED_ROUTES = 5;
const sum = (counts: readonly number[]) => counts.reduce((total, count) => total + count, 0);

/**
 * The last 7 days of Runs by route, for the bar on Settings › Delegation:
 * the busiest routes, then Other for the rest and for Runs of a route that
 * is gone. Null when there is nothing to draw: no usage, or no Runs.
 */
export function usageParts(routes: ReadonlyArray<{ key: number; taskClass: string; label: string }>, usage: DelegationUsageV1 | null): { total: number; parts: SummaryPart[] } | null {
  if (!usage) return null;
  const total = Object.values(usage.byTaskClass).reduce((all, counts) => all + sum(counts), 0);
  if (total === 0) return null;
  const { parts } = largestParts(routes.map((route) => ({ key: String(route.key), label: route.label.trim() || 'Untitled route', count: sum(usage.byTaskClass[route.taskClass] ?? []) })), NAMED_ROUTES);
  const other = total - parts.reduce((all, part) => all + part.count, 0);
  return { total, parts: other > 0 ? [...parts, { key: 'other', label: 'Other', count: other }] : parts };
}
