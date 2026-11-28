import type { ReviewFile, ReviewThread } from 'michi-shared';
import type { ReviewFileOrder } from '../../../state/paneItems';

export interface OrderedReviewFile {
  file: ReviewFile;
  /** 1-based place in Michi's reading order; absent for files it did not order. */
  readingIndex?: number;
  /** Path order's group: the CR package, else the top directory ('' for the root). */
  group: string;
}

export function fileGroup(file: ReviewFile): string {
  if (file.package) return file.package;
  const slash = file.path.indexOf('/');
  return slash > 0 ? file.path.slice(0, slash) : '';
}

export function baseName(path: string): string {
  return path.split('/').filter(Boolean).pop() ?? path;
}

export function dirName(path: string): string {
  const at = path.lastIndexOf('/');
  return at > 0 ? path.slice(0, at) : '';
}

/**
 * Reading order: the files Michi ordered first, in its order, then the rest as
 * the source lists them. Path order: by path, grouped.
 */
export function orderReviewFiles(files: readonly ReviewFile[], order: ReviewFileOrder, readingOrder?: readonly string[]): OrderedReviewFile[] {
  if (order === 'path') {
    return [...files]
      .sort((a, b) => fileGroup(a).localeCompare(fileGroup(b)) || a.path.localeCompare(b.path))
      .map((file) => ({ file, group: fileGroup(file) }));
  }
  const rank = new Map((readingOrder ?? []).map((path, i) => [path, i] as const));
  const ranked = files.filter((file) => rank.has(file.path)).sort((a, b) => rank.get(a.path)! - rank.get(b.path)!);
  const rest = files.filter((file) => !rank.has(file.path));
  return [
    ...ranked.map((file, i) => ({ file, readingIndex: i + 1, group: fileGroup(file) })),
    ...rest.map((file) => ({ file, group: fileGroup(file) })),
  ];
}

/**
 * The source's file for a requested path: the same path, else the one the
 * request ends with (a turn's tool calls name files by absolute path).
 */
export function matchReviewFile(files: readonly ReviewFile[], wanted: string | undefined): ReviewFile | undefined {
  if (!wanted) return undefined;
  const exact = files.find((file) => file.path === wanted || file.oldPath === wanted);
  if (exact) return exact;
  const normalized = wanted.replace(/\\/g, '/');
  let best: ReviewFile | undefined;
  for (const file of files) {
    if (normalized.endsWith(`/${file.path}`) && (!best || file.path.length > best.path.length)) best = file;
  }
  return best;
}

/** A thread only bots wrote (coverage, merge notices): it reports, it never waits on anyone. */
export function isBotThread(thread: ReviewThread): boolean {
  return thread.comments.length > 0 && thread.comments.every((comment) => comment.isBot);
}

/** A thread waits on the person reading while it is open and a person wrote in it. */
export function isWaitingThread(thread: ReviewThread): boolean {
  return !thread.resolved && !isBotThread(thread);
}

export function threadsByPath(threads: readonly ReviewThread[]): Map<string, ReviewThread[]> {
  const byPath = new Map<string, ReviewThread[]>();
  for (const thread of threads) {
    if (!thread.anchor) continue;
    const list = byPath.get(thread.anchor.path);
    if (list) list.push(thread);
    else byPath.set(thread.anchor.path, [thread]);
  }
  return byPath;
}
