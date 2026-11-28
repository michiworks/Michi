import { PAGE_LIMITS, blockLocation, pageBlockText, pageBlockTitle, type BlockSource, type ChangeSource, type PageBlock } from 'michi-shared';
import { blockSnapshot } from '../pages/changeSnapshots';
import { invalidatePages, newPageId, PageWriteError, pagesTransaction } from '../pages/core';
import { livePageEditLease, maintenanceBusyError } from '../pages/editLeases';
import { assertMaintenanceAuthority } from '../pages/maintenanceRepository';
import { largestBlocks, pageBudgetStatus, pageTextSize } from '../pages/pageBudget';
import { planAgentEdits, writeChanges } from '../pages/pageWrites';
import { getDatabase, getPage, insertTopicPage, liveTaskDatabaseId, savePageContent } from '../pages/repository';
import { applyWatchDatabaseSet } from '../pages/databaseWrites';
import { listTasks } from '../pages/taskList';
import { TASK_COLUMN, type PageWriteResult } from 'michi-shared';
import { withoutSources } from './firstRunSources';
import { homeRunFor, type HomeToolContext } from './firstRunTools';
import { parseHomeWriteOps } from './firstRunWriter';
import { isTopicPageOf, listTopicPages, workspaceHomePageId } from './homeEdit';
import type { HomeRunRecord } from './firstRunStore';

const invalid = (message: string) => new PageWriteError(400, 'invalid', message);

/** The editor pass bound to this send, still open; any other run gets a refusal naming the pass. */
function openEditRun(context: HomeToolContext, args: Record<string, unknown>): HomeRunRecord {
  const run = homeRunFor(context);
  if (!run || run.kind !== 'home-edit') throw new PageWriteError(409, 'invalid', 'This tool is only available while Pages upkeep tidies a workspace home or topic page');
  assertMaintenanceAuthority(context);
  if (args.sourceTurnId !== run.id) throw invalid(`Use sourceTurnId "${run.id}" for this run`);
  if (run.state !== 'active') throw new PageWriteError(409, 'stale_revision', `This editor pass already finished (${run.state})`);
  return run;
}

/** The home whose topic pages this pass sees: the page it edits, or the home of the topic page it edits. */
function homeOf(run: HomeRunRecord, ownerUserId: string): string {
  const homePageId = workspaceHomePageId(run.workspaceId, ownerUserId);
  if (!homePageId) throw new PageWriteError(404, 'not_found', 'This workspace has no home page');
  return homePageId;
}

function sourceOf(context: HomeToolContext): { block: BlockSource; change: ChangeSource } {
  const block: BlockSource = { nodeId: context.execution.nodeId, turnId: context.execution.turnId, assistantId: context.execution.assistantId };
  return { block, change: { kind: 'maintenance', ...block, jobId: context.jobId, runId: context.execution.runId, evidence: [] } };
}

function stringList(value: unknown, name: string, max: number): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > max || value.some((entry) => typeof entry !== 'string' || !entry.trim() || entry.length > 200)) {
    throw invalid(`${name} must list 1-${max} ids`);
  }
  if (new Set(value).size !== value.length) throw invalid(`${name} names a block twice`);
  return value as string[];
}

/**
 * Moves whole blocks from the page this pass edits (the home or a topic page)
 * onto another of the home's topic pages, word for word with their sources,
 * creating the topic page when a title is given. Both sides are recorded in
 * one batch, deletions on the page and insertions on the topic page, so undoing
 * the move puts the blocks back as it takes them off the topic page, both or
 * neither, or only on the page while the topic page is in the trash
 * (applyHistoryBatch), and undoing the run also puts a topic page it made in
 * the Trash. A block a person added stays.
 */
export function moveBlocksToTopicPage(context: HomeToolContext, args: Record<string, unknown>, now: number) {
  const run = openEditRun(context, args);
  if (args.pageId !== run.targetPageId) throw new PageWriteError(404, 'not_found', 'Blocks move only from the page this pass edits');
  const homePageId = homeOf(run, context.ownerUserId);
  const fromHome = run.targetPageId === homePageId;
  const blockIds = stringList(args.blockIds, 'blockIds', PAGE_LIMITS.blocks);
  const toPageId = typeof args.toPageId === 'string' ? args.toPageId : undefined;
  const toTitle = typeof args.toTitle === 'string' ? args.toTitle.trim() : undefined;
  if (!!toPageId === !!toTitle) throw invalid('Name either toPageId (an existing topic page) or toTitle (a new one)');
  if (toTitle !== undefined && (!toTitle || toTitle.length > PAGE_LIMITS.title)) throw invalid(`toTitle must be 1-${PAGE_LIMITS.title} characters`);
  // Only the home's pass makes topic pages; a topic page's pass would otherwise split one subject back into several.
  if (toTitle !== undefined && !fromHome) throw invalid('A topic page\'s pass moves blocks only onto an existing topic page (toPageId); keep a still open item here in a line, or delete what is done');
  const { block: blockSource, change } = sourceOf(context);
  return pagesTransaction(() => {
    assertMaintenanceAuthority(context);
    const home = getPage(run.targetPageId, context.ownerUserId, { write: true });
    const lease = livePageEditLease(home.id, now);
    if (lease) throw maintenanceBusyError(lease);
    const where = fromHome ? 'the home' : 'this page';
    const moving = blockIds.map((id) => {
      const block = home.blocks.find((entry) => entry.id === id);
      if (!block) throw new PageWriteError(404, 'not_found', `Block ${id} is not on ${where}`);
      if (block.edit && !block.sources?.length) throw invalid(`Block ${id} was added by a person; leave it on ${where}`);
      return block;
    });
    if (toPageId && (toPageId === home.id || !isTopicPageOf(homePageId, toPageId, context.ownerUserId))) {
      throw new PageWriteError(404, 'not_found', 'toPageId is not another of this workspace\'s topic pages; use toTitle to make one');
    }
    const target = toPageId ? getPage(toPageId, context.ownerUserId, { write: true })
      : insertTopicPage({ ownerUserId: context.ownerUserId, workspaceId: home.workspaceId, title: toTitle!, source: change, now });
    if (target.blocks.length + moving.length > PAGE_LIMITS.blocks) {
      throw invalid(`The topic page would hold ${target.blocks.length + moving.length} blocks, over the ${PAGE_LIMITS.blocks} a page may hold; move them onto another topic page`);
    }
    const planned = planAgentEdits({ page: home, ownerUserId: context.ownerUserId, source: blockSource,
      rawOps: moving.map((block) => ({ op: 'delete', id: block.id, ...(block.rev !== undefined ? { expectRev: block.rev } : {}) })), now, atomic: true });
    // A deletion that became a proposal would leave the block on both pages.
    if (planned.records.some((record) => record.proposal)) throw invalid(`A person edited one of these blocks; leave it on ${where}`);
    const revision = target.revision + 1;
    const moved = moving.map((block) => ({ ...block, rev: revision }) as PageBlock);
    const topic = savePageContent(target.id, context.ownerUserId, { ...target, blocks: [...target.blocks, ...moved], revision },
      { source: change, now, expectedRevision: target.revision });
    const updated = savePageContent(home.id, context.ownerUserId, { ...home, blocks: planned.working, revision: home.revision + 1 },
      { source: change, now, expectedRevision: home.revision });
    const batchId = newPageId('batch');
    writeChanges({ page: home, owner: context.ownerUserId, source: change, batchId, now, appliedRev: updated.revision, records: planned.records });
    // Each insertion where it landed as the blocks went on one by one, so they come off again newest first.
    writeChanges({ page: target, owner: context.ownerUserId, source: change, batchId, now, appliedRev: topic.revision,
      records: moved.map((block, index) => {
        const blocks = topic.blocks.slice(0, target.blocks.length + index + 1);
        return { id: block.id, before: blockSnapshot(undefined, null, block.id),
          after: blockSnapshot(blocks.at(-1), blockLocation(blocks, blocks.length - 1), block.id), proposal: false };
      }) });
    invalidatePages([home.id, topic.id], now, 'agent');
    const left = { revision: updated.revision, blocks: updated.blocks.length, ...pageBudgetStatus(home.id, updated.blocks) };
    return {
      moved: blockIds, topicPage: { pageId: topic.id, title: topic.title, blocks: topic.blocks.length, size: pageTextSize(topic.blocks), created: !toPageId },
      ...(fromHome ? { home: left } : { page: left }),
    };
  });
}

/** One line per top-level block as a reader meets it: hidden, folded and shown blocks, with their sizes. */
export function pageOutline(blocks: readonly PageBlock[]): string[] {
  return blocks.map((block, index) => {
    const title = pageBlockTitle(block);
    const size = pageTextSize([block]);
    const head = `${index + 1}. ${block.type}${title ? ` "${title.slice(0, 80)}"` : ''} (${block.id}, ${size} chars)`;
    if (block.visibility === 'detail') return `${head}: hidden until opened`;
    if (block.type === 'toggle') return `${head}: folded`;
    const text = pageBlockText(block).replace(/\s+/g, ' ').trim();
    return `${head}: ${text.length > 160 ? `${text.slice(0, 160)}…` : text}`;
  });
}

/**
 * Shows a page as its reader meets it, with its size against its budget. On
 * the page this pass edits, `ops` plans a write without making it, so the pass
 * can check the page it would leave before its one final write.
 */
export function previewHomePage(context: HomeToolContext, args: Record<string, unknown>, now: number) {
  const run = openEditRun(context, args);
  const pageId = typeof args.pageId === 'string' ? args.pageId : '';
  const onTarget = pageId === run.targetPageId;
  const homePageId = homeOf(run, context.ownerUserId);
  if (!onTarget && pageId !== homePageId && !isTopicPageOf(homePageId, pageId, context.ownerUserId)) {
    throw new PageWriteError(404, 'not_found', 'Preview the home page or one of its topic pages');
  }
  const page = getPage(pageId, context.ownerUserId);
  let blocks = page.blocks;
  let proposals = 0;
  if (args.ops !== undefined) {
    if (!onTarget) throw invalid('Planned ops are previewed on the page this pass edits only');
    const ops = parseHomeWriteOps(withoutSources(args.ops, true).ops);
    const planned = planAgentEdits({ page, ownerUserId: context.ownerUserId, source: sourceOf(context).block, rawOps: ops, now, atomic: true });
    blocks = planned.working;
    proposals = planned.records.filter((record) => record.proposal).length;
  }
  const budget = pageBudgetStatus(page.id, blocks);
  return {
    pageId: page.id, title: page.title, planned: args.ops !== undefined, ...budget, fits: !budget.over,
    blocks: blocks.length, maxBlocks: PAGE_LIMITS.blocks, ...(proposals ? { proposals } : {}),
    outline: pageOutline(blocks), largest: largestBlocks(blocks),
    ...(onTarget ? { topicPages: listTopicPages(homePageId, context.ownerUserId).filter((topic) => topic.pageId !== page.id) } : {}),
  };
}

const EDIT_TASK_LIMIT = 20;

function taskDatabaseOf(context: HomeToolContext): string {
  const databaseId = liveTaskDatabaseId(context.workspaceId, context.ownerUserId);
  if (!databaseId) throw new PageWriteError(404, 'not_found', 'This workspace has no task database');
  return databaseId;
}

/**
 * The editor pass pages through the workspace's tasks to tidy them: by status
 * and words, at most 20 a call, newest change first; nextCursor pages on.
 */
export function listEditTasks(context: HomeToolContext, args: Record<string, unknown>, now: number) {
  openEditRun(context, args);
  const databaseId = taskDatabaseOf(context);
  const statuses = Array.isArray(args.statuses) ? args.statuses.filter((status): status is string => typeof status === 'string') : undefined;
  const limit = typeof args.limit === 'number' ? args.limit : EDIT_TASK_LIMIT;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > EDIT_TASK_LIMIT) throw invalid(`limit must be between 1 and ${EDIT_TASK_LIMIT}`);
  const found = listTasks({ ownerUserId: context.ownerUserId, scope: { kind: 'workspace', workspaceId: context.workspaceId }, now, limit,
    ...(typeof args.query === 'string' && args.query.trim() ? { query: args.query } : {}),
    ...(statuses?.length ? { statuses } : {}),
    ...(typeof args.cursor === 'string' ? { cursor: args.cursor } : {}) });
  const database = getDatabase(databaseId, context.ownerUserId);
  return {
    databaseId, revision: database.revision, columns: TASK_COLUMN,
    tasks: found.items.map((item) => ({ id: item.rowId, rev: item.rev, task: item.task, status: item.status, statusSetBy: item.statusSetBy,
      next: item.next, conversationIds: item.conversationIds, updatedAt: new Date(item.updatedAt).toISOString().slice(0, 10) })),
    nextCursor: found.nextCursor,
  };
}

/**
 * Tidies tasks: row updates only, never a new or deleted task. A status or
 * cell a person set comes back as a suggestion. Several calls may follow
 * one another; each row's rev guards it.
 */
export function writeEditTasks(context: HomeToolContext, args: Record<string, unknown>, now: number): PageWriteResult {
  openEditRun(context, args);
  const databaseId = taskDatabaseOf(context);
  if (args.databaseId !== databaseId) throw new PageWriteError(404, 'not_found', 'The editor pass writes only this workspace\'s task database');
  if (!Array.isArray(args.ops) || args.ops.some((op) => !op || typeof op !== 'object' || (op as Record<string, unknown>).op !== 'row.update')) {
    throw invalid('The editor pass only updates tasks (row.update): close a stale or duplicate task by its status and next step, never add or delete one');
  }
  return pagesTransaction(() => {
    assertMaintenanceAuthority(context);
    const current = getDatabase(databaseId, context.ownerUserId, { write: true });
    return applyWatchDatabaseSet({ databaseId, workspaceId: context.workspaceId, ownerUserId: context.ownerUserId, jobId: context.jobId,
      expectedRevision: current.revision, ops: args.ops, execution: context.execution, authorize: () => assertMaintenanceAuthority(context), now });
  });
}
