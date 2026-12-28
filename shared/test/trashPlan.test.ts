import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planTrim, planTrash, planRestoreGroup, planRelabelGroup, planTrashOperation, type TrashState, type TrashPlanResult, type TrashNode } from '../src/trashPlan';

function node(id: string, parentId: string | null, createdAt = 1): TrashNode {
  return { id, parentId, createdAt, treeId: 'tree', deletedAt: null, groupId: null, trimSnapshot: null };
}
function initial(): TrashState {
  return { nodes: [node('R', null), node('B', 'R', 2), node('A', 'R', 2), node('C', 'A', 3)],
    trees: [{ id: 'tree', rootId: 'R', createdAt: 1 }], activeTreeId: 'tree',
    branches: [{ source: 'R', target: 'A' }, { source: 'R', target: 'B' }, { source: 'A', target: 'C' }] };
}
function apply(state: TrashState, result: TrashPlanResult): TrashState {
  assert.equal(result.ok, true, JSON.stringify(result));
  const p = result.plan;
  return { nodes: state.nodes.map(n => p.nodes.find(x => x.id === n.id) ?? n),
    branches: [...state.branches.filter(e => !p.branchesRemoved.some(x => x.source === e.source && x.target === e.target)), ...p.branchesAdded],
    trees: [...state.trees.filter(t => !p.treesRemoved.includes(t.id)).map(t => p.treesUpdated.find(x => x.id === t.id) ?? t), ...p.treesCreated],
    activeTreeId: p.activeTreeId };
}
function invariant(state: TrashState) {
  const nodes = new Map(state.nodes.map(n => [n.id, n]));
  for (const n of state.nodes.filter(n => n.deletedAt === null)) {
    const seen = new Set<string>(); let root = n;
    while (root.parentId) {
      assert.ok(!seen.has(root.id), `cycle at ${root.id}`); seen.add(root.id);
      const parent = nodes.get(root.parentId)!;
      assert.ok(parent && parent.deletedAt === null, `dead parent for ${root.id}`);
      assert.equal(parent.treeId, n.treeId);
      assert.equal(state.branches.filter(e => e.source === parent.id && e.target === root.id).length, 1);
      root = parent;
    }
    assert.equal(state.trees.filter(t => t.rootId === root.id && t.id === n.treeId).length, 1);
  }
  for (const tree of state.trees) {
    const root = nodes.get(tree.rootId)!;
    assert.ok(root, 'a tree names a node');
    if (root.deletedAt !== null) assert.ok(!state.nodes.some(n => n.deletedAt === null && n.treeId === tree.id), `live node in ${tree.id}, whose root is deleted`);
    else assert.ok(root.parentId === null && root.treeId === tree.id);
  }
  for (const edge of state.branches) {
    if (nodes.get(edge.source)?.deletedAt === null && nodes.get(edge.target)?.deletedAt === null)
      assert.equal(nodes.get(edge.target)?.parentId, edge.source);
  }
  assert.ok(state.activeTreeId === null || state.trees.some(t => t.id === state.activeTreeId));
}

test('successive root trims restore the current root beneath the former root', () => {
  const source = initial();
  let state = source;
  const original = JSON.stringify(source);
  state = apply(state, planTrim(state, 'R', 'trim-r', 10));
  assert.equal(state.trees[0].rootId, 'A');
  assert.equal(state.nodes.find(n => n.id === 'R')!.treeId, 'tree');
  state = apply(state, planTrim(state, 'A', 'trim-a', 11));
  state = apply(state, planRestoreGroup(state, 'trim-r', 12));
  assert.equal(state.trees[0].rootId, 'R');
  assert.equal(state.nodes.find(n => n.id === 'B')!.parentId, 'R');
  invariant(state);
  assert.equal(JSON.stringify(source), original, 'input stays immutable');
});

test('restoring a former root takes the current root even when its creation time sorts later', () => {
  let state: TrashState = { nodes: [node('R', null, 10), node('A', 'R', 2), node('C', 'A', 3)],
    branches: [{ source: 'R', target: 'A' }, { source: 'A', target: 'C' }],
    trees: [{ id: 'tree', rootId: 'R', createdAt: 1 }], activeTreeId: 'tree' };
  state = apply(state, planTrim(state, 'R', 'r', 20));
  state = apply(state, planTrim(state, 'A', 'a', 21));
  state = apply(state, planRestoreGroup(state, 'r', 22));
  assert.equal(state.nodes.find(n => n.id === 'C')!.parentId, 'R');
  assert.equal(state.trees[0].rootId, 'R');
  invariant(state);
});

test('an operation plans as the function it names', () => {
  const state = apply(initial(), planTrashOperation(initial(), { type: 'node.trim', id: 'A', group_id: 'g', at: 5 }));
  assert.deepEqual(state, apply(initial(), planTrim(initial(), 'A', 'g', 5)));
  assert.deepEqual(planTrashOperation(initial(), { type: 'node.trash', id: 'A', group_id: 'g', at: 5 }), planTrash(initial(), 'A', 'g', 5));
  assert.deepEqual(planTrashOperation(state, { type: 'trash.relabel', id: 'g', group_id: 'arch-g', at: 6 }), planRelabelGroup(state, 'g', 'arch-g', 6));
  assert.deepEqual(planTrashOperation(state, { type: 'trash.restore', id: 'g', at: 6 }), planRestoreGroup(state, 'g', 6));
});

test('trash follows live branch edges and stops at already-deleted children', () => {
  let state = initial();
  state = { ...state, nodes: [...state.nodes, { ...node('D', 'B'), deletedAt: 1, groupId: 'old' }, node('E', 'D')],
    branches: [...state.branches, { source: 'B', target: 'D' }, { source: 'D', target: 'E' }] };
  const result = planTrash(state, 'B', 'new', 10);
  assert.ok(result.ok);
  if (result.ok) assert.deepEqual(result.plan.nodes.filter(n => n.groupId === 'new').map(n => n.id), ['B']);
});

test('tree recreation, active selection, deleted children, refusals and replay', () => {
  let state: TrashState = { nodes: [node('R', null), { ...node('D', 'R'), deletedAt: 1, groupId: 'old' }], branches: [{ source: 'R', target: 'D' }], trees: [{ id: 'tree', rootId: 'R', createdAt: 1 }], activeTreeId: 'tree' };
  state = apply(state, planTrim(state, 'R', 'trim-r', 10));
  assert.equal(state.nodes[1].parentId, 'R');
  assert.ok(state.nodes.every(n => n.treeId === null));
  assert.equal(state.trees.length, 0);
  assert.deepEqual(planTrim(state, 'R', 'other', 20), { ok: false, reason: 'already_deleted' });
  assert.deepEqual(apply(state, planTrim(state, 'R', 'trim-r', 30)), state);
  assert.deepEqual(planTrim(state, 'missing', 'g', 20), { ok: false, reason: 'node_missing' });
  assert.deepEqual(planRestoreGroup(state, 'missing', 20), { ok: false, reason: 'group_missing' });
  state = apply(state, planRelabelGroup(state, 'trim-r', 'arch-r', 20));
  assert.equal(state.nodes[0].deletedAt, 20);
  assert.ok(state.nodes[0].trimSnapshot);
  state = apply(state, planRestoreGroup(state, 'arch-r', 30));
  assert.equal(state.activeTreeId, 'tree');
  invariant(state);
  const extra: TrashState = { ...state, nodes: [...state.nodes, { ...node('X', null), treeId: 'other' }], trees: [...state.trees, { id: 'other', rootId: 'X', createdAt: 2 }], activeTreeId: 'other' };
  state = apply(extra, planTrim(extra, 'R', 'g', 31));
  state = apply(state, planRestoreGroup(state, 'g', 32));
  assert.equal(state.activeTreeId, 'other');
});

test('deleted children follow a promoted root or the live parent of a middle trim', () => {
  const dead = { ...node('D', 'R'), deletedAt: 1, groupId: 'old' };
  let state = initial();
  state = { ...state, nodes: [...state.nodes, dead] };
  state = apply(state, planTrim(state, 'R', 'root', 10));
  assert.equal(state.nodes.find(n => n.id === 'D')!.parentId, 'A');
  state = apply(state, planTrim(state, 'A', 'middle', 11));
  assert.equal(state.nodes.find(n => n.id === 'D')!.parentId, 'B');
  state = apply(state, planRestoreGroup(state, 'old', 12));
  invariant(state);

  state = initial();
  state = { ...state, nodes: [...state.nodes, { ...dead, parentId: 'A' }] };
  state = apply(state, planTrim(state, 'A', 'middle', 11));
  assert.equal(state.nodes.find(n => n.id === 'D')!.parentId, 'R');
});

test('a plan touches only the conversation it is about, and leaves old deleted ones as they are', () => {
  const old = (id: string, parentId: string | null): TrashNode => ({ ...node(id, parentId), treeId: 'old', deletedAt: 1, groupId: 'del-old' });
  const state: TrashState = { ...initial(),
    nodes: [...initial().nodes, old('OR', null), old('OA', 'OR')],
    branches: [...initial().branches, { source: 'OR', target: 'OA' }],
    trees: [...initial().trees, { id: 'old', rootId: 'OR', createdAt: 1 }] };
  for (const result of [planTrim(state, 'R', 'g', 9), planTrim(state, 'A', 'g', 9), planTrash(state, 'R', 'g', 9)]) {
    assert.ok(result.ok);
    if (!result.ok) return;
    const { plan } = result;
    assert.ok(![...plan.nodes.map(n => n.id), ...plan.branchesRemoved.map(e => e.source)].some(id => id.startsWith('O')));
    assert.ok(!plan.treesRemoved.includes('old') && !plan.treesUpdated.some(t => t.id === 'old'));
  }
  const back = apply(state, planRestoreGroup(state, 'del-old', 20));
  invariant(back);
  assert.deepEqual(back.trees, state.trees, 'the old conversation returns to its own tree');
  assert.deepEqual(back.branches, state.branches);
});

test('deleting a whole conversation keeps its tree; restoring it changes nothing else', () => {
  const state = initial();
  const deleted = apply(state, planTrash(state, 'R', 'g', 9));
  assert.deepEqual(deleted.trees, state.trees);
  assert.equal(deleted.nodes.every(n => n.deletedAt === 9), true);
  assert.deepEqual(apply(deleted, planRestoreGroup(deleted, 'g', 20)), state);
});

test('a branch deleted before its parent comes back while the parent is deleted, and the parent after it', () => {
  let state = initial();
  state = apply(state, planTrash(state, 'C', 'c', 9));
  state = apply(state, planTrash(state, 'R', 'r', 10));
  state = apply(state, planRestoreGroup(state, 'c', 11));
  invariant(state);
  assert.equal(state.trees[0].rootId, 'C');
  state = apply(state, planRestoreGroup(state, 'r', 12));
  invariant(state);
  assert.equal(state.trees[0].rootId, 'R');
  assert.ok(state.nodes.every(n => n.deletedAt === null));
});

test('seeded lifecycle sequences preserve connectivity; restore all in arbitrary order loses no node', () => {
  let seed = 0x52f12;
  const random = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
  for (let run = 0; run < 100; run++) {
    let state = initial();
    for (let i = 0; i < 12; i++) {
      const parent = state.nodes[random(state.nodes.length)];
      const n = node(`N${i}`, parent.id, i + 5);
      state = { ...state, nodes: [...state.nodes, n], branches: [...state.branches, { source: parent.id, target: n.id }] };
    }
    for (let step = 0; step < 80; step++) {
      const groups = [...new Set(state.nodes.filter(n => n.groupId).map(n => n.groupId!))];
      const choice = random(4); const at = step + 100;
      let result: TrashPlanResult;
      if (choice >= 2 && groups.length) {
        const gid = groups[random(groups.length)];
        result = choice === 2 ? planRestoreGroup(state, gid, at)
          : planRelabelGroup(state, gid, `${gid.startsWith('arch-') ? 'trim-' : 'arch-'}${run}-${step}`, at);
      } else {
        const id = state.nodes[random(state.nodes.length)].id;
        result = choice === 0 ? planTrim(state, id, `trim-${run}-${step}`, at) : planTrash(state, id, `del-${run}-${step}`, at);
      }
      if (result.ok) state = apply(state, result);
      try { invariant(state); } catch (e) { throw new Error(`seed run ${run} step ${step}: ${String(e)}`); }
    }
    while (state.nodes.some(n => n.groupId)) {
      const groups = [...new Set(state.nodes.filter(n => n.groupId).map(n => n.groupId!))];
      state = apply(state, planRestoreGroup(state, groups[random(groups.length)], 1000));
      invariant(state);
    }
    assert.equal(state.nodes.filter(n => n.deletedAt === null).length, 16);
  }
});
