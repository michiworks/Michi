import { describe, expect, it, vi } from 'vitest';
import type { Project, Tree } from './chatTypes';
import { navigateToNode } from './navigateToNode';

const tree = (id: string, rootNodeId: string): Tree => ({ id, rootNodeId, createdAt: 1, lastActiveAt: 1 });

function project(id: string, overrides: Partial<Project> = {}): Project {
  return {
    id,
    name: id,
    chatIds: ['r1', 'a', 'r2', 'b', 'loose'],
    edges: [
      { source: 'r1', target: 'a' },
      { source: 'r2', target: 'b' },
    ],
    trees: [tree('t1', 'r1'), tree('t2', 'r2')],
    activeTreeId: 't1',
    createdAt: 1,
    ...overrides,
  };
}

function deps(projects: Project[], activeProjectId: string | null) {
  return {
    projects,
    activeProjectId,
    selectProject: vi.fn(),
    openPane: vi.fn(),
    openPaneInTree: vi.fn(),
    activateTree: vi.fn(),
    setFocusedNodeId: vi.fn(),
  };
}

describe('navigateToNode', () => {
  it('opens a node of the shown thread in the current slot', () => {
    const d = deps([project('w1')], 'w1');
    navigateToNode(d, 'a');
    expect(d.openPane).toHaveBeenCalledWith('a');
    expect(d.openPaneInTree).not.toHaveBeenCalled();
    expect(d.selectProject).not.toHaveBeenCalled();
    expect(d.activateTree).not.toHaveBeenCalled();
    expect(d.setFocusedNodeId).toHaveBeenCalledWith('a');
  });

  it('seeds another thread\'s slot before switching to it', () => {
    const d = deps([project('w1')], 'w1');
    navigateToNode(d, 'b');
    expect(d.openPaneInTree).toHaveBeenCalledWith('w1', 't2', 'b');
    expect(d.activateTree).toHaveBeenCalledWith('t2', 'w1');
    expect(d.openPane).not.toHaveBeenCalled();
    expect(d.setFocusedNodeId).toHaveBeenCalledWith('b');
  });

  it('switches workspace and seeds the destination slot', () => {
    const d = deps([project('w1'), project('w2', { chatIds: ['x'], edges: [], trees: [tree('tx', 'x')], activeTreeId: 'tx' })], 'w1');
    navigateToNode(d, 'x');
    expect(d.selectProject).toHaveBeenCalledWith('w2');
    expect(d.openPaneInTree).toHaveBeenCalledWith('w2', 'tx', 'x');
    expect(d.activateTree).toHaveBeenCalledWith('tx', 'w2');
    expect(d.setFocusedNodeId).toHaveBeenCalledWith('x');
  });

  it('returns a node no branch edge reaches to the thread it was recorded in', () => {
    const d = deps([project('w1', { activeTreeId: 't2' })], 'w1');
    navigateToNode(d, 'loose', 'w1', 't1');
    expect(d.openPaneInTree).toHaveBeenCalledWith('w1', 't1', 'loose');
    expect(d.activateTree).toHaveBeenCalledWith('t1', 'w1');
  });

  it('opens a node without a thread in its workspace\'s shown thread', () => {
    const d = deps([project('w0', { chatIds: ['z'], edges: [], trees: [tree('tz', 'z')], activeTreeId: 'tz' }), project('w1')], 'w0');
    navigateToNode(d, 'loose');
    expect(d.selectProject).toHaveBeenCalledWith('w1');
    expect(d.openPaneInTree).toHaveBeenCalledWith('w1', 't1', 'loose');
    expect(d.setFocusedNodeId).toHaveBeenCalledWith('loose');
  });

  it('opens an id no workspace holds in the current slot', () => {
    const d = deps([project('w1')], 'w1');
    navigateToNode(d, 'missing');
    expect(d.openPane).toHaveBeenCalledWith('missing');
    expect(d.openPaneInTree).not.toHaveBeenCalled();
    expect(d.selectProject).not.toHaveBeenCalled();
  });
});
