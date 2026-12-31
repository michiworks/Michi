import { artifactTypeForPath, fileKindForPath, type BotMadePage, type PageKind, type WorkTask } from 'michi-shared';
import { filePreviewKind } from '../../../../lib/filePreviewKind';
import { artifactTypeLabel } from '../../artifacts/artifactListModel';

/** What a page a Bot made is, in the word the Artifacts list has for it: "HTML", "Doc", "CSV". */
export const madeKind = (file: string | null): string => (file ? artifactTypeLabel({ filePath: file }, artifactTypeForPath(file)) : 'Page');

/** What it is by its content, for its icon. */
export const madePageKind = (file: string | null): PageKind => (file ? fileKindForPath(file) : 'page');

export const madeTitle = ({ title }: Pick<BotMadePage, 'title'>): string => title || 'Page';

/** Its content can be shown small. */
export const hasPreview = ({ file }: Pick<BotMadePage, 'file'>): boolean => {
  const kind = file ? filePreviewKind(file) : 'text';
  return kind !== null && kind !== 'pdf';
};

/** What was made in the conversations of these tasks, the newest first. */
export function madeIn(made: readonly BotMadePage[], tasks: ReadonlyArray<Pick<WorkTask, 'nodeId'>>): BotMadePage[] {
  const nodes = new Set(tasks.map((task) => task.nodeId));
  return made.filter((page) => nodes.has(page.nodeId));
}

/** The first `most` of them, or one fewer than that when the rest take a place: "2 more" never stands for one. */
export function firstOf<T>(all: readonly T[], most: number): { shown: readonly T[]; more: number } {
  const shown = all.length > most ? all.slice(0, most - 1) : all;
  return { shown, more: all.length - shown.length };
}
