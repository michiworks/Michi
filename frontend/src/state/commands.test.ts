import { vi } from 'vitest';
import { buildCommands, CommandContext, commandScore, matchRanges, rankCommands, selectRecentThreads, type Command } from './commands';
import type { Project, Tree } from './chatTypes';
import { resolveKeymap } from './keymap';
import { formatChord } from '../lib/chord';
import { takeNewScheduledJobRequest } from './newScheduledJob';

function makeCtx(overrides: Partial<CommandContext> = {}): CommandContext {
  return {
    activePage: 'dashboard',
    selection: new Set<string>(),
    allChats: [],
    hasActiveProject: false,
    setPage: vi.fn(),
    fanoutFromSelection: vi.fn(),
    digestFromSelection: vi.fn(),
    exportSelection: vi.fn(),
    clearSelection: vi.fn(),
    openChat: vi.fn(),
    switchProject: vi.fn(),
    workspaces: [],
    switchWorkspace: vi.fn(),
    createThread: vi.fn(),
    archiveTree: vi.fn(),
    activeTreeId: null,
    ...overrides,
  };
}

describe('buildCommands', () => {
  it('makes every conversation searchable, with exact titles first and stable recent matches', () => {
    const allChats = Array.from({ length: 3000 }, (_, i) => ({
      id: `n-${i}`, title: `Quarterly plan ${i}`, projectId: 'p1', projectName: 'Work', lastActiveAt: i,
    }));
    allChats.push({ id: 'exact', title: 'Quarterly plan', projectId: 'p2', projectName: 'Archive', lastActiveAt: 1 });
    allChats.push({ id: 'a-tie', title: 'Quarterly plan A', projectId: 'p2', projectName: 'Archive', lastActiveAt: 2999 });
    const commands = buildCommands(makeCtx({ allChats }));
    expect(commands.filter(c => c.group === 'chat')).toHaveLength(3002);
    const ranked = rankCommands(commands, ' quarterly PLAN ').filter(c => c.group === 'chat');
    expect(ranked.slice(0, 5).map(c => c.id)).toEqual(['chat.exact', 'chat.a-tie', 'chat.n-2999', 'chat.n-2998', 'chat.n-2997']);
    expect(ranked[1].at).toBe(2999);
    const reversed = rankCommands([...commands].reverse(), 'quarterly plan').filter(c => c.group === 'chat');
    expect(reversed.map(c => c.id)).toEqual(ranked.map(c => c.id));
  });
  it('displays overrides on offered rows and hides key caps for unbound commands', () => {
    const keymap = resolveKeymap({ 'nav.map': 'Mod+G', 'thread.new': null, 'chat.stop': 'Mod+Q' });
    const rows = buildCommands(makeCtx({ hasActiveProject: true, cancelStream: vi.fn(), focusedChat: { nodeId: 'n', title: 'Chat', status: 'streaming' } }), keymap);
    expect(rows.find(row => row.id === 'nav.map')?.keys).toBe(formatChord('Mod+G'));
    expect(rows.find(row => row.id === 'thread.new')?.keys).toBeUndefined();
    expect(rows.find(row => row.id === 'chat.stop')?.keys).toBe(formatChord('Mod+Q'));
    expect(buildCommands(makeCtx({ hasActiveProject: true }), keymap).some(row => row.id === 'chat.stop')).toBe(false);
  });

  it('offers Stop reply only for the focused streaming chat and cancels that node only', () => {
    const cancelStream = vi.fn();
    const focusedChat = { nodeId: 'right', title: 'Review the change', status: 'streaming' as const };
    const ctx = makeCtx({ focusedChat, cancelStream });
    const commands = buildCommands(ctx);
    expect(commands[0]).toMatchObject({
      id: 'chat.stop', group: 'this-chat', label: 'Stop reply', meta: 'Review the change',
    });
    expect(commands[0].keys).toBeUndefined();
    commands[0].run();
    expect(cancelStream.mock.calls).toEqual([['right']]);
    expect(buildCommands(makeCtx({ cancelStream })).some((c) => c.id === 'chat.stop')).toBe(false);
    expect(buildCommands(makeCtx({ cancelStream, focusedChat: { ...focusedChat, status: 'idle' } }))
      .some((c) => c.id === 'chat.stop')).toBe(false);
  });

  it('names navigation rows by their place, without Open, keeping command ids and shortcuts', () => {
    const commands = buildCommands(makeCtx({ hasActiveProject: true, openAllTasks: vi.fn() }));
    expect(commands.filter((c) => c.group === 'nav').some((c) => /^open\b/i.test(c.label))).toBe(false);
    expect(commands.find((c) => c.id === 'nav.home')).toMatchObject({ label: 'Home', keys: expect.stringMatching(/H$/) });
    expect(commands.find((c) => c.id === 'nav.branches')?.label).toBe('Map as doc');
  });

  it('offers All tasks right after Pages, when the shell can open it', () => {
    const openAllTasks = vi.fn();
    const cmds = buildCommands(makeCtx({ hasActiveProject: true, openAllTasks }));
    const navIds = cmds.filter((c) => c.group === 'nav').map((c) => c.id);
    expect(navIds[navIds.indexOf('nav.spaces') + 1]).toBe('nav.all-tasks');
    const allTasks = cmds.find((c) => c.id === 'nav.all-tasks')!;
    expect(allTasks.label).toBe('All tasks');
    allTasks.run();
    expect(openAllTasks).toHaveBeenCalledOnce();
    expect(buildCommands(makeCtx({ hasActiveProject: true })).some((c) => c.id === 'nav.all-tasks')).toBe(false);
  });

  it('offers Open Skills, which opens Settings › Skills, with or without a workspace, after the other actions', () => {
    const setPage = vi.fn();
    const alone = buildCommands(makeCtx({ setPage }));
    expect(alone.map((c) => c.id)).toEqual(['skills.open']);
    alone[0].run();
    expect(setPage).toHaveBeenCalledWith('skills');
    const companion = { name: 'Robin', ask: vi.fn(), today: vi.fn(), newConversation: vi.fn(), settings: vi.fn() };
    const actions = buildCommands(makeCtx({ hasActiveProject: true, companion })).filter((c) => c.group === 'action').map((c) => c.id);
    expect(actions.slice(0, 4)).toEqual(['companion.ask', 'companion.today', 'companion.new', 'companion.settings']);
    expect(actions.indexOf('skills.open')).toBeGreaterThan(actions.indexOf('action.permissions'));
  });

  it('offers New scheduled job, which opens Scheduled and asks it for the New job form', () => {
    takeNewScheduledJobRequest();
    const setPage = vi.fn();
    const command = buildCommands(makeCtx({ hasActiveProject: true, setPage })).find((c) => c.id === 'scheduled.new')!;
    expect(command).toMatchObject({ group: 'action', label: 'New scheduled job' });
    expect(rankCommands(buildCommands(makeCtx({ hasActiveProject: true })), 'new sched').map((c) => c.id)).toContain('scheduled.new');
    command.run();
    expect(setPage).toHaveBeenCalledWith('scheduled');
    // The page takes the request once it is on screen (Scheduled.test.tsx).
    expect(takeNewScheduledJobRequest()).toBe(true);
    expect(takeNewScheduledJobRequest()).toBe(false);
    // Without a workspace there is nowhere to schedule a job.
    expect(buildCommands(makeCtx()).some((c) => c.id === 'scheduled.new')).toBe(false);
  });

  it('offers New temporary chat right after New thread, where the shell can start one', () => {
    const createTemporaryChat = vi.fn();
    const actions = buildCommands(makeCtx({ hasActiveProject: true, createTemporaryChat })).filter((c) => c.group === 'action');
    const ids = actions.map((c) => c.id);
    expect(ids[ids.indexOf('thread.new') + 1]).toBe('thread.new-temporary');
    const command = actions.find((c) => c.id === 'thread.new-temporary')!;
    expect(command).toMatchObject({ label: 'New temporary chat' });
    command.run();
    expect(createTemporaryChat).toHaveBeenCalledOnce();
    expect(buildCommands(makeCtx({ hasActiveProject: true })).some((c) => c.id === 'thread.new-temporary')).toBe(false);
  });

  it('offers Open terminal with ⌃`, after the new-chat rows, where there is a workspace to open it in', () => {
    const openTerminal = vi.fn();
    const actions = buildCommands(makeCtx({ hasActiveProject: true, createTemporaryChat: vi.fn(), openTerminal })).filter((c) => c.group === 'action');
    const ids = actions.map((c) => c.id);
    expect(ids[ids.indexOf('thread.new-temporary') + 1]).toBe('action.terminal');
    const command = actions.find((c) => c.id === 'action.terminal')!;
    expect(command).toMatchObject({ label: 'Open terminal', keys: expect.stringMatching(/`$/) });
    command.run();
    expect(openTerminal).toHaveBeenCalledOnce();
    expect(buildCommands(makeCtx({ hasActiveProject: true })).some((c) => c.id === 'action.terminal')).toBe(false);
    expect(buildCommands(makeCtx({ openTerminal })).some((c) => c.id === 'action.terminal')).toBe(false);
  });

  it('adds weave/digest/export/clear when selection has ≥2 items', () => {
    const cmds = buildCommands(makeCtx({ hasActiveProject: true, digestEnabled: true, selection: new Set(['n1', 'n2']) }));
    const actionIds = cmds.filter((c) => c.group === 'action').map((c) => c.id);
    expect(actionIds).toEqual(expect.arrayContaining([
      'action.weave', 'action.digest', 'action.export', 'action.clear',
    ]));
  });

  it('offers no Digest command while Settings › Digest is off', () => {
    const ids = buildCommands(makeCtx({ hasActiveProject: true, selection: new Set(['n1', 'n2']) })).map((c) => c.id);
    expect(ids).not.toContain('nav.digest');
    expect(ids).not.toContain('action.digest');
    expect(ids).toEqual(expect.arrayContaining(['nav.map', 'action.weave', 'action.export']));
    expect(buildCommands(makeCtx({ hasActiveProject: true, digestEnabled: true })).map((c) => c.id)).toContain('nav.digest');
  });
});

describe('Bot mode commands', () => {
  it('offers Bots, before Pages, only while Settings › Experimental › Bots is on', () => {
    const setPage = vi.fn();
    expect(buildCommands(makeCtx({ hasActiveProject: true, setPage })).map((c) => c.id)).not.toContain('nav.bots');
    const commands = buildCommands(makeCtx({ hasActiveProject: true, setPage, botModeEnabled: true }));
    const navIds = commands.filter((c) => c.group === 'nav').map((c) => c.id);
    expect(navIds[navIds.indexOf('nav.spaces') - 1]).toBe('nav.bots');
    const bots = commands.find((c) => c.id === 'nav.bots')!;
    expect(bots.label).toBe('Bots');
    bots.run();
    expect(setPage).toHaveBeenCalledWith('bots');
  });

  const chats = [{ id: 'bot-task', title: 'Fix phone keyboard', projectId: 'w2', projectName: 'Michi' }];
  const recentThreads = [{ treeId: 't1', projectId: 'w2', rootNodeId: 'bot-task', name: 'Fix phone keyboard', projectName: 'Michi', at: 1 }];

  it('hands a Bot’s conversation to Bot mode instead of switching workspace and opening a pane (D13)', () => {
    const ctx = makeCtx({ allChats: chats, recentThreads, openThread: vi.fn(), openBotConversation: vi.fn(() => true) });
    const commands = buildCommands(ctx);
    commands.find((c) => c.id === 'chat.bot-task')!.run();
    commands.find((c) => c.group === 'recent')!.run();
    expect(ctx.openBotConversation).toHaveBeenCalledTimes(2);
    expect(ctx.openBotConversation).toHaveBeenCalledWith('bot-task');
    expect(ctx.switchProject).not.toHaveBeenCalled();
    expect(ctx.openChat).not.toHaveBeenCalled();
    expect(ctx.openThread).not.toHaveBeenCalled();
  });

  it('opens any other conversation as before, with or without Bot mode', () => {
    for (const openBotConversation of [undefined, vi.fn(() => false)]) {
      const ctx = makeCtx({ allChats: chats, recentThreads, openThread: vi.fn(), openBotConversation });
      const commands = buildCommands(ctx);
      commands.find((c) => c.id === 'chat.bot-task')!.run();
      commands.find((c) => c.group === 'recent')!.run();
      expect(ctx.switchProject).toHaveBeenCalledWith('w2');
      expect(ctx.openChat).toHaveBeenCalledWith('bot-task');
      expect(ctx.openThread).toHaveBeenCalledWith('w2', 't1');
    }
  });
});

describe('the agent’s commands (DESIGN-v2 §1.2)', () => {
  const companion = () => ({
    name: 'Robin', ask: vi.fn(), today: vi.fn(), newConversation: vi.fn(), settings: vi.fn(),
    checkIns: { checkNow: vi.fn(), paused: false, togglePause: vi.fn() },
  });

  it('lists them under its name, in order, with ⌘J and ⇧⌘J', () => {
    const c = companion();
    const rows = buildCommands(makeCtx({ companion: c })).filter((cmd) => cmd.id.startsWith('companion.'));
    expect(rows.map((cmd) => [cmd.label, cmd.keys])).toEqual([
      ['Ask Robin', expect.stringMatching(/J$/)],
      ['Robin: Today', expect.stringMatching(/J$/)],
      ['Robin: Check now', undefined],
      ['Turn Robin off', undefined],
      ['Robin: New conversation', undefined],
      ['Robin: Settings', undefined],
    ]);
    expect(rows[1].keys).not.toBe(rows[0].keys);
    for (const [id, fn] of [['companion.ask', c.ask], ['companion.today', c.today], ['companion.check', c.checkIns.checkNow],
      ['companion.pause', c.checkIns.togglePause], ['companion.new', c.newConversation], ['companion.settings', c.settings]] as const) {
      rows.find((cmd) => cmd.id === id)!.run();
      expect(fn).toHaveBeenCalledOnce();
    }
  });

  it('offers only Turn <name> on while it is off (Q29), and leaves check-ins out until they can act', () => {
    const paused = { ...companion(), checkIns: { checkNow: vi.fn(), paused: true, togglePause: vi.fn() } };
    const off = buildCommands(makeCtx({ companion: paused })).filter((cmd) => cmd.id.startsWith('companion.'));
    expect(off.map((cmd) => cmd.label)).toEqual(['Turn Robin on']);
    off[0]!.run();
    expect(paused.checkIns.togglePause).toHaveBeenCalledOnce();
    const { checkIns: _none, ...chatOnly } = companion();
    const ids = buildCommands(makeCtx({ companion: chatOnly })).map((cmd) => cmd.id);
    expect(ids).toEqual(expect.arrayContaining(['companion.ask', 'companion.today', 'companion.new', 'companion.settings']));
    expect(ids).not.toContain('companion.check');
    expect(ids).not.toContain('companion.pause');
  });
});

describe('workspace commands', () => {
  it('notes the remote backend of remote workspaces and finds them by it', () => {
    const cmds = buildCommands(makeCtx({
      workspaces: [{ id: 'w1', name: 'Stocks' }, { id: 'w2', name: 'Bonds', remoteNote: 'Remote · Dev desktop' }],
    }));
    const rows = cmds.filter((c) => c.group === 'workspace');
    // The name alone: the Workspaces section and the row's end say what it is.
    expect(rows.map((c) => [c.label, c.meta])).toEqual([
      ['Stocks', undefined],
      ['Bonds', 'Remote · Dev desktop'],
    ]);
    expect(rankCommands(rows, 'dev desktop').map((c) => c.id)).toEqual(['workspace.switch.w2']);
  });

  it('finds a chat by the workspace it lives in, and marks where the words sit in a name', () => {
    const rows: Command[] = [
      { id: 'a', group: 'chat', label: 'Fireworks', where: 'Tokyo trip', run: () => {} },
      { id: 'b', group: 'chat', label: 'Groceries', run: () => {} },
    ];
    expect(rankCommands(rows, 'tokyo').map((c) => c.id)).toEqual(['a']);
    expect(matchRanges('Fireworks', ' WORK ')).toEqual([[4, 8]]);
    expect(matchRanges('Fireworks', 'tokyo', ['Tokyo trip'])).toEqual([]);
    expect(matchRanges('İstanbul', 'stan')).toEqual([]);
  });
});

describe('ranking', () => {
  const row = (id: string, label: string, extra: Partial<Command> = {}): Command => ({ id, group: 'nav', label, run: () => {}, ...extra });
  const ids = (cmds: Command[], query: string) => rankCommands(cmds, query).map((c) => c.id);

  it('finds each word on its own, in any order', () => {
    const rows = [row('jobs', 'Open scheduled jobs'), row('perm', 'Permission settings'), row('arch', 'Archive current thread')];
    expect(ids(rows, 'sched jobs')).toEqual(['jobs']);
    expect(ids(rows, 'settings perm')).toEqual(['perm']);
    expect(ids(rows, 'arch thread')).toEqual(['arch']);
    // Every word has to match.
    expect(ids(rows, 'sched perm')).toEqual([]);
  });

  it('puts a name that starts with the word first, then one with a word that starts with it, then the rest', () => {
    const rows = [row('inside', 'Roadmaps'), row('word', 'Open map'), row('start', 'Map overview')];
    expect(ids(rows, 'map')).toEqual(['start', 'word', 'inside']);
    // Rows that match as well keep their order.
    expect(ids([row('a', 'Open map'), row('b', 'Open maps')], 'map')).toEqual(['a', 'b']);
  });

  it('finds short words only where a word starts, and meta and workspace only there too', () => {
    const rows = [row('home', 'Go to home'), row('open', 'Open map'), row('meta', 'Usage', { meta: 'latest' }), row('test', 'Tests')];
    expect(ids(rows, 'o')).toEqual(['open']);
    expect(ids(rows, 'test')).toEqual(['test']);
  });

  it('finds an abbreviation of a name, after every fuller match', () => {
    const rows = [row('share', 'Share project'), row('shop', 'Shopping list')];
    expect(ids(rows, 'shpr')).toEqual(['share']);
    expect(matchRanges('Share project', 'shpr')).toEqual([[0, 2], [6, 8]]);
    expect(commandScore(row('share', 'Share project'), 'shpr')).toBeLessThan(commandScore(row('shop', 'Shopping list'), 'shop')!);
  });

  it('finds words anywhere in Chinese and Japanese names, which have no spaces', () => {
    const rows = [row('sync', '跨机器设置同步'), row('page', 'Pages、文件预览与批注')];
    expect(ids(rows, '设置')).toEqual(['sync']);
    expect(ids(rows, '预览')).toEqual(['page']);
    expect(ids(rows, '跨机')).toEqual(['sync']);
    expect(commandScore(rows[0], '跨机')).toBeGreaterThan(commandScore(rows[0], '设置')!);
    expect(matchRanges('跨机器设置同步', '设置')).toEqual([[3, 5]]);
  });
});

describe('recent threads', () => {
  const tree = (id: string, lastActiveAt: number, extra: Partial<Tree> = {}): Tree =>
    ({ id, rootNodeId: `n-${id}`, createdAt: 1, lastActiveAt, ...extra });
  const project = (id: string, trees: Tree[], extra: Partial<Project> = {}) =>
    ({ id, name: `Workspace ${id}`, trees, ...extra }) as Pick<Project, 'id' | 'name' | 'trees' | 'deletedAt' | 'archivedAt'>;

  it('picks the latest live threads across workspaces, newest first, named as the sidebar names them', () => {
    const recent = selectRecentThreads([
      project('a', [tree('t1', 10, { name: 'Named' }), tree('t2', 40), tree('t3', 90, { archivedAt: 1 })]),
      project('b', [tree('t4', 30), tree('t5', 50)]),
      project('c', [tree('t6', 99)], { deletedAt: 1 }),
    ], { 'n-t2': { title: 'Root title' }, 'n-t5': { title: 'Gone', deletedAt: 2 }, 'n-t4': { pageId: 'page-1' } });
    expect(recent.map((t) => [t.treeId, t.name, t.projectName])).toEqual([
      ['t2', 'Root title', 'Workspace a'],
      ['t1', 'Named', 'Workspace a'],
    ]);
  });

  it('stops at the limit and leaves out the thread on screen', () => {
    const trees = [tree('t1', 1), tree('t2', 2), tree('t3', 3), tree('t4', 4), tree('t5', 5), tree('t6', 6), tree('t7', 7)];
    const ids = (exclude?: { projectId: string; treeId: string }) =>
      selectRecentThreads([project('a', trees)], {}, { exclude }).map((t) => t.treeId);
    expect(ids()).toEqual(['t7', 't6', 't5', 't4', 't3']);
    expect(ids({ projectId: 'a', treeId: 't7' })).toEqual(['t6', 't5', 't4', 't3', 't2']);
    expect(ids({ projectId: 'other', treeId: 't7' })[0]).toBe('t7');
  });

  it('builds Recent rows that open their thread and name its workspace', () => {
    const openThread = vi.fn();
    const cmds = buildCommands(makeCtx({
      openThread,
      recentThreads: [{ treeId: 't1', projectId: 'w1', rootNodeId: 'n1', name: 'Fireworks', projectName: 'Tokyo trip', at: 42 }],
    }));
    const row = cmds.find((c) => c.group === 'recent')!;
    // Its last activity goes with it: the palette writes it at the row's end.
    expect([row.label, row.where, row.prefetchNodeId, row.at]).toEqual(['Fireworks', 'Tokyo trip', 'n1', 42]);
    row.run();
    expect(openThread).toHaveBeenCalledWith('w1', 't1');
    expect(buildCommands(makeCtx({ recentThreads: [] })).some((c) => c.group === 'recent')).toBe(false);
  });
});
