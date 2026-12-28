import type { BotProfile, BotScope } from 'michi-shared';

/** A workspace a Bot can be put in, with the folders on offer in it. */
export interface BotPlace {
  id: string;
  name: string;
  /** Top folders, as paths inside the workspace. */
  folders: readonly string[];
}

export const EVERY_PROJECT: BotScope = { workspaceId: null };

export const samePlace = (a: BotScope, b: BotScope) => a.workspaceId === b.workspaceId && (a.path ?? '') === (b.path ?? '');
const everywhere = (scope: BotScope) => scope.workspaceId === null;

/** Whether a place itself is picked, not only reached through a wider one. A Bot put nowhere works in every project. */
export function isPicked(scope: readonly BotScope[], place: BotScope): boolean {
  return scope.some((item) => samePlace(item, place)) || (everywhere(place) && scope.length === 0);
}

/**
 * A place pressed. No two places in a scope overlap: "Every project" stands
 * alone, a workspace replaces its folders, and a folder pressed inside a
 * whole workspace narrows it to that folder.
 */
export function togglePlace(scope: readonly BotScope[], place: BotScope): BotScope[] {
  if (scope.some((item) => samePlace(item, place))) return scope.filter((item) => !samePlace(item, place));
  if (everywhere(place)) return [place];
  const apart = scope.filter((item) => !everywhere(item) && (item.workspaceId !== place.workspaceId || (!!place.path && !!item.path)));
  return [...apart, place];
}

/** "Every project", "michi", "michi/frontend". */
export function placeName(scope: BotScope, places: readonly BotPlace[]): string {
  if (scope.workspaceId === null) return 'Every project';
  const name = places.find((place) => place.id === scope.workspaceId)?.name ?? 'Unavailable workspace';
  return scope.path ? `${name}/${scope.path}` : name;
}

/** Folders to list for a workspace: those on offer, then any the scope names deeper down. */
export function foldersOf(place: BotPlace, scope: readonly BotScope[]): string[] {
  const own = scope.flatMap((item) => (item.workspaceId === place.id && item.path ? [item.path] : []));
  return [...new Set([...place.folders, ...own])];
}

type Neighbour = Pick<BotProfile, 'id' | 'name' | 'seed' | 'hue' | 'builtin' | 'scope'>;

/** The Bots at "Every project"; at a folder, those in it or in its whole workspace. */
export function botsAt<T extends Neighbour>(bots: readonly T[], place: BotScope): T[] {
  return bots.filter((bot) => bot.scope.some((item) => (everywhere(place) ? everywhere(item)
    : item.workspaceId === place.workspaceId && (!item.path || item.path === place.path))));
}

/** The Bots in a workspace that none of its listed folders shows. */
export function botsOnlyAt<T extends Neighbour>(bots: readonly T[], workspaceId: string, folders: readonly string[]): T[] {
  const shown = new Set(folders.flatMap((path) => botsAt(bots, { workspaceId, path }).map((bot) => bot.id)));
  return bots.filter((bot) => !shown.has(bot.id) && bot.scope.some((item) => item.workspaceId === workspaceId));
}
