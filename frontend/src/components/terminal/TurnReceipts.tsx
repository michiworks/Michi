import { useContext, useEffect, useMemo } from 'react';
import { artifactNameKey, fileKindForPath } from 'michi-shared';
import type { ArtifactEntry, ToolCallState } from '../../state/chatTypes';
import { useOptionalChatProjects } from '../../state/chatStore';
import { useUnifiedPages } from '../../state/unifiedPages';
import {
  invalidateTurnPageReceipt, isSavedPageId, parseTurnArtifactWrite, parseTurnPageReceipt, receiptShows, taskBoardPageId, type TurnPageReceipt,
} from '../../lib/turnPageReceipt';
import { useMetaChatDecorations } from '../../state/metaChat/metaChatDecorations';
import { RevealList, RevealOnShow, type RevealRow } from './agentBlockMotion';
import { PageReceiptRow } from './PageReceipt';
import { ReceiptLedger } from './ReceiptLedger';
import { ScheduledJobRow, parseCreatedScheduledJob, type CreatedScheduledJob } from './ScheduledJobReceipt';
import { PageResultCard, type SavedPageResult } from './pageview/PageResultCard';
import { BotCardsContext } from './bots/work/botCardsContext';

type Item =
  | { kind: 'page'; id: string; writes: TurnPageReceipt[] }
  | { kind: 'job'; id: string; job: CreatedScheduledJob };

const NO_WRITES: readonly { id: string; receipt: TurnPageReceipt }[] = [];
const NO_ARTIFACTS: readonly ArtifactEntry[] = [];
const NO_ROWS: RevealRow[] = [];

interface TurnReceiptsProps {
  tools: readonly ToolCallState[];
  workspaceId?: string;
  backendConnectionId?: string;
  enter?: boolean;
}

/**
 * Under a reply: what its tool calls changed, as one list in the order they
 * ran. Writes to the same page or database share a row at its first write.
 * Page rows need the conversation's workspace; without one only jobs show.
 * With `enter` (the reply was made on screen) the list and its later rows
 * grow in as they arrive; otherwise they come settled (TR-36).
 *
 * On a backend with unified pages (docs/features/unified-pages.md), a page
 * the reply saved (save_artifact, update_artifact) or added notes to shows
 * as a card of that page above the list instead of a row.
 */
export function TurnReceipts(props: TurnReceiptsProps) {
  const unified = useUnifiedPages(props.workspaceId ? props.backendConnectionId : null);
  // Only there does a reply's receipt read the workspace's Artifacts, which re-render it when they change.
  return unified ? <WithArtifacts {...props} /> : <Receipts {...props} artifacts={null} />;
}

function WithArtifacts(props: TurnReceiptsProps) {
  const artifacts = useOptionalChatProjects()?.projects.find((project) => project.id === props.workspaceId)?.artifacts ?? NO_ARTIFACTS;
  return <Receipts {...props} artifacts={artifacts} />;
}

/** A saved page's card: the Artifact it is, when this window holds it, says what it is called and where its file is. */
function savedResult(pageId: string, workspaceId: string, artifact: ArtifactEntry | undefined, title: string, name: string | null): SavedPageResult {
  return {
    pageId, workspaceId, title: artifact?.name ?? title, name: artifact?.name ?? name,
    source: artifact ? (artifact.url ? { kind: 'link', url: artifact.url } : artifact.filePath ? { kind: 'file', path: artifact.filePath } : null) : null,
    saved: false, notesAdded: 0, notesSuggested: 0, quote: null,
  };
}

function Receipts({ tools, workspaceId, backendConnectionId, enter = false, artifacts }: TurnReceiptsProps & { artifacts: readonly ArtifactEntry[] | null }) {
  const scope = useMemo(() => (workspaceId && backendConnectionId ? { workspaceId, backendConnectionId } : null), [backendConnectionId, workspaceId]);
  const writes = useMemo(() => (scope ? tools.flatMap((tool) => {
    const receipt = parseTurnPageReceipt(tool, scope.backendConnectionId);
    return receipt && receiptShows(receipt) ? [{ id: tool.id, receipt }] : [];
  }) : NO_WRITES), [scope, tools]);

  useEffect(() => {
    if (!scope) return;
    for (const { id, receipt } of writes) invalidateTurnPageReceipt(receipt, scope, id);
  }, [scope, writes]);

  // The Meta agent window shows its own cards (with Undo) for the page writes.
  const cards = useMetaChatDecorations()?.toolCards;
  const { items, saved } = useMemo(() => {
    const out: Item[] = [];
    const savedPages: Array<{ id: string; result: SavedPageResult }> = [];
    const savedById = new Map<string, SavedPageResult>();
    const pageWrites = new Map(cards ? [] : writes.map(({ id, receipt }) => [id, receipt]));
    const byResource = new Map<string, TurnPageReceipt[]>();
    const byPage = artifacts ? new Map(artifacts.flatMap((artifact) => (artifact.pageId ? [[artifact.pageId, artifact] as const] : []))) : null;
    const savedResultFor = (toolId: string, pageId: string, pageWorkspaceId: string, artifact: ArtifactEntry | undefined, title: string, name: string | null) => {
      let result = savedById.get(pageId);
      if (!result) {
        result = savedResult(pageId, pageWorkspaceId, artifact, title, name);
        savedById.set(pageId, result);
        savedPages.push({ id: toolId, result });
      }
      // A note on the page can come before the save that names it.
      result.name ??= name;
      return result;
    };
    for (const tool of tools) {
      const receipt = pageWrites.get(tool.id);
      if (receipt && byPage && scope && receipt.resourceKind === 'page' && (byPage.has(receipt.resourceId) || isSavedPageId(receipt.resourceId))) {
        const result = savedResultFor(tool.id, receipt.resourceId, receipt.workspaceId ?? scope.workspaceId, byPage.get(receipt.resourceId), receipt.title, null);
        result.notesAdded += receipt.appliedCount;
        result.notesSuggested += receipt.proposedCount;
        result.quote ??= receipt.changes.find((change) => change.label)?.label ?? null;
        continue;
      }
      if (receipt) {
        const key = `${receipt.resourceKind}:${receipt.resourceId}`;
        const group = byResource.get(key);
        if (group) group.push(receipt);
        else {
          byResource.set(key, [receipt]);
          out.push({ kind: 'page', id: tool.id, writes: byResource.get(key)! });
        }
        continue;
      }
      const artifactWrite = byPage && scope ? parseTurnArtifactWrite(tool, scope.backendConnectionId) : null;
      if (artifactWrite && artifacts && scope) {
        const key = artifactNameKey(artifactWrite.name);
        const artifact = artifacts.find((candidate) => candidate.name === artifactWrite.name)
          ?? artifacts.find((candidate) => artifactNameKey(candidate.name) === key);
        // The Artifact says which page it is; the tool's own pageId line covers one this window does not hold yet.
        const pageId = artifact?.pageId ?? artifactWrite.pageId;
        if (pageId) {
          const name = artifact?.name ?? artifactWrite.name;
          const result = savedResultFor(tool.id, pageId, scope.workspaceId, artifact?.pageId ? artifact : byPage?.get(pageId), name, name);
          if (artifactWrite.tool === 'save_artifact') result.saved = true;
        }
        continue;
      }
      const job = parseCreatedScheduledJob(tool);
      if (job) out.push({ kind: 'job', id: tool.id, job });
    }
    return { items: out, saved: savedPages };
  }, [artifacts, cards, scope, tools, writes]);
  const boards = useMemo(() => writes.map(({ receipt }) => receipt), [writes]);
  const rows = useMemo(() => items.flatMap((item): RevealRow[] => {
    if (item.kind === 'job') return [{ key: item.id, node: <ScheduledJobRow job={item.job} backendConnectionId={backendConnectionId} /> }];
    if (!scope) return [];
    return [{ key: item.id, node: <PageReceiptRow writes={item.writes} {...scope} boardPageId={taskBoardPageId(boards, item.writes[0]!.workspaceId)} /> }];
  }), [backendConnectionId, boards, items, scope]);
  // One HTML page runs per reply: the first this window knows to be one, else the first card's (the
  // directory may say it is). The others show what kind of page they are.
  const cardRows = useMemo(() => {
    if (!scope) return [];
    const html = saved.findIndex(({ result }) => result.source?.kind === 'file' && fileKindForPath(result.source.path) === 'html');
    const live = html < 0 ? 0 : html;
    return saved.map(({ id, result }, index): RevealRow => ({
      key: id,
      node: <div role="listitem"><PageResultCard result={result} backendConnectionId={scope.backendConnectionId} liveHtml={index === live} /></div>,
    }));
  }, [saved, scope]);

  const drawBotCards = useContext(BotCardsContext);
  const botRows = useMemo(() => drawBotCards?.(tools) ?? NO_ROWS, [drawBotCards, tools]);

  const ledger = (
    <>
      <RevealOnShow show={botRows.length > 0} enter={enter}>
        <div role="list" className="bot-cards" aria-label="Tasks and routines">
          <RevealList rows={botRows} enter={enter} />
        </div>
      </RevealOnShow>
      <RevealOnShow show={cardRows.length > 0} enter={enter}>
        <div role="list" className="pg-results" aria-label="Pages this reply saved">
          <RevealList rows={cardRows} enter={enter} />
        </div>
      </RevealOnShow>
      <RevealOnShow show={rows.length > 0} enter={enter}>
        <ReceiptLedger rows={rows} enter={enter} />
      </RevealOnShow>
    </>
  );
  if (!cards || !scope) return ledger;
  return <>{cards(tools)}{ledger}</>;
}
