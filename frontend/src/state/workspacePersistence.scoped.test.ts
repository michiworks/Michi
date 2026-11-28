import { describe, it, expect, beforeEach } from 'vitest';
import {
  STATE_KEY_PREFIX,
  LEGACY_STATE_KEY,
  buildStateKey,
  stateIndexKey,
  stateProjectKey,
  readLocalStoragePayload,
  readLocalStorageState,
} from './workspacePersistence';
import { STATE_SCHEMA_VERSION } from './chatHydration';

const mkProject = (id: string, chatIds: string[]): any => ({
  id,
  name: id,
  cwd: undefined,
  chatIds,
  edges: [],
  trees: [{ id: `t-${id}`, rootNodeId: chatIds[0], createdAt: 1, lastActiveAt: 1 }],
  activeTreeId: `t-${id}`,
  artifacts: [],
  createdAt: 1,
});

const mkNode = (nodeId: string, projectId: string): any => ({
  nodeId,
  projectId,
  kind: 'chat',
  messages: [],
  followUps: [],
  status: 'idle',
});

beforeEach(() => {
  localStorage.clear();
});

describe('per-project key derivation', () => {
  it('derives index/project keys under STATE_KEY_PREFIX so signOut cleanup covers them', () => {
    const base = buildStateKey('user1'); // michi:v1:state:user1
    expect(stateIndexKey(base)).toBe('michi:v1:state:user1:index');
    expect(stateProjectKey(base, 'pA')).toBe('michi:v1:state:user1:p:pA');
    expect(stateIndexKey(base).startsWith(STATE_KEY_PREFIX)).toBe(true);
    expect(stateProjectKey(base, 'pA').startsWith(STATE_KEY_PREFIX)).toBe(true);

    // Legacy base (no userId) also lands under the prefix.
    expect(stateIndexKey(LEGACY_STATE_KEY)).toBe('michi:v1:state:index');
    expect(stateIndexKey(LEGACY_STATE_KEY).startsWith(STATE_KEY_PREFIX)).toBe(true);
  });
});

describe('readLocalStoragePayload', () => {
  it('discards remote content from legacy and per-project caches before hydration', () => {
    const remote = { ...mkProject('remote-old', ['remote-node']), backendConnectionId: 'remote-1' };
    const saved = { version: STATE_SCHEMA_VERSION, projects: [mkProject('local', ['n1']), remote],
      activeProjectId: 'remote-old', nodes: { n1: mkNode('n1', 'local'), 'remote-node': mkNode('remote-node', 'remote-old') } };
    localStorage.setItem(LEGACY_STATE_KEY, JSON.stringify(saved));
    expect(readLocalStoragePayload()!.projects.map(project => project.id)).toEqual(['local']);
    expect(localStorage.getItem(LEGACY_STATE_KEY)).not.toContain('remote-node');
    localStorage.clear();
    localStorage.setItem(stateIndexKey(LEGACY_STATE_KEY), JSON.stringify({ projectIds: ['remote-old'], version: STATE_SCHEMA_VERSION }));
    localStorage.setItem(stateProjectKey(LEGACY_STATE_KEY, 'remote-old'), JSON.stringify({ project: remote, nodes: saved.nodes }));
    expect(readLocalStoragePayload()!.projects).toEqual([]);
    expect(localStorage.getItem(stateProjectKey(LEGACY_STATE_KEY, 'remote-old'))).toBeNull();
  });
  it('reassembles the raw SavedState from the per-project layout', () => {
    const base = buildStateKey('user1');
    localStorage.setItem(
      stateIndexKey(base),
      JSON.stringify({ version: STATE_SCHEMA_VERSION, activeProjectId: 'pA', projectIds: ['pA', 'pB'] }),
    );
    localStorage.setItem(
      stateProjectKey(base, 'pA'),
      JSON.stringify({ project: mkProject('pA', ['n1']), nodes: { n1: mkNode('n1', 'pA') } }),
    );
    localStorage.setItem(
      stateProjectKey(base, 'pB'),
      JSON.stringify({ project: mkProject('pB', ['n2']), nodes: { n2: mkNode('n2', 'pB') } }),
    );

    const payload = readLocalStoragePayload('user1')!;
    expect(payload.version).toBe(STATE_SCHEMA_VERSION);
    expect(payload.activeProjectId).toBe('pA');
    expect(payload.projects.map((p: any) => p.id)).toEqual(['pA', 'pB']);
    expect(Object.keys(payload.nodes).sort()).toEqual(['n1', 'n2']);
  });

  it('falls back to the legacy single-key layout when no index exists', () => {
    const base = buildStateKey('user1');
    const saved = {
      version: STATE_SCHEMA_VERSION,
      projects: [mkProject('pA', ['n1'])],
      activeProjectId: 'pA',
      nodes: { n1: mkNode('n1', 'pA') },
    };
    localStorage.setItem(base, JSON.stringify(saved));
    const payload = readLocalStoragePayload('user1')!;
    expect(payload.projects.map((p: any) => p.id)).toEqual(['pA']);
  });

  it('tolerates an index that references a missing project blob', () => {
    const base = buildStateKey('user1');
    localStorage.setItem(
      stateIndexKey(base),
      JSON.stringify({ version: STATE_SCHEMA_VERSION, activeProjectId: 'pA', projectIds: ['pA', 'pB'] }),
    );
    localStorage.setItem(
      stateProjectKey(base, 'pA'),
      JSON.stringify({ project: mkProject('pA', ['n1']), nodes: { n1: mkNode('n1', 'pA') } }),
    );
    // pB blob intentionally absent.
    const payload = readLocalStoragePayload('user1')!;
    expect(payload.projects.map((p: any) => p.id)).toEqual(['pA']); // pB skipped, no crash
  });

  it('tolerates a corrupt (malformed JSON) project blob', () => {
    const base = buildStateKey('user1');
    localStorage.setItem(
      stateIndexKey(base),
      JSON.stringify({ version: STATE_SCHEMA_VERSION, activeProjectId: 'pA', projectIds: ['pA', 'pB'] }),
    );
    localStorage.setItem(
      stateProjectKey(base, 'pA'),
      JSON.stringify({ project: mkProject('pA', ['n1']), nodes: { n1: mkNode('n1', 'pA') } }),
    );
    localStorage.setItem(stateProjectKey(base, 'pB'), '{not valid json');
    const payload = readLocalStoragePayload('user1')!;
    expect(payload.projects.map((p: any) => p.id)).toEqual(['pA']); // pB dropped, no throw, no legacy fallback
  });

  it('returns null when nothing is stored', () => {
    expect(readLocalStoragePayload('user1')).toBeNull();
  });
});

describe('readLocalStorageState (hydrated)', () => {
  it('hydrates the per-project layout into live state', () => {
    const base = buildStateKey('user1');
    localStorage.setItem(
      stateIndexKey(base),
      JSON.stringify({ version: STATE_SCHEMA_VERSION, activeProjectId: 'pA', projectIds: ['pA'] }),
    );
    localStorage.setItem(
      stateProjectKey(base, 'pA'),
      JSON.stringify({ project: mkProject('pA', ['n1']), nodes: { n1: mkNode('n1', 'pA') } }),
    );
    const hydrated = readLocalStorageState('user1');
    expect(hydrated.projects.map((p: any) => p.id)).toEqual(['pA']);
    expect(hydrated.activeProjectId).toBe('pA');
    expect(Object.keys(hydrated.nodes)).toEqual(['n1']);
  });

  it('returns empty state when nothing is stored', () => {
    const hydrated = readLocalStorageState('user1');
    expect(hydrated.projects).toEqual([]);
    expect(hydrated.activeProjectId).toBeNull();
    expect(hydrated.nodes).toEqual({});
  });
});
