import { expect, type Page, type Route } from '@playwright/test';
import {
  BOTS_CHANGED_EVENT, BOT_WORK_ROUTES, SAVED_SOURCE_BLOCK_ID, withEditVersion, withWorkState,
  type PageBlock, type WorkEdit,
  type BotConversationPlace, type BotProfile, type BotRoutine, type BotsChangedEvent, type BotsSnapshot, type WorkWord,
} from 'michi-shared';
import { bot as botFixture, decision as decisionFixture, fixtureSnapshot, task as taskFixture } from '../../frontend/src/components/terminal/bots/work/workFixtures';
import { installMockApi, sseBody, type MockOverrides } from './mockApi';
import { createPagesMockController } from './pagesFixtures';

export const BOTS_WORKSPACE = 'w-michi';
const BOT_MESSAGE_TIMES = [Date.UTC(2026, 11, 17, 9), Date.UTC(2026, 11, 17, 9, 15)];
/** A branch of a task's conversation and one of Travel's own, each hanging from that conversation's reply. */
const BOT_BRANCHES: Record<string, { parent: string; title: string }> = {
  'bot-branch': { parent: 'n-home', title: 'Task branch' },
  'bot-main-branch': { parent: 'n-travel', title: 'Main chat branch' },
};

declare global {
  interface Window {
    __botsFeed: { controllers: Set<ReadableStreamDefaultController<Uint8Array>>; connections: number };
  }
}

/** Like controlledChatStream: an HTTP response seam, with real SSE parsing and no app-state injection. */
async function installBotFeed(page: Page) {
  await page.addInitScript(() => {
    const state: Window['__botsFeed'] = { controllers: new Set(), connections: 0 };
    window.__botsFeed = state;
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url, location.href);
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      if (url.pathname !== '/api/chats/background/subscribe' || method !== 'POST') return original(input, init);
      state.connections++;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          state.controllers.add(controller);
          controller.enqueue(new TextEncoder().encode(': keepalive\n\n'));
          const signal = init?.signal ?? (input instanceof Request ? input.signal : null);
          signal?.addEventListener('abort', () => {
            state.controllers.delete(controller);
            controller.error(new DOMException('Aborted', 'AbortError'));
          }, { once: true });
        },
        cancel() { state.controllers.clear(); },
      });
      return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
    };
  });
}

/** A page a Bot made: its file, and what the Bot does with a comment there once `answerComment` is called. */
export interface MadeFixture { id: string; botId: string; title: string; path: string; text: string; /** A page of Pages' own, with these blocks, in place of a file. */ blocks?: PageBlock[] }

export interface BotsMockOptions {
  /** Changes the fixture before the window reads it. */
  change?: (snapshot: BotsSnapshot) => void;
  routines?: Record<string, BotRoutine[]>;
  /** Builder's task "Publish 0.2" waits in its conversation for a tool approval, replayed as a real pending request. */
  approval?: boolean;
  /** Pages the Bots made, with their files: the snapshot's `made`, the pages' reads and writes, comments and versions. */
  made?: MadeFixture[];
  /** As the backend boots a window: bodies of the active tree only, every other tree's read on its own. */
  lazyBodies?: boolean;
  /** Top tasks with a card in their Bot's reply, which opened them. */
  cards?: string[];
  /** Turns each of those conversations had since. */
  since?: number;
  /** More workspaces than the Bots' own, used last first. */
  projects?: string[];
}

/** The Bots API on the four Bots of workFixtures.ts and the built-in Michi, with their conversations; all owned by one test. */
export function createBotsMock(options: BotsMockOptions = {}) {
  const data = fixtureSnapshot();
  // The backend makes Michi before any other Bot, so it comes first.
  data.bots.unshift(botFixture('michi', 'Michi', 3, { builtin: true, charter: 'Talks about anything.' }));
  if (options.approval) {
    data.tasks.push(...withWorkState([taskFixture('publish', 'builder', 'Publish 0.2')], { openDecision: new Map([['publish', 'd-publish']]), busyNodes: new Set(['n-publish']), activeTurns: new Set() }));
    data.decisions.push(decisionFixture('d-publish', 'builder', 'Run review-demo publish?', { source: 'approval', ref: '42', taskId: 'publish', nodeId: 'n-publish' }));
  }
  const files = new Map((options.made ?? []).map((made) => [made.path, made]));
  const edits: WorkEdit[] = [];
  /** The next comments are refused, one each. */
  const refusals: string[] = [];
  for (const { id, botId, title, path } of options.made ?? []) data.made.push({ id, botId, title, workspaceId: BOTS_WORKSPACE, nodeId: data.bots.find((bot) => bot.id === botId)!.nodeId, file: path, updatedAt: 1 });
  for (const id of options.cards ?? []) {
    const opened = data.tasks.find((task) => task.id === id)!;
    const nodeId = data.bots.find((bot) => bot.id === opened.botId)!.nodeId;
    opened.from = { nodeId, messageId: `${nodeId}-answer` };
  }
  options.change?.(data);
  const routines = options.routines ?? {};
  const requests: Array<{ method: string; path: string; body: Record<string, unknown> }> = [];
  const pages = createPagesMockController();
  pages.workspaceNames.set(BOTS_WORKSPACE, 'Michi');
  for (const { id, title, path, blocks } of options.made ?? []) {
    pages.pages.set(id, {
      id, workspaceId: BOTS_WORKSPACE, parentId: null, position: 0, title, color: null, updatedAt: 1, updatedBy: 'agent', pendingProposals: 0,
      helperNodeId: null, revision: 1, viewVersion: 1, ...(blocks ? {} : { collection: 'saved' as const }),
      blocks: blocks ?? [{ id: SAVED_SOURCE_BLOCK_ID, rev: 1, type: 'file', path, title: path }] as unknown as PageBlock[],
    });
  }
  let words = 0;
  const ideas = new Map(data.suggestions.map((idea) => [idea.id, idea]));
  /** Conversations of the tasks opened in this test. */
  const started = new Set(['n-show']);

  const openQuestions = () => new Map(data.decisions.filter((d) => d.status === 'open' && d.taskId).map((d) => [d.taskId!, d.id]));
  const recount = () => {
    data.tasks = withWorkState(data.tasks, {
      openDecision: openQuestions(), busyNodes: started, activeTurns: new Set(['t-gifts', 't-move']),
    });
  };
  const taskOf = (id: string) => data.tasks.find((task) => task.id === id);
  const topOf = (id: string): string => { const parent = taskOf(id)?.parentId; return parent ? topOf(parent) : id; };
  const treeOf = (id: string) => { const top = topOf(id); return data.tasks.filter((task) => topOf(task.id) === top); };

  const conversations = () => [
    { id: 'ordinary', title: 'Ordinary conversation', botId: null as string | null },
    ...data.bots.map((bot) => ({ id: bot.nodeId, title: `${bot.name} main chat`, botId: bot.id })),
    ...data.tasks.filter((task) => task.place === 'own' && task.nodeId).map((task) => ({ id: task.nodeId!, title: task.title, botId: task.botId })),
    ...Object.entries(BOT_BRANCHES).map(([id, branch]) => ({ id, title: branch.title, botId: 'travel' })),
  ];
  const treeIdOf = (id: string) => `tree-${BOT_BRANCHES[id]?.parent ?? id}`;
  const cardsOf = (nodeId: string) => data.tasks.filter((task) => options.cards?.includes(task.id) && task.from?.nodeId === nodeId)
    .map(({ id, title }) => ({ id: `open-${id}`, title: 'mcp__michi_internal__open_task', status: 'completed', output: JSON.stringify({ taskId: id, title }) }));
  const since = (nodeId: string) => (cardsOf(nodeId).length ? Array.from({ length: options.since ?? 0 }, (_, turn) => [
    { id: `${nodeId}-user-${turn}`, node_id: nodeId, role: 'user', content: `Later question ${turn + 1}`, seq: 2 + turn * 2, created_at: BOT_MESSAGE_TIMES[1] + turn + 1 },
    { id: `${nodeId}-answer-${turn}`, node_id: nodeId, role: 'assistant', content: Array(6).fill(`Later answer ${turn + 1}, long enough to push the card away.`).join('\n\n'), seq: 3 + turn * 2, created_at: BOT_MESSAGE_TIMES[1] + turn + 1 },
  ]).flat() : []);
  const bodies = (node: { id: string; title: string }) => [
    { id: `${node.id}-user`, node_id: node.id, role: 'user', content: `Context for ${node.title}`, seq: 0, created_at: node.id === 'n-travel' ? BOT_MESSAGE_TIMES[0] : 1 },
    { id: `${node.id}-answer`, node_id: node.id, role: 'assistant', content: `${node.title} history stays here.`, seq: 1, created_at: node.id === 'n-travel' ? BOT_MESSAGE_TIMES[1] : 2,
      ...(cardsOf(node.id).length ? { tool_calls: JSON.stringify(cardsOf(node.id)) } : {}) },
    ...since(node.id),
  ];
  function workspace() {
    const nodes = conversations();
    return {
      workspace: { id: BOTS_WORKSPACE, name: 'Michi', active_tree_id: 'tree-ordinary', created_at: 1 },
      trees: nodes.filter((node) => !BOT_BRANCHES[node.id]).map((node) => ({
        id: `tree-${node.id}`, workspace_id: BOTS_WORKSPACE, root_node_id: node.id, name: node.title, created_at: 1, last_active_at: 1,
      })),
      nodes: nodes.map((node) => ({
        id: node.id, title: node.title, bot_id: node.botId, workspace_id: BOTS_WORKSPACE,
        tree_id: treeIdOf(node.id), ...(options.lazyBodies ? { message_count: bodies(node).length } : {}),
        parent_node_id: BOT_BRANCHES[node.id]?.parent ?? null, kind: 'chat', acp_session_id: node.id,
        runtime_id: 'mock', model_id: 'mock-model',
        ...(options.approval && node.id === 'n-publish' ? { status: 'streaming', last_applied_turn_id: 'approval-turn', last_applied_seq: 0 } : { status: 'idle' }),
        completion_seq: node.botId ? 5 : 0, seen_completion_seq: 0, last_completed_at: node.botId ? Date.now() : null, created_at: 1,
      })),
      messages: nodes.filter((node) => !options.lazyBodies || treeIdOf(node.id) === 'tree-ordinary').flatMap(bodies),
      edges: Object.entries(BOT_BRANCHES).map(([id, branch]) => ({
        source_node_id: branch.parent, target_node_id: id, kind: 'branch', anchor_message_id: `${branch.parent}-answer`, created_at: 3,
      })),
      contexts: [], artifacts: [],
    };
  }
  function placeOf(nodeId: string): BotConversationPlace | null {
    const at = BOT_BRANCHES[nodeId]?.parent ?? nodeId, branch = at !== nodeId;
    const main = data.bots.find((bot) => bot.nodeId === at);
    if (main) return { botId: main.id, at: branch ? 'aside' : 'main', taskId: null, stepId: null };
    const task = data.tasks.find((one) => one.place === 'own' && one.nodeId === at);
    if (!task) return null;
    const top = topOf(task.id);
    return { botId: task.botId, at: branch ? 'aside' : 'task', taskId: top, stepId: top === task.id ? null : task.id };
  }

  const json = (route: Route, value: unknown, status = 200) => route.fulfill({ status, json: value });
  const missing = (route: Route, what: string) => json(route, { error: { code: 'not_found', message: `${what} not found` } }, 404);
  /** The template a path answers to, a fixed one before one with an id in it. */
  const routeOf = (path: string) => (Object.keys(BOT_WORK_ROUTES) as Array<keyof typeof BOT_WORK_ROUTES>)
    .filter((name) => new RegExp(`^${BOT_WORK_ROUTES[name].replace(/:[A-Za-z]+/g, '([^/]+)')}$`).test(path))
    .sort((a, b) => (BOT_WORK_ROUTES[a].match(/:/g)?.length ?? 0) - (BOT_WORK_ROUTES[b].match(/:/g)?.length ?? 0))[0];

  /** `base`: where this backend's routes start; a remote one's are behind its connection. */
  async function handle(route: Route, base = '/api'): Promise<boolean> {
    const req = route.request(), url = new URL(req.url()), method = req.method();
    if (!url.pathname.startsWith(`${base}/`)) return false;
    const path = url.pathname.slice(base.length);
    let body: Record<string, unknown> = {};
    try { body = req.postDataJSON() ?? {}; } catch { /* GET has no JSON body. */ }
    requests.push({ method, path, body });
    if (method === 'GET' && (path === '/workspaces' || path === '/workspaces/all')) {
      await json(route, { workspaces: [workspace(), ...(options.projects ?? []).map((project, i) => ({
        workspace: { id: `w-${project}`, name: project, active_tree_id: null, created_at: -i }, trees: [], nodes: [], messages: [], edges: [], contexts: [], artifacts: [],
      }))] }); return true;
    }
    const treeRead = options.lazyBodies && method === 'GET' ? path.match(/^\/workspaces\/[^/]+\/trees\/([^/]+)\/messages$/) : null;
    if (treeRead) {
      const nodes = conversations().filter((node) => treeIdOf(node.id) === treeRead[1]);
      await json(route, { messages: nodes.flatMap(bodies), pages: nodes.map((node) => ({ nodeId: node.id, total: bodies(node).length, before: null })) });
      return true;
    }
    if (files.size && path === '/persistence/capabilities') {
      await json(route, { protocolVersion: 2, authoritativeTurnPersistence: true, durableNodePrerequisite: true, explicitCommands: true,
        backgroundWorkspaceSync: false, legacySyncAccepted: true, artifactTools: 'v1', artifactWriteAnswers: 'v1', unifiedPages: 'v1', pageNoteAnchors: 'v1' });
      return true;
    }
    if (/^\/artifacts\/[^/]+\/read$/.test(path)) {
      const file = files.get(url.searchParams.get('path') ?? '');
      if (!file) { await missing(route, 'File'); return true; }
      await json(route, { content: file.text, path: file.path, basename: file.path, extension: file.path.split('.').pop(), size: file.text.length, modifiedAt: 1 });
      return true;
    }
    if (path === '/agent/models') { await json(route, { models: [{ id: 'mock-model', name: 'Mock model', isDefault: true }] }); return true; }
    if (path === '/agent/runtime-catalog') {
      await json(route, { models: [{ id: 'mock-model', name: 'Mock model', isDefault: true }],
        providers: [], capabilities: { models: true, modes: false, permissions: true, nativeResume: false } });
      return true;
    }
    if (options.approval && path === '/chats/n-publish/stream') {
      await route.fulfill({ contentType: 'text/event-stream', body: sseBody([{ event: 'permission_request', data: {
        requestId: 42, title: 'Publish 0.2', detail: 'review-demo publish draft-7\nin /work/review',
        options: [{ optionId: 'deny', name: 'Deny', kind: 'reject_once' }, { optionId: 'once', name: 'Allow once', kind: 'allow_once' }],
        turnId: 'approval-turn', seq: 1, assistantId: 'n-publish-answer',
      } }]) });
      return true;
    }
    if (path.endsWith('/permission-response')) { await json(route, { ok: true }); return true; }
    const name = routeOf(path);
    if (!name) {
      if (path.startsWith('/bots/')) { await json(route, { error: { code: 'unmocked', message: `${method} ${path}` } }, 404); return true; }
      return base === '/api' && pages.handle(route);
    }
    const ids = path.split('/').slice(1).map(decodeURIComponent);
    /** A new task its Bot is at already. */
    const begin = (botId: string, title: string, detail: string) => {
      const id = `task-${data.tasks.length}`;
      started.add(`n-${id}`);
      data.tasks.push(...withWorkState([taskFixture(id, botId, title, { detail, createdAt: Date.now() })], { openDecision: new Map(), busyNodes: started, activeTurns: new Set() }));
      return json(route, { task: taskOf(id) }, 201);
    };
    switch (name) {
      case 'open': await begin(ids[1], String(body.text), ''); return true;
      case 'start': case 'dismiss': {
        const idea = ideas.get(ids[2]);
        if (!idea) { await missing(route, 'Suggestion'); return true; }
        data.suggestions = data.suggestions.filter((one) => one.id !== idea.id);
        if (name === 'start') { await begin(idea.botId, idea.title, idea.detail); return true; }
        if (body.dismissed === false) data.suggestions.push(idea);
        await json(route, {}); return true;
      }
      case 'snapshot': await json(route, { ...data, bots: data.bots.filter((bot) => !bot.archivedAt) }); return true;
      case 'place': await json(route, { place: placeOf(ids[2]) }); return true;
      case 'seen': {
        for (const id of (body.taskIds ?? []) as string[]) { const task = taskOf(id); if (task) { task.seenAt ??= Date.now(); task.detailWas = null; } }
        for (const id of (body.decisionIds ?? []) as string[]) { const asked = data.decisions.find((d) => d.id === id); if (asked) asked.seenAt ??= Date.now(); }
        await json(route, {}); return true;
      }
      case 'comment': {
        const refused = refusals.shift();
        if (refused) { await json(route, { error: { code: 'internal', message: refused } }, 500); return true; }
        const page = pages.pages.get(ids[2])!, note = page.blocks.find((block) => block.id === body.noteId) as Extract<PageBlock, { type: 'markdown' }>;
        const made = data.made.find((one) => one.id === page.id)!;
        const id = `comment-${note.id}`;
        data.tasks.push(...withWorkState([taskFixture(id, made.botId, note.text, {
          words: [{ id: `said-${++words}`, text: note.text, at: Date.now(), by: 'user', turnId: 't', on: { pageId: page.id, title: page.title, noteId: note.id, anchor: note.anchor ?? null } }],
        })], { openDecision: new Map(), busyNodes: new Set([`n-${id}`]), activeTurns: new Set() }));
        await json(route, { taskId: id, how: 'reading' }); return true;
      }
      case 'edits': await json(route, { edits: edits.filter((edit) => edit.pageId === ids[2]) }); return true;
      case 'pick': {
        const edit = edits.find((one) => one.id === ids[2])!;
        const file = files.get((pages.pages.get(edit.pageId)!.blocks[0] as { path: string }).path)!;
        const next = withEditVersion(file.text, edit, Number(body.version));
        if (next === null) { await json(route, { error: { code: 'conflict', message: 'Those words were changed since.' } }, 409); return true; }
        file.text = next;
        edit.picked = Number(body.version);
        await json(route, { edit }); return true;
      }
      case 'answer': {
        const asked = data.decisions.find((d) => d.id === ids[2]);
        if (!asked) { await missing(route, 'Decision'); return true; }
        Object.assign(asked, { status: 'answered', answeredBy: 'user', answeredAt: Date.now(),
          answer: typeof body.option === 'number' ? asked.options[body.option].label : body.text });
        recount();
        await json(route, { decision: asked }); return true;
      }
      case 'profiles': {
        const id = `new-${data.bots.length}`;
        const made = botFixture(id, String(body.name), typeof body.hue === 'number' ? body.hue : 0, { ...(body as Partial<BotProfile>), nodeId: `n-${id}`, homeWorkspaceId: BOTS_WORKSPACE });
        data.bots.push(made);
        await json(route, { bot: made }, 201); return true;
      }
      case 'profile': case 'archive': {
        const bot = data.bots.find((one) => one.id === ids[2]);
        if (!bot) { await missing(route, 'Bot'); return true; }
        if (name === 'archive') bot.archivedAt = body.archived ? Date.now() : null;
        else {
          const { expectRevision, ...patch } = body;
          if (expectRevision !== bot.revision) { await json(route, { error: { code: 'conflict', message: 'Bot changed' } }, 409); return true; }
          Object.assign(bot, patch);
        }
        bot.revision += 1;
        await json(route, { bot }); return true;
      }
      case 'routines': case 'routine': {
        const list = routines[ids[1]] ?? [];
        if (name === 'routine') for (const one of list) if (one.jobId === ids[3]) one.enabled = body.enabled === true;
        await json(route, { routines: list }); return true;
      }
      case 'runRoutine': await json(route, { started: true }); return true;
      default: {
        const task = taskOf(ids[2]);
        if (!task) { await missing(route, 'Task'); return true; }
        const reply = () => json(route, { task: taskOf(task.id) });
        if (name === 'tree') {
          const tasks = treeOf(task.id), inTree = new Set(tasks.map((one) => one.id));
          await json(route, { tasks, decisions: data.decisions.filter((d) => d.taskId && inTree.has(d.taskId)), talk: data.talk.filter((line) => line.taskId === topOf(task.id)) });
          return true;
        }
        if (name === 'say') {
          const word: WorkWord = { id: `said-${++words}`, text: String(body.text), at: Date.now(), by: 'user', turnId: null,
            ...(typeof body.decisionId === 'string' ? { decisionId: body.decisionId } : {}) };
          task.words = [...task.words, word];
          await json(route, { how: task.haltedAt ? 'kept_stopped' : 'reading' }); return true;
        }
        if (name === 'halt') task.haltedAt = Date.now();
        if (name === 'resume') task.haltedAt = null;
        if (name === 'close') Object.assign(task, { outcome: body.outcome, closedAt: Date.now(), haltedAt: null });
        recount();
        await reply(); return true;
      }
    }
  }

  /** The Bot changes the place of the last comment on a page, as edit_place does: the file, the versions, the note and its task. */
  function answerComment(pageId: string, before: string, versions: string[]): WorkEdit {
    const page = pages.pages.get(pageId)!, note = page.blocks.at(-1) as Extract<PageBlock, { type: 'markdown' }>;
    const file = files.get((page.blocks[0] as { path: string }).path)!, at = file.text.indexOf(before);
    if (at < 0) throw new Error(`Not in ${file.path}: ${before}`);
    const edit: WorkEdit = { id: `edit-${edits.length}`, taskId: `comment-${note.id}`, pageId, noteId: note.id, anchor: note.anchor ?? null, before, versions, ...(versions.length > 1 && { names: versions.map((version) => version.replaceAll('**', '')) }), picked: 0,
      lead: file.text.slice(Math.max(0, at - 64), at), trail: file.text.slice(at + before.length, at + before.length + 64), at: Date.now() };
    edits.push(edit);
    file.text = file.text.slice(0, at) + versions[0] + file.text.slice(at + before.length);
    pages.pages.set(pageId, { ...page, revision: page.revision + 1, viewVersion: page.viewVersion + 1,
      blocks: page.blocks.map((block) => (block.id === note.id ? { ...block, rev: block.rev + 1, resolved: true } as PageBlock : block)) });
    const task = taskOf(`comment-${note.id}`);
    if (task) Object.assign(task, { outcome: 'done', state: 'done', closedAt: Date.now() });
    return edit;
  }

  return {
    files, edits, refusals, answerComment,
    data, pages, requests, handle, recount,
    task: (id: string) => {
      const task = taskOf(id);
      if (!task) throw new Error(`No fixture task ${id}`);
      return task;
    },
    /** What the window sent to one of the Bots' routes. */
    sent: (name: keyof typeof BOT_WORK_ROUTES) => requests.filter((request) => request.method !== 'GET' && routeOf(request.path) === name),
    async install(page: Page, enabled = true, overrides: MockOverrides = {}) {
      await installBotFeed(page);
      await installMockApi(page, { ...overrides, custom: async (route) => (await overrides.custom?.(route)) || handle(route) });
      await page.addInitScript(({ enabled, workspaceId }) => {
        localStorage.setItem('michi:migrated', '1');
        localStorage.setItem('michi:v1:prefs', JSON.stringify({
          onboardingCompletedAt: 1, enableBotMode: enabled, sidebarCollapsed: false, sidebarView: 'structure',
          sidebarExpanded: { workspaces: { [workspaceId]: true }, threads: {}, branches: {} },
        }));
      }, { enabled, workspaceId: BOTS_WORKSPACE });
    },
    async pushChanged(page: Page, event: BotsChangedEvent) {
      await expect.poll(() => page.evaluate(() => window.__botsFeed.controllers.size)).toBeGreaterThan(0);
      await page.evaluate((frame) => {
        for (const controller of window.__botsFeed.controllers) controller.enqueue(new TextEncoder().encode(frame));
      }, `event: ${BOTS_CHANGED_EVENT}\ndata: ${JSON.stringify(event)}\n\n`);
    },
    feedConnections: (page: Page) => page.evaluate(() => window.__botsFeed.connections),
  };
}

export type BotsMock = ReturnType<typeof createBotsMock>;

/** A machine this window is connected to, with Bots of its own behind the connection's proxy. */
export function createRemoteBots(name: string, options: BotsMockOptions = {}) {
  const mock = createBotsMock(options);
  const connection = { id: 'dev', name, transport: 'ssh', sshHost: 'dev.example', hasToken: true, createdAt: 1, updatedAt: 1 };
  const base = `/api/backend-connections/${connection.id}/proxy`;
  const remote = {
    mock, online: true,
    /** What it was sent besides the Bots' routes. */
    messages: [] as Array<{ path: string; body: Record<string, unknown> }>,
    custom: async (route: Route): Promise<boolean> => {
      const url = new URL(route.request().url());
      if (url.pathname === '/api/backend-connections') { await route.fulfill({ json: { connections: [connection] } }); return true; }
      if (!url.pathname.startsWith(`${base}/`)) return false;
      const path = url.pathname.slice(base.length);
      if (!remote.online) { await route.fulfill({ status: 503, json: { error: 'Remote offline' } }); return true; }
      if (path === '/chats/background/subscribe') { await route.fulfill({ contentType: 'text/event-stream', body: ': keepalive\n\n' }); return true; }
      if (path === '/health') { await route.fulfill({ json: { service: 'michi-backend', status: 'healthy' } }); return true; }
      if (path === '/ready') { await route.fulfill({ json: { status: 'ready' } }); return true; }
      if (path === '/agent/status') {
        await route.fulfill({ json: { runtime: 'mock', label: 'Mock', hasRequiredKey: true, capabilities: {}, availableRuntimes: [{ id: 'mock', label: 'Mock', available: true }] } });
        return true;
      }
      if (/^\/chats\/[^/]+\/message$/.test(path)) {
        remote.messages.push({ path, body: route.request().postDataJSON() });
        await route.fulfill({ contentType: 'text/event-stream', body: sseBody([{ event: 'done', data: { stopReason: 'end_turn' } }]) });
        return true;
      }
      if (await mock.handle(route, base)) return true;
      if (path.endsWith('/messages')) { await route.fulfill({ json: { messages: [] } }); return true; }
      await route.fulfill({ json: { ok: true } });
      return true;
    },
  };
  return remote;
}
export { taskFixture };
export { suggestion as suggestionFixture } from '../../frontend/src/components/terminal/bots/work/workFixtures';

/** A row of the Bots sidebar: a Bot by its name, or a question that waits. */
export const botRow = (page: Page, name: string | RegExp) => page.locator('.area-side:visible').first()
  .getByRole('button', { name, ...(typeof name === 'string' ? { exact: true } : {}) });

/** One list of the shown Bot's details. */
export const tasksList = (page: Page) => page.getByRole('tabpanel', { name: 'Tasks', exact: true });
export const artifactsList = (page: Page) => page.getByRole('tabpanel', { name: 'Artifacts', exact: true });

/** The details of the Bot whose conversation shows, at one tab. */
export async function openDetails(page: Page, tab: 'Tasks' | 'Artifacts' | 'Settings') {
  const tabs = page.getByRole('tablist', { name: 'Details', exact: true }).filter({ visible: true });
  const button = page.locator('.bot-mode__caption:visible').getByRole('button', { name: / details$/ }).first();
  if (!(await tabs.count())) {
    // Over another page the button first shuts that.
    if (await button.getAttribute('aria-pressed') === 'true') await button.click();
    await button.click();
  }
  await tabs.getByRole('tab', { name: tab, exact: true }).click();
}

/** Opens a task from the list of the Bot whose conversation shows. */
export async function openFromTasks(page: Page, title: string) {
  if (!(await tasksList(page).isVisible())) await openDetails(page, 'Tasks');
  await tasksList(page).locator('.bot-tasks__open').filter({ hasText: title }).click();
}

/** Opens a page the Bot made, from the same details. */
export async function openFromArtifacts(page: Page, title: string) {
  if (!(await artifactsList(page).isVisible())) await openDetails(page, 'Artifacts');
  await artifactsList(page).getByRole('button', { name: title, exact: true }).click();
}

/** Opens the Bots area and one Bot's conversation. */
export async function openBots(page: Page, name = 'Travel') {
  if (!(await page.locator('.bot-mode:visible').count())) {
    const button = page.getByRole('navigation', { name: 'Areas' }).locator('[data-area="bots"]');
    if (!(await button.isVisible())) await page.getByRole('button', { name: 'Open sidebar', exact: true }).click();
    await button.click();
  }
  await botRow(page, name).click();
  await expect(page.locator('.bot-mode:visible')).toBeVisible();
}

export async function bootBots(page: Page, mock: BotsMock, enabled = true) {
  await mock.install(page, enabled);
  await page.goto('/');
  await expect(page.locator('.home-page')).toBeVisible();
}
