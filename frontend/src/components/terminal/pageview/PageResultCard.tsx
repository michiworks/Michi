/**
 * Under a reply, a page it saved or added notes to (docs/features/unified-pages.md):
 * one row for the page, as wide as the reply, in place of the plain receipt
 * row, on a backend with unified pages. Its title is what the document calls
 * itself: a title the page was given, else its file's heading (usePageHeading),
 * else its @name. The second line carries the @name when the title is not it
 * and what the reply did. Nothing is read until the card is on screen. An HTML
 * page or an image shows small; one card per reply may run an HTML page
 * (`liveHtml`), the rest show its kind.
 */
import { useId, useRef, useState } from 'react';
import { fileKindForPath, type PageKind } from 'michi-shared';
import { useOptionalChatActions } from '../../../state/chatStore';
import { directoryEntrySource, pageWhere, usePageDirectory } from '../../../state/pages/pageDirectory';
import { useSeenOnScreen } from '../../../hooks/useSeenOnScreen';
import { CjkWrap } from '../../ui/CjkWrap';
import { ArrowRightIcon } from '../icons';
import { ResourceBody, type ResourceSource } from './ResourceBody';
import { PageKindGlyph } from './PageKindGlyph';
import { usePageHeading } from './usePageHeading';
import './pageEntries.css';

/** What a reply did to one saved page. */
export interface SavedPageResult {
  pageId: string;
  workspaceId: string;
  /** What to call it before the directory answers: the Artifact's @name or the receipt's title. */
  title: string;
  /** Its @name, when this window holds the Artifact or the tool call named it. */
  name: string | null;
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

/** What the reply did to the page: a word, or a count of its notes. */
function stateOf(result: SavedPageResult): string {
  const added = result.notesAdded ? `+${plural(result.notesAdded, 'note')}` : null;
  if (result.saved) return added ? `Saved · ${added}` : 'Saved';
  if (added) return added;
  if (result.notesSuggested) return `${plural(result.notesSuggested, 'note')} suggested`;
  return 'Updated';
}

const kindOfSource = (source: ResourceSource | null): PageKind =>
  !source ? 'page' : source.kind === 'link' ? 'link' : fileKindForPath(source.path);

export function PageResultCard({ result, backendConnectionId, liveHtml }: {
  result: SavedPageResult;
  backendConnectionId: string;
  /** This card may run its HTML page as a thumbnail (one card per reply: TurnReceipts picks it). */
  liveHtml: boolean;
}) {
  const openPagePane = useOptionalChatActions()?.openPagePane;
  const cardRef = useRef<HTMLDivElement>(null);
  const metaId = useId();
  const seen = useSeenOnScreen(cardRef, true);
  const directory = usePageDirectory({ backendConnectionId, workspaceId: result.workspaceId, enabled: seen });
  const entry = directory.entries?.find((candidate) => candidate.id === result.pageId) ?? null;
  const source = entry ? directoryEntrySource(entry) : result.source;
  const kind: PageKind = entry?.kind ?? kindOfSource(source);
  const name = entry?.aliases[0] ?? result.name;
  const pageTitle = entry?.title || result.title;
  // The heading is read at the page's last change, so it waits for the directory.
  const heading = usePageHeading(result.workspaceId, entry && source?.kind === 'file' ? source.path : null, entry?.updatedAt ?? 0, seen);
  const [shotGone, setShotGone] = useState(false);
  // A saved page is titled by its @name until someone titles it; its file says it better.
  const title = (pageTitle === name && heading.title) || pageTitle;
  const where = source ? pageWhere(source.kind === 'file' ? { path: source.path } : { url: source.url }) : '';
  // A link is known by its address and a plain file by its name, the rest by their @name; none is said twice.
  const known = kind === 'link' || kind === 'file' ? where : name ? `@${name}` : '';
  const ref = known !== title && known !== `@${title}` ? known : '';
  const shot = seen && source?.kind === 'file' && (kind === 'image' || (kind === 'html' && liveHtml)) ? source : null;
  const open = () => {
    try {
      openPagePane?.({ pageId: result.pageId, workspaceId: result.workspaceId, backendConnectionId, title: pageTitle });
    } catch (error) {
      console.warn('[pages] could not open the page', error);
    }
  };
  return (
    <div ref={cardRef} className="pg-card" data-kind={kind} data-receipt="page-card">
      <span className="pg-card__thumb" data-shot={shot ? true : undefined} aria-hidden="true">
        <span className="pg-card__glyph"><PageKindGlyph kind={kind} size="lg" /></span>
        {shot && <span className="pg-card__shot"><ResourceBody key={shot.path} workspaceId={result.workspaceId} source={shot} mode="thumb" onMissing={setShotGone} /></span>}
      </span>
      <span className="pg-card__text">
        <button type="button" className="pg-card__open" onClick={open} disabled={!openPagePane} aria-describedby={metaId}>
          <span className="pg-card__title"><CjkWrap text={title} /></span>
        </button>
        <span className="pg-card__meta" id={metaId}>
          {ref && <><span className="pg-card__ref">{ref}</span>{' '}</>}
          <span className="pg-card__state">{heading.missing || (shot && shotGone) ? 'File missing' : stateOf(result)}</span>
        </span>
        {result.quote && (result.notesAdded > 0 || result.notesSuggested > 0) && <span className="pg-card__quote">{result.quote}</span>}
      </span>
      <span className="pg-card__go" aria-hidden="true"><ArrowRightIcon size="md" /></span>
    </div>
  );
}
