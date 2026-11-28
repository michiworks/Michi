import type { Page, Route } from '@playwright/test';
import type { PageBlock, PageDirectoryEntry, PageDto } from 'michi-shared';
import { pageKindOf, SAVED_SOURCE_BLOCK_ID, savedPageIdFor, savedPageNotesCount, savedPageSource } from 'michi-shared';
import { installMockApi, type MockOverrides } from './mockApi';
import { createPagesMockController, type PagesMockController } from './pagesFixtures';

/**
 * Unified pages (docs/features/unified-pages.md) for browser-only acceptance:
 * a workspace whose Artifacts are saved pages, the page directory, the files
 * those pages show, and a backend that advertises `unifiedPages: 'v1'`
 * (`supported: false` plays an older backend). No real backend, SQLite or
 * agent is involved, as everywhere in e2e.
 */
export const UP_WS = 'up-ws';
export const UP_NODE = 'up-node';
const TREE = 'up-tree';
const now = Date.now();
const at = (hoursAgo: number) => now - hoursAgo * 3_600_000;

export const UP_FILES: Record<string, { text?: string; type: string }> = {
  'mocks/card.html': {
    type: 'text/html',
    text: '<!doctype html><html><head><title>Workflows card</title></head><body><h1 id="proto">Workflows card prototype</h1><p>Plan → Review → Confirm</p></body></html>',
  },
  'docs/plan.md': { type: 'text/markdown', text: '# Workflows plan\n\nEleven phases, about 52–64 days.\n\n## 0. Summary\n\n- State lives in data.db.' },
};

export const REVIEW_NOTE = 'After a pick, the next step is still hard to see.';

interface Artifact { contextId: string; name: string; title: string; path: string; type: 'file' | 'doc'; hoursAgo: number; notes?: string[] }
const ARTIFACTS: Artifact[] = [
  { contextId: 'ctx-card', name: 'workflows-card-mock', title: 'Workflows · card prototype', path: 'mocks/card.html', type: 'file', hoursAgo: 1, notes: [REVIEW_NOTE] },
  { contextId: 'ctx-plan', name: 'workflows-plan', title: 'Workflows plan', path: 'docs/plan.md', type: 'doc', hoursAgo: 2 },
];

function savedPage(artifact: Artifact): PageDto {
  const blocks = [
    { id: SAVED_SOURCE_BLOCK_ID, rev: 1, type: 'file', path: artifact.path, title: artifact.path.split('/').pop() },
    ...(artifact.notes ?? []).map((text, i) => ({ id: `${artifact.contextId}-note-${i}`, rev: 1, type: 'markdown', text,
      sources: [{ kind: 'chat', nodeId: UP_NODE, turnId: 'turn-2', assistantId: 'a2' }] })),
  ] as unknown as PageBlock[];
  return {
    id: savedPageIdFor(artifact.contextId), workspaceId: UP_WS, parentId: null, position: 0, title: artifact.title, color: null,
    updatedAt: at(artifact.hoursAgo), updatedBy: 'agent', pendingProposals: 0, helperNodeId: null, revision: 1, viewVersion: 1,
    collection: 'saved', blocks,
  };
}

const OVERVIEW: PageDto = {
  id: 'up-overview', workspaceId: UP_WS, parentId: null, position: 0, title: 'Workflows overview', color: null,
  updatedAt: at(0.5), updatedBy: 'user', pendingProposals: 0, helperNodeId: null, revision: 1, viewVersion: 1, collection: null,
  blocks: [{ id: 'ov-1', rev: 1, type: 'markdown', text: 'Compare the prototypes here.' }],
};

export function unifiedWorkspace(options: { withReviewTurn?: boolean } = {}) {
  const tool = (id: string, title: string, input: unknown, output: string) => ({ id, title, kind: 'other', status: 'completed', inputJson: JSON.stringify(input), output, startedAt: at(1), endedAt: at(1) + 900 });
  const turn = (id: string, seq: number, tools: ReturnType<typeof tool>[], text: string) => ({
    id, node_id: UP_NODE, role: 'assistant', seq, content: text, tool_calls: JSON.stringify(tools),
    blocks: JSON.stringify([...tools.map((t, i) => ({ id: `${id}-t${i}`, kind: 'tool', toolCallId: t.id, section: 'answer', rawOffset: 0 })), { id: `${id}-a`, kind: 'answer', rawText: text }]),
  });
  const messages = [
    { id: 'u1', node_id: UP_NODE, role: 'user', seq: 1, content: 'Make the workflows card prototype.' },
    turn('a1', 2, [tool('call-save', 'save_artifact', { name: 'workflows-card-mock', path: 'mocks/card.html' },
      JSON.stringify({ saved: true, name: 'workflows-card-mock', pageId: savedPageIdFor('ctx-card') }))], 'Saved the prototype as a page.'),
  ];
  if (options.withReviewTurn !== false) {
    messages.push(
      { id: 'u2', node_id: UP_NODE, role: 'user', seq: 3, content: 'Note under the prototype that the next step is hard to see.' } as never,
      turn('a2', 4, [tool('call-note', 'edit_page', { pageId: savedPageIdFor('ctx-card') }, JSON.stringify({
        result: { resource: { kind: 'page', id: savedPageIdFor('ctx-card') }, applied: [], proposed: [], rejected: [] },
        michiPageWrite: { kind: 'michiPageWrite', resourceKind: 'page', resourceId: savedPageIdFor('ctx-card'), workspaceId: UP_WS, title: 'Workflows · card prototype',
          created: false, appliedCount: 1, proposedCount: 0, affectedTargetIds: ['ctx-card-note-0'], originatingPageIds: [], commitStatus: 'committed', revision: 2 },
      }))], 'Added the note.'),
    );
  }
  return {
    workspace: { id: UP_WS, name: 'Unified', cwd: '/work/unified', active_tree_id: TREE, created_at: at(30) },
    trees: [{ id: TREE, workspace_id: UP_WS, root_node_id: UP_NODE, name: 'Workflows', created_at: at(3), last_active_at: at(1) }],
    nodes: [{ id: UP_NODE, workspace_id: UP_WS, tree_id: TREE, kind: 'chat', title: 'Workflows', runtime_id: 'claude', status: 'idle', created_at: at(3) }],
    edges: [],
    messages,
    contexts: ARTIFACTS.map((a) => ({
      id: a.contextId, workspace_id: UP_WS, name: a.name, type: a.type, kind: 'embedded', file_path: a.path, source: 'agent',
      origin_node_id: UP_NODE, created_at: at(a.hoursAgo), updated_at: at(a.hoursAgo), page_id: savedPageIdFor(a.contextId),
    })),
  };
}

function directoryEntry(page: PageDto): PageDirectoryEntry {
  const source = savedPageSource(page);
  const artifact = ARTIFACTS.find((a) => savedPageIdFor(a.contextId) === page.id);
  return {
    id: page.id, workspaceId: page.workspaceId, title: page.title, kind: pageKindOf(page), collection: page.collection ?? null,
    ...(source?.kind === 'file' ? { path: source.path } : source?.kind === 'link' ? { url: source.url } : {}),
    aliases: artifact ? [artifact.name] : [], ...(artifact ? { originNodeId: UP_NODE } : {}),
    notesCount: savedPageNotesCount(page), updatedAt: page.updatedAt,
  };
}

export interface UnifiedPagesMock {
  pages: PagesMockController;
  /** Files whose reads answer 404, as if moved away. */
  missing: Set<string>;
  directoryRequests: string[];
}

/** installMockApi with saved pages, the directory and file reads; `supported: false` plays a backend without unified pages. */
export async function installUnifiedPages(page: Page, options: { supported?: boolean; withReviewTurn?: boolean; overrides?: MockOverrides } = {}): Promise<UnifiedPagesMock> {
  const supported = options.supported !== false;
  const pages = createPagesMockController();
  for (const artifact of ARTIFACTS) {
    const saved = savedPage(artifact);
    if (options.withReviewTurn === false) saved.blocks = saved.blocks.slice(0, 1);
    pages.pages.set(saved.id, saved);
  }
  pages.pages.set(OVERVIEW.id, OVERVIEW);
  const mock: UnifiedPagesMock = { pages, missing: new Set(), directoryRequests: [] };
  const json = (route: Route, value: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) });
  await installMockApi(page, {
    ...options.overrides,
    workspaces: [unifiedWorkspace({ withReviewTurn: options.withReviewTurn })],
    custom: async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname.replace(/^.*\/api/, '');
      if (path === '/persistence/capabilities') {
        return json(route, { protocolVersion: 2, authoritativeTurnPersistence: true, durableNodePrerequisite: true, explicitCommands: true,
          backgroundWorkspaceSync: false, legacySyncAccepted: true, artifactTools: 'v1', artifactWriteAnswers: 'v1', ...(supported ? { unifiedPages: 'v1', pageNoteAnchors: 'v1' } : {}) }).then(() => true);
      }
      if (supported && /^\/workspaces\/[^/]+\/page-directory$/.test(path)) {
        mock.directoryRequests.push(url.search);
        const q = (url.searchParams.get('q') ?? '').toLowerCase();
        const items = [...pages.pages.values()].map(directoryEntry)
          .filter((e) => !q || [e.title, e.path ?? '', ...e.aliases].some((t) => t.toLowerCase().includes(q)))
          .sort((a, b) => b.updatedAt - a.updatedAt);
        return json(route, { items, nextCursor: null }).then(() => true);
      }
      // Saved pages stay out of the sidebar tree and Spaces.
      // Filters the answer rather than the shared map, which concurrent page reads also use.
      if (route.request().method() === 'GET' && (path === '/spaces' || /^\/workspaces\/[^/]+\/pages$/.test(path))) {
        const saved = new Set([...pages.pages.values()].filter((p) => p.collection === 'saved').map((p) => p.id));
        const filtering = {
          request: () => route.request(),
          fulfill: (answer: { status?: number; contentType?: string; body?: string }) => {
            const parsed = answer.body ? JSON.parse(answer.body) as { items?: Array<{ id: string }> } : null;
            if (parsed?.items) parsed.items = parsed.items.filter((item) => !saved.has(item.id));
            return route.fulfill({ ...answer, body: parsed ? JSON.stringify(parsed) : answer.body });
          },
        } as unknown as Route;
        return pages.handle(filtering);
      }
      const read = path.match(/^\/artifacts\/[^/]+\/(read|download)$/);
      if (read) {
        const filePath = url.searchParams.get('path') ?? '';
        const file = UP_FILES[filePath];
        if (!file || mock.missing.has(filePath)) return json(route, { error: 'File not found', code: 'not_found' }, 404).then(() => true);
        if (read[1] === 'download') return route.fulfill({ status: 200, contentType: file.type, body: file.text ?? '' }).then(() => true);
        return json(route, { content: file.text ?? '', path: filePath, basename: filePath.split('/').pop(), extension: filePath.split('.').pop(), size: (file.text ?? '').length, modifiedAt: at(1) }).then(() => true);
      }
      if (/\/watch\/stream$/.test(path)) return route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' }).then(() => true);
      return (await options.overrides?.custom?.(route)) || pages.handle(route);
    },
  });
  await page.addInitScript(() => {
    localStorage.setItem('michi:migrated', '1');
    if (!localStorage.getItem('michi:v1:prefs')) localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1 }));
  });
  return mock;
}
