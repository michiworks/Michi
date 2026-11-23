/**
 * Under a reply, a page it saved or added notes to (docs/features/unified-pages.md):
 * a card of the page itself, in place of the plain receipt row, on a backend
 * with unified pages. Its title, kind and note count come from the
 * workspace's page directory, and until that answers from the Artifact or
 * the receipt. The thumbnail draws once the card is on screen; only the
 * reply's first card may run an HTML page (`liveHtml`), the rest show its kind.
 */
import { useRef } from 'react';
import { fileKindForPath, type PageKind } from 'michi-shared';
import { useOptionalChatActions } from '../../../state/chatStore';
import { directoryEntrySource, PAGE_KIND_LABEL, pageWhere, usePageDirectory } from '../../../state/pages/pageDirectory';
import { useSeenOnScreen } from '../../../hooks/useSeenOnScreen';
import { ResourceBody, type ResourceSource } from './ResourceBody';
import { PageKindGlyph } from './PageKindGlyph';
import './pageEntries.css';

/** What a reply did to one saved page. */
export interface SavedPageResult {
  pageId: string;
  workspaceId: string;
  /** What to call it before the directory answers: the Artifact's @name or the receipt's title. */
  title: string;
  /** Its file or link as this window knows it (the ArtifactEntry), before the directory answers. */
  source: ResourceSource | null;
  /** save_artifact saved or registered it. */
  saved: boolean;
  /** Notes the reply's page writes added, and suggested. */
  notesAdded: number;
  notesSuggested: number;
  /** What the first added note says, as its change names it. */
  quote: string | null;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

function verbOf(result: SavedPageResult): string {
  if (result.saved) return result.notesAdded ? `Saved as a page, ${plural(result.notesAdded, 'note')} added` : 'Saved as a page';
  if (result.notesAdded) return `Added ${plural(result.notesAdded, 'note')}`;
  if (result.notesSuggested) return `Suggested ${plural(result.notesSuggested, 'note')}`;
  return 'Updated';
}

const kindOfSource = (source: ResourceSource | null): PageKind =>
  !source ? 'page' : source.kind === 'link' ? 'link' : fileKindForPath(source.path);

export function PageResultCard({ result, backendConnectionId, liveHtml }: {
  result: SavedPageResult;
  backendConnectionId: string;
  /** This card may run its HTML page as a thumbnail (the reply's first card). */
  liveHtml: boolean;
}) {
  const openPagePane = useOptionalChatActions()?.openPagePane;
  const cardRef = useRef<HTMLDivElement>(null);
  const seen = useSeenOnScreen(cardRef, true);
  const directory = usePageDirectory({ backendConnectionId, workspaceId: result.workspaceId, enabled: seen });
  const entry = directory.entries?.find((candidate) => candidate.id === result.pageId) ?? null;
  const source = entry ? directoryEntrySource(entry) : result.source;
  const kind: PageKind = entry?.kind ?? kindOfSource(source);
  const title = entry?.title || result.title;
  const where = entry ? pageWhere(entry) : source ? pageWhere(source.kind === 'file' ? { path: source.path } : { url: source.url }) : '';
  const notes = entry?.notesCount ?? 0;
  const thumb = seen && source && (kind !== 'html' || liveHtml);
  const open = () => {
    try {
      openPagePane?.({ pageId: result.pageId, workspaceId: result.workspaceId, backendConnectionId, title });
    } catch (error) {
      console.warn('[pages] could not open the page', error);
    }
  };
  return (
    <div ref={cardRef} className="pg-card" data-kind={kind} data-receipt="page-card">
      <span className="pg-card__thumb" aria-hidden="true">
        {thumb
          ? <ResourceBody workspaceId={result.workspaceId} source={source} mode="thumb" />
          : <span className="pg-card__glyph"><PageKindGlyph kind={kind} size="lg" /></span>}
      </span>
      <span className="pg-card__text">
        <button type="button" className="pg-card__open" onClick={open} disabled={!openPagePane}>
          <span className="pg-card__verb">{verbOf(result)}</span>
          <span className="pg-card__title">{title}</span>
        </button>
        <span className="pg-card__meta">
          <span className="pg-kind" data-kind={kind}>{PAGE_KIND_LABEL[kind]}</span>
          <span>{[where, notes ? plural(notes, 'note') : null].filter(Boolean).join(' · ')}</span>
        </span>
        {result.quote && (result.notesAdded > 0 || result.notesSuggested > 0) && <span className="pg-card__quote">{result.quote}</span>}
      </span>
      <span className="pg-card__go" aria-hidden="true">Open</span>
    </div>
  );
}
