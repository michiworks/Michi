import { isCrId, randomUuid, reviewSourceKey, type ReviewSourceRef } from 'michi-shared';
import { boundReviewPaneId } from './boundReviewPanes';

export type PaneItemKind = 'launcher' | 'files' | 'review' | 'file' | 'diff' | 'terminal' | 'browser' | 'page' | 'workflow-run';
export type PaneLauncherChoice = 'review' | 'terminal' | 'browser' | 'files' | 'side-chat';

interface PaneItemBase {
  id: string;
  kind: PaneItemKind;
  projectId: string;
  treeId: string | null;
  title: string;
  createdAt: number;
  width?: number;
}

export interface LauncherPaneItem extends PaneItemBase {
  kind: 'launcher';
  /** Chat pane that was focused when the launcher opened. Used by Blank branch. */
  anchorNodeId?: string;
}

export interface FilesPaneItem extends PaneItemBase {
  kind: 'files';
}

/**
 * What a Review pane shows. A CR opened from a link or a mention before its
 * revisions are known has no pair yet: it reads base..latest, and the pane keeps
 * the pair the source answers with.
 */
export type ReviewPaneSource = ReviewSourceRef | { kind: 'cr'; crId: string; pair?: undefined };

export type ReviewFileOrder = 'guide' | 'path';

export interface ReviewPaneView {
  /** The file shown; absent: the Overview. */
  file?: string;
  order: ReviewFileOrder;
  /** ⤢: the diff takes most of the pair's room and the chat narrows. */
  widened: boolean;
  /** The saved widths ⤢ replaced, put back when it ends (absent: the default width). */
  restoreWidths?: { chat?: number; review?: number };
}

export const DEFAULT_REVIEW_VIEW: ReviewPaneView = {
  order: 'guide', widened: false,
};

export interface ReviewPaneItem extends PaneItemBase {
  kind: 'review';
  /** The chat this Review sits beside, moves and closes with; its id is boundReviewPaneId(boundNodeId). */
  boundNodeId?: string;
  /** Absent: the workspace's working tree (a Review opened from the pane launcher or a workflow's Apply). */
  source?: ReviewPaneSource;
  view?: ReviewPaneView;
}

/** The source a Review pane reads. */
export function reviewPaneSource(item: ReviewPaneItem): ReviewPaneSource {
  return item.source ?? { kind: 'worktree', workspaceId: item.projectId, against: 'HEAD' };
}

/** A stable key for a pane source; a CR with no pair yet reads as its latest. */
export function reviewPaneSourceKey(source: ReviewPaneSource): string {
  return source.kind === 'cr' && !source.pair ? `cr:${source.crId}:latest` : reviewSourceKey(source as ReviewSourceRef);
}

export function reviewPaneView(item: ReviewPaneItem): ReviewPaneView {
  return item.view ?? DEFAULT_REVIEW_VIEW;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function isReviewPaneSource(value: unknown): value is ReviewPaneSource {
  if (!value || typeof value !== 'object') return false;
  const source = value as Record<string, unknown>;
  switch (source.kind) {
    case 'cr': {
      if (!isCrId(source.crId)) return false;
      if (source.pair === undefined) return true;
      const pair = source.pair as Record<string, unknown> | null;
      return !!pair && typeof pair === 'object' && (pair.from === 'base' || isRevision(pair.from)) && isRevision(pair.to);
    }
    case 'worktree':
      return isNonEmptyString(source.workspaceId) && (source.against === 'HEAD' || source.against === 'staged' || source.against === 'upstream');
    case 'commit':
      return isNonEmptyString(source.workspaceId) && isNonEmptyString(source.sha);
    case 'branch':
      return isNonEmptyString(source.workspaceId) && isNonEmptyString(source.base) && isNonEmptyString(source.head);
    case 'turn':
      return isNonEmptyString(source.workspaceId) && isNonEmptyString(source.nodeId) && isNonEmptyString(source.turnId);
    default:
      return false;
  }
}

function isSavedWidth(value: unknown): boolean {
  return value === undefined || (typeof value === 'number' && Number.isFinite(value) && value > 0);
}

function isReviewPaneView(value: unknown): value is ReviewPaneView {
  if (!value || typeof value !== 'object') return false;
  const view = value as Record<string, unknown>;
  if (view.file !== undefined && !isNonEmptyString(view.file)) return false;
  if (view.order !== 'guide' && view.order !== 'path') return false;
  if (typeof view.widened !== 'boolean') return false;
  if (view.restoreWidths === undefined) return true;
  const widths = view.restoreWidths as Record<string, unknown> | null;
  return !!widths && typeof widths === 'object' && isSavedWidth(widths.chat) && isSavedWidth(widths.review);
}

function isReviewPaneFields(item: Record<string, unknown>): boolean {
  if (item.boundNodeId !== undefined && (!isNonEmptyString(item.boundNodeId) || item.id !== boundReviewPaneId(item.boundNodeId))) return false;
  if (item.source !== undefined && !isReviewPaneSource(item.source)) return false;
  return item.view === undefined || isReviewPaneView(item.view);
}

export interface SourceLocation {
  line: number;
  column?: number;
}

export interface FilePaneItem extends PaneItemBase {
  kind: 'file';
  /** Initial destination suggestion; an open feedback editor keeps its captured target. */
  originChatNodeId?: string;
  filePath: string;
  viewMode: 'rendered' | 'source';
  diskState?: 'changed' | 'removed';
  /** Optional source location for scroll-to-line after load. Column is stored
   *  but horizontal positioning is not yet implemented. */
  sourceLocation?: SourceLocation;
  /** Raw link target checked before interpreting its numeric suffix as a source location. */
  sourceReferencePath?: string;
}

export interface DiffPaneItem extends PaneItemBase {
  kind: 'diff';
  filePath: string;
}

export interface TerminalPaneItem extends PaneItemBase {
  kind: 'terminal';
  surfaceId: string;
  cwd: string;
  /** A terminal a Michi backend runs (state/terminalTarget.ts); absent: Electron's local PTY when present. */
  transport?: 'backend';
  /** The backend that runs it; absent means this window's own. */
  backendConnectionId?: string;
}

export interface BrowserPaneItem extends PaneItemBase {
  kind: 'browser';
  surfaceId: string;
  url: string;
}

/** A native Page has an owning resource identity independent of the pane slot
 * that hosts it. The inherited projectId/treeId always describe that host slot. */
export interface PagePaneItem extends PaneItemBase {
  kind: 'page';
  backendConnectionId: string;
  workspaceId: string;
  pageId: string;
}

/** A Claude Code / Kiro CLI workflow run on a specific Backend. */
export interface WorkflowRunPaneItem extends PaneItemBase {
  kind: 'workflow-run';
  backendConnectionId: string;
  runId: string;
}

export type PaneItem =
  | LauncherPaneItem
  | FilesPaneItem
  | ReviewPaneItem
  | FilePaneItem
  | DiffPaneItem
  | TerminalPaneItem
  | BrowserPaneItem
  | PagePaneItem
  | WorkflowRunPaneItem;

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

// An Agent Run pane ('agent-run') stored by an earlier version is dropped: a Run now shows as its conversation's subagent.
const KINDS = new Set<PaneItemKind>(['launcher', 'files', 'review', 'file', 'diff', 'terminal', 'browser', 'page', 'workflow-run']);

export function isPaneItem(value: unknown): value is PaneItem {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  if (
    typeof item.id !== 'string' ||
    !KINDS.has(item.kind as PaneItemKind) ||
    typeof item.projectId !== 'string' ||
    !(typeof item.treeId === 'string' || item.treeId === null) ||
    typeof item.title !== 'string' ||
    typeof item.createdAt !== 'number'
  ) return false;
  if (item.width !== undefined && (typeof item.width !== 'number' || !Number.isFinite(item.width))) return false;
  if (item.kind === 'launcher') return item.anchorNodeId === undefined || typeof item.anchorNodeId === 'string';
  if (item.kind === 'files') return true;
  if (item.kind === 'review') return isReviewPaneFields(item);
  if (item.kind === 'file') {
    if (
      (item.originChatNodeId !== undefined && typeof item.originChatNodeId !== 'string')
      || typeof item.filePath !== 'string'
      || (item.viewMode !== 'rendered' && item.viewMode !== 'source')
      || (item.diskState !== undefined && item.diskState !== 'changed' && item.diskState !== 'removed')
    ) return false;
    if (item.sourceReferencePath !== undefined) {
      if (typeof item.sourceReferencePath !== 'string' || !item.sourceReferencePath || item.sourceLocation === undefined) return false;
    }
    if (item.sourceLocation !== undefined) {
      if (typeof item.sourceLocation !== 'object' || item.sourceLocation === null) return false;
      const loc = item.sourceLocation as Record<string, unknown>;
      if (!isPositiveSafeInteger(loc.line)) return false;
      if (loc.column !== undefined && !isPositiveSafeInteger(loc.column)) return false;
    }
    return true;
  }
  if (item.kind === 'diff') return typeof item.filePath === 'string';
  if (item.kind === 'terminal') {
    return typeof item.surfaceId === 'string' && typeof item.cwd === 'string'
      && (item.transport === undefined || item.transport === 'backend')
      && (item.backendConnectionId === undefined || typeof item.backendConnectionId === 'string');
  }
  if (item.kind === 'browser') return typeof item.surfaceId === 'string' && typeof item.url === 'string';
  if (item.kind === 'page') {
    return typeof item.backendConnectionId === 'string'
      && typeof item.workspaceId === 'string'
      && typeof item.pageId === 'string'
      && item.id === pagePaneId(item.backendConnectionId, item.workspaceId, item.pageId);
  }
  return typeof item.backendConnectionId === 'string' && typeof item.runId === 'string';
}

function fnv1a(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

export function singletonPaneId(kind: 'file' | 'diff', projectId: string, filePath: string): string {
  return `pane:${kind}:${fnv1a(`${projectId}\0${filePath}`)}`;
}

/** Stable native Page identity includes its backend and owning workspace. */
export function pagePaneId(backendConnectionId: string, workspaceId: string, pageId: string): string {
  return `pane:page:${encodeURIComponent(backendConnectionId)}:${encodeURIComponent(workspaceId)}:${encodeURIComponent(pageId)}`;
}

/** Stable per-window pane identity for a workflow run on a specific Backend. */
export function workflowRunPaneId(backendConnectionId: string, runId: string): string {
  return `pane:workflow-run:${encodeURIComponent(backendConnectionId)}:${encodeURIComponent(runId)}`;
}

export function uniquePaneId(kind: 'launcher' | 'terminal' | 'browser' | 'review'): string {
  return `pane:${kind}:${randomUuid()}`;
}

export function paneItemTitle(item: PaneItem): string {
  if (item.title.trim()) return item.title;
  if (item.kind === 'file' || item.kind === 'diff') {
    return item.filePath.split('/').filter(Boolean).pop() ?? item.filePath;
  }
  if (item.kind === 'launcher') return 'New pane';
  if (item.kind === 'files') return 'Files';
  if (item.kind === 'review') return 'Review';
  if (item.kind === 'page') return 'Page';
  if (item.kind === 'workflow-run') return 'Workflow';
  return item.kind === 'terminal' ? 'Terminal' : 'Browser';
}

export const DEFAULT_BROWSER_URL = 'https://www.google.com/';

export function normalizeBrowserUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const withProtocol = /^[a-z][a-z\d+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const url = new URL(withProtocol);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Parse an optional trailing `:line` or `:line:column` source location from a
 * file path string. Returns the clean file path and any parsed location.
 *
 * Only strips the suffix when the trailing colon-separated segments are positive
 * integers. This is safe for Windows drive-letter paths like `C:\file.ts:42`
 * because a drive letter is not a positive integer.
 */
export function parseSourceLocation(raw: string): { filePath: string; line?: number; column?: number } {
  // Match 1-2 trailing `:number` segments. We reject cases where there are more
  // than 2 consecutive colon-digit groups to avoid ambiguity.
  const match = raw.match(/:(\d+)(?::(\d+))?$/);
  if (!match) return { filePath: raw };

  // Reject if there's a third colon-digit group before the match — ambiguous.
  const prefixEnd = match.index!;
  const filePath = raw.slice(0, prefixEnd);
  if (!filePath || /:\d+$/.test(filePath)) return { filePath: raw };

  const lineStr = match[1];
  const colStr = match[2];

  const line = Number(lineStr);
  if (!Number.isSafeInteger(line) || line < 1) return { filePath: raw };

  // Guard against stripping a Windows drive letter: if the file path before the
  // match is a single letter, this is `X:123` not `file:123`.
  if (filePath.length === 1 && /^[a-zA-Z]$/.test(filePath)) return { filePath: raw };

  if (colStr !== undefined) {
    const column = Number(colStr);
    if (!Number.isSafeInteger(column) || column < 1) return { filePath: raw };
    return { filePath, line, column };
  }

  return { filePath, line };
}
