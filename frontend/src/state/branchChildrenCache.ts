import { buildBranchChildrenOf, type TreeEdge } from './tree';

type BranchChildrenOf = ReadonlyMap<string, readonly string[]>;

/*
 * One adjacency table per edges array. A workspace's edges are replaced,
 * never changed in place, so every sidebar and Activity row of a workspace
 * can share one table instead of each walking all of its edges per render.
 * Each entry remembers the length it was built at, so a push into the array
 * still rebuilds it instead of serving it stale (as tree.ts's branchParentOf).
 */
const tables = new WeakMap<readonly TreeEdge[], { length: number; map: BranchChildrenOf }>();

/**
 * `buildBranchChildrenOf(edges)` (no liveness filter), built once per edges
 * array. Every caller over the same edges gets the same table: read it, never
 * change it. Its child lists are frozen to keep it that way.
 */
export function cachedBranchChildrenOf(edges: readonly TreeEdge[]): BranchChildrenOf {
  const cached = tables.get(edges);
  if (cached && cached.length === edges.length) return cached.map;
  const map = buildBranchChildrenOf(edges);
  for (const children of map.values()) Object.freeze(children);
  tables.set(edges, { length: edges.length, map });
  return map;
}

const targetSets = new WeakMap<BranchChildrenOf, ReadonlySet<string>>();

/**
 * Every node some branch edge of `edges` leads to: the nodes a walk of
 * {@link cachedBranchChildrenOf} from any root can reach, roots aside. One
 * set per table, shared like it.
 */
export function cachedBranchTargetsOf(edges: readonly TreeEdge[]): ReadonlySet<string> {
  const map = cachedBranchChildrenOf(edges);
  let targets = targetSets.get(map);
  if (!targets) {
    const all = new Set<string>();
    for (const children of map.values()) for (const id of children) all.add(id);
    targets = all;
    targetSets.set(map, targets);
  }
  return targets;
}
