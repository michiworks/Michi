import { type BotProfile, type BotsSnapshot, type DecisionDto, type WorkFacts, type WorkSuggestion, type WorkTask, withWorkState } from 'michi-shared';

/** The mock's four Bots and their work, for the component tests and for looking at a surface without a backend. */

export const NOW = new Date(2026, 11, 23, 15, 0).getTime();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const bot = (id: string, name: string, hue: number, over: Partial<BotProfile> = {}): BotProfile => ({
  id, name, hue, seed: name, charter: '', scope: [], builtin: false, nodeId: `n-${id}`, homeWorkspaceId: 'w-michi',
  runtime: { runtimeId: 'claude-code', modelId: 'claude-opus-5-6' }, permissionTier: 'trust', revision: 1, createdAt: NOW - 90 * DAY, updatedAt: NOW, archivedAt: null, unread: false, ...over,
});

export const task = (id: string, botId: string, title: string, over: Partial<WorkTask> = {}): WorkTask => ({
  id, botId, title, parentId: null, afterId: null, position: 0, detail: '', detailWas: null, place: over.parentId ? 'inline' : 'own', workspaceId: 'w-michi',
  nodeId: over.parentId ? null : `n-${id}`, turnId: null, outcome: null, result: null, answer: null, did: [], why: null, words: [], waitsFor: null, checkAt: null, routineId: null,
  from: null, haltedAt: null, closedAt: over.outcome ? NOW - HOUR : null, seenAt: over.parentId ? NOW : null, createdAt: NOW - DAY, updatedAt: NOW, ...over,
});

export const decision = (id: string, botId: string, question: string, over: Partial<DecisionDto> = {}): DecisionDto => ({
  id, botId, question, workspaceId: 'w-michi', taskId: null, nodeId: `n-${botId}`, source: 'question', ref: null, why: null, options: [], pick: null, act: null, stakes: 'none',
  answer: null, answeredBy: null, status: 'open', askedAt: NOW - HOUR, answeredAt: null, dueAt: null, seenAt: null, ...over,
});

export const suggestion = (id: string, botId: string, title: string, over: Partial<WorkSuggestion> = {}): WorkSuggestion => ({
  id, botId, title, workspaceId: 'w-michi', why: '', detail: title, from: { kind: 'task', id: 'passports', title: 'Renew the passports' }, until: NOW + 14 * DAY, createdAt: NOW - HOUR, ...over,
});

const steps = (parentId: string, botId: string, list: Array<[id: string, title: string, over?: Partial<WorkTask>]>) =>
  list.map(([id, title, over], position) => task(id, over?.botId ?? botId, title, { parentId, position, ...over }));

export function fixtureSnapshot(facts: Partial<WorkFacts> = {}): BotsSnapshot {
  const bots = [
    bot('travel', 'Travel', 0, { charter: 'Plans trips and books what you pick.', nodeId: 'n-travel' }),
    bot('builder', 'Builder', 4, { charter: 'Owns the Michi project.', scope: [{ workspaceId: 'w-michi' }] }),
    bot('front', 'Frontend', 1, { charter: 'Owns the front end of every project.', scope: [{ workspaceId: 'w-michi', path: 'frontend' }, { workspaceId: 'w-landing', path: 'web' }] }),
    bot('tester', 'Tester', 2, { charter: 'Tries every change before it ships.', scope: [{ workspaceId: null }] }),
  ];
  const rows: WorkTask[] = [
    task('home', 'travel', 'Home for New Year', {
      detail: 'Two people, one cat at home. Back before work starts on the 4th.',
      words: [{ id: 'w1', text: 'Get us home for New Year. The cat stays.', at: NOW - DAY, by: 'user', turnId: 't0' }],
    }),
    ...steps('home', 'travel', [
      ['dates', 'Agree on the dates', { outcome: 'done', result: 'Dec 27 to Jan 3', did: ['Read both calendars', 'Asked Mum, she said the 27th'] }],
      ['flights', 'Flights', { place: 'own', nodeId: 'n-flights', did: ['Compared 14 flights', 'Dropped 6 with a stop'] }],
      ['sitter', 'Cat sitter', { did: ['Wrote to two sitters', 'Yuki is free all week'] }],
      ['pickup', 'Ride from the airport', { afterId: 'flights' }],
      ['gifts', 'Gifts for the family', { turnId: 't-gifts' }],
    ]),
    task('norway', 'travel', 'Norway, next summer', { detail: 'Ten days in June, two people, no car.', createdAt: NOW - HOUR }),
    ...steps('norway', 'travel', [
      ['route', 'Route', { outcome: 'done', result: 'Bergen, Flåm, Lofoten' }],
      ['weeks', 'Best weeks', { outcome: 'done', result: 'June 12 to 21' }],
      ['huts', 'Huts', { waitsFor: 'Flåm', checkAt: NOW + DAY }],
      ['budget', 'Budget', { afterId: 'huts' }],
    ]),
    task('passports', 'travel', 'Renew the passports', { outcome: 'done', result: 'Both are ready to collect from Monday.', closedAt: NOW - 7 * HOUR }),
    task('drafts', 'builder', 'Comment drafts survive a restart', { detail: 'A half-written comment must still be there after Michi restarts.' }),
    ...steps('drafts', 'builder', [
      ['repro', 'Reproduce it', { outcome: 'done', result: 'Drafts live only in memory' }],
      ['save', 'Save drafts on disk', { outcome: 'done', result: 'Written on every pause in typing', afterId: 'repro' }],
      ['show', 'Show the saved draft', { botId: 'front', place: 'own', nodeId: 'n-show', afterId: 'save' }],
      ['move', 'Move old drafts', { turnId: 't-move', afterId: 'save' }],
      ['test', 'Test on Mac and Linux', { botId: 'tester', place: 'own', nodeId: 'n-test', afterId: 'show' }],
      ['join', 'Put it together', { afterId: 'test' }],
    ]),
    task('ring', 'front', 'One focus ring everywhere'),
  ];
  const decisions = [
    decision('d-flight', 'travel', 'Which flight home?', {
      taskId: 'flights', why: 'The direct one is almost full.', stakes: 'pays', act: 'Book it', pick: 0, dueAt: NOW + 2 * HOUR,
      options: [
        { label: '10:20 → 13:05', facts: ['Direct', '2 h 45', '¥52,400'] },
        { label: '07:15 → 12:10', facts: ['1 stop', '4 h 55', '¥38,900'] },
        { label: '18:40 → 21:25', facts: ['Direct', '2 h 45', '¥61,000'] },
      ],
    }),
    decision('d-sitter', 'travel', 'Pay Yuki a ¥8,000 deposit?', { taskId: 'sitter', stakes: 'pays', act: 'Pay it', dueAt: NOW + DAY, options: [{ label: 'Pay ¥8,000 now' }, { label: 'Look for someone else' }], pick: 0 }),
    decision('d-ring', 'front', 'Notes: darker sidebar, or a white ring?', { taskId: 'ring', options: [{ label: 'Darker sidebar' }, { label: 'White ring' }] }),
    decision('d-steps', 'builder', 'Move old drafts in one step or two?', {
      taskId: 'move', why: 'It can be undone at any point.', status: 'answered', answeredBy: 'bot', answer: 'Two steps', pick: 1, answeredAt: NOW - 2 * HOUR, options: [{ label: 'One step' }, { label: 'Two steps' }],
    }),
  ];
  return {
    bots,
    tasks: withWorkState(rows, {
      openDecision: new Map(decisions.filter((d) => d.status === 'open' && d.taskId).map((d) => [d.taskId!, d.id])),
      busyNodes: new Set(['n-show']),
      activeTurns: new Set(['t-gifts', 't-move']),
      ...facts,
    }),
    decisions,
    now: {
      gifts: { text: 'Checking what ships by the 26th', n: 6, at: NOW },
      show: { text: 'Fitting it above the composer', n: 1, at: NOW },
      move: { text: 'Moving old drafts', n: 96, at: NOW },
    },
    made: [],
    talk: [],
    suggestions: [],
  };
}
