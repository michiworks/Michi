import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { SAVED_COLLECTION, type BlockSource, type PageBlock, type PageChangeDto, type PageEditOp, type PageSummaryDto } from 'michi-shared';
import type { PagePaneItem } from '../../../state/paneItems';
import type { Project } from '../../../state/chatTypes';
import { useChatActions, useChatProjects, useChatNodesSnapshot } from '../../../state/chatStore';
import { usePage, type PageApplyResult, type UsePageResult } from '../../../state/pages/usePage';
import { revealPageSource } from '../../../state/pages/revealSource';
import { backendEntityId } from '../../../config/backendIdentity';
import { usePageBeside } from '../../../state/pages/pageBeside';
import { useSpaceTree } from '../../../state/pages/useSpaceTree';
import { backendConnectionIdForWorkspace } from '../../../config/backendConnections';
import NativePageDocument, { spaceBlockTitle, useCompanionTargeting } from './NativePageDocument';
import { dispatchPageHelperDraft } from '../../../state/pages/pageHelperDraft';
import NativeDatabase from './NativeDatabase';
import { NativeTaskView } from './NativeTaskView';
import { PageChangeTargets } from './PageChangeTargets';
import { pageChangeHandlers } from './nativePageHost';
import { pageBlockTarget } from './metaChat/blockTarget';
import { DocumentHeader, DocumentShell } from '../content/page/DocumentShell';
import { MaximizeIcon } from '../icons';
import { toast } from 'sonner';
import { CustomBlock } from './components/CustomBlock';
import { openNativePageRoute } from './SpacesPage';
import { LiveThreadCards } from './NativeThreadCards';
import PageView from '../pageview/PageView';
import './spaces.css';
import { DocumentSkeleton } from '../../ui/Loading';

/** Why a page cannot be written in this pane, or null when it can. */
function pageReadOnlyReason(owner: Project | undefined, pageState: Pick<UsePageResult, 'status' | 'stale'>): string | null {
  if (owner?.archivedAt != null || owner?.deletedAt != null) return 'This workspace is archived or deleted. The page is read-only.';
  if (!owner) return 'This page’s workspace is unavailable here. The page is read-only.';
  if (pageState.stale || pageState.status !== 'ready') return 'This page is out of date. Reconnect before editing.';
  return null;
}

/** What a host that draws the page's one row itself (Bot mode, beside its Bot) puts in it. */
export interface PageHead {
  title: string;
  /** What the page is filed under, while its own title is in view: the row need not say the title again. */
  under: string | null;
  /** Leaves for the page in Pages; none for a saved page. */
  openInPages?: () => void;
}
type RenderHead = (head: PageHead) => ReactNode;

/** Whether an element is in view in what scrolls it; true until that is known. */
function useInView(element: HTMLElement | null): boolean {
  const [inView, setInView] = useState(true);
  useEffect(() => {
    if (!element || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver((entries) => setInView(entries[entries.length - 1].isIntersecting));
    observer.observe(element);
    return () => { observer.disconnect(); setInView(true); };
  }, [element]);
  return inView;
}

/**
 * A page in a pane. A saved page (an Artifact's, docs/features/unified-pages.md)
 * opens as its file in PageView; every other page keeps the document below (plan D8).
 * With `head` the host draws the row over it, in place of the pane's own.
 */
function PagePane({ item, head }: { item: PagePaneItem; head?: RenderHead }) {
  const { projects } = useChatProjects();
  const owner = projects.find((project) => project.id === item.workspaceId);
  const pageState = usePage({
    backendConnectionId: item.backendConnectionId,
    workspaceId: item.workspaceId,
    pageId: item.pageId,
  });
  const readOnlyReason = pageReadOnlyReason(owner, pageState);
  if (pageState.page?.collection === SAVED_COLLECTION) {
    return (
      <>
        {head?.({ title: pageState.page.title || 'Untitled page', under: null })}
        <PageView item={item} page={pageState.page} state={pageState} readOnlyReason={readOnlyReason} hosted={!!head} />
      </>
    );
  }
  return <NativePagePane item={item} head={head} pageState={pageState} readOnlyReason={readOnlyReason} />;
}

function NativePagePane({ item, head, pageState, readOnlyReason }: { item: PagePaneItem; head?: RenderHead; pageState: UsePageResult; readOnlyReason: string | null }) {
  const { projects } = useChatProjects();
  const { revealBackendNode } = useChatActions();
  const nodes = useChatNodesSnapshot();
  const host = projects.find((project) => project.id === item.projectId);
  const owner = projects.find((project) => project.id === item.workspaceId);
  const { pages } = useSpaceTree({ backendConnectionId: item.backendConnectionId, workspaceId: item.workspaceId });
  const page = pageState.page;
  const changes = pageState.changes ?? [];
  const readOnly = readOnlyReason !== null;
  const [titleRow, setTitleRow] = useState<HTMLElement | null>(null);
  const titleInView = useInView(titleRow);
  const openStandalone = useCallback(() => openNativePageRoute({
    pageId: item.pageId,
    workspaceId: item.workspaceId,
    backendConnectionId: item.backendConnectionId,
  }), [item.backendConnectionId, item.pageId, item.workspaceId]);
  const onOpenSource = useCallback((source: BlockSource) => {
    if (!page) return false;
    return revealPageSource({ backendConnectionId: item.backendConnectionId, workspaceId: item.workspaceId }, source, revealBackendNode);
  }, [item.backendConnectionId, item.workspaceId, page, revealBackendNode]);
  const { apply, accept, dismiss, reopen, revert, redo } = pageState;
  const onEdit = useCallback(async (ops: PageEditOp[], revision: number): Promise<PageApplyResult> => (
    readOnly ? 'failed' : apply(ops, revision)
  ), [apply, readOnly]);
  const changeHandlers = useMemo(() => pageChangeHandlers({ accept, dismiss, reopen, revert, redo }), [accept, dismiss, redo, reopen, revert]);
  const beside = usePageBeside();
  const onOpenPage = useCallback((pageId: string) => {
    const route = { pageId, workspaceId: item.workspaceId, backendConnectionId: item.backendConnectionId };
    if (beside) beside({ ...route, title: pages?.find((page) => page.id === pageId)?.title });
    else openNativePageRoute(route);
  }, [beside, item.backendConnectionId, item.workspaceId, pages]);
  // A database's or component's Ask is a page helper's draft: the panel opens
  // with it right here, the block as its target, with no detour to the page
  // in Pages first (DESIGN-v2 §1.2, §1.3).
  const handoffDraft = useCallback((text: string, blockContext: { blockId: string; title: string; content: string }) => {
    dispatchPageHelperDraft({
      backendConnectionId: item.backendConnectionId,
      workspaceId: item.workspaceId,
      pageId: item.pageId,
      text,
      blockContext,
    });
  }, [item.backendConnectionId, item.pageId, item.workspaceId]);
  const renderDatabaseRef = useCallback((block: Extract<PageBlock, { type: 'database-ref' }>) => (
    <>
      <NativeDatabase
        databaseId={block.databaseId}
        workspaceId={item.workspaceId}
        connectionId={item.backendConnectionId}
        viewId={block.viewId}
        compact
        readOnly={readOnly}
        onNavigatePage={onOpenPage}
        onOpenSource={onOpenSource}
        onAskDraft={(text) => handoffDraft(text, { blockId: block.id, title: pageBlockTarget(block).title, content: 'Native database view' })}
      />
      <PageChangeTargets changes={changes} target={{ kind: 'database', databaseId: block.databaseId }} {...changeHandlers}
        onOpenSource={onOpenSource} loading={readOnly} error={pageState.error} />
    </>
  ), [changeHandlers, changes, handoffDraft, item.backendConnectionId, item.workspaceId, onOpenPage, onOpenSource, pageState.error, readOnly]);
  const renderComponent = useCallback((block: PageBlock) => block.type === 'component' ? (
    <CustomBlock
      block={block}
      pageId={item.pageId}
      workspaceId={item.workspaceId}
      connectionId={item.backendConnectionId}
      readOnly={readOnly}
      onNavigatePage={onOpenPage}
      onOpenSource={onOpenSource}
      onAskDraft={(text) => handoffDraft(text, { blockId: block.id, title: pageBlockTarget(block).title, content: 'Custom page component' })}
    />
  ) : null, [handoffDraft, item.backendConnectionId, item.pageId, item.workspaceId, onOpenPage, onOpenSource, readOnly]);
  // Blocks and checklist items are the panel's targets here too: Ask <name>, and a click while the panel is open (DESIGN-v2 §1.3).
  const targeting = useCompanionTargeting(page, spaceBlockTitle, readOnly, item.backendConnectionId);

  const paneIdentity = {
    'data-native-page-pane': '',
    'data-page-id': item.pageId,
    'data-workspace-id': item.workspaceId,
    'data-backend-connection-id': item.backendConnectionId,
  } as const;
  // Before the page answers, the pane already has its frame: the header with the title the pane was opened
  // with, and bars where the page will be (ST-14), so the read lands in place.
  if (!page) {
    const title = item.title || 'Page';
    const body = pageState.status === 'loading'
      ? <DocumentSkeleton onRetry={pageState.refresh} resetKey={item.pageId} />
      : pageState.status === 'error'
        ? <p className="michi-doc-unknown michi-doc-retry" role="alert">{pageState.error || 'This page could not be loaded.'} <button type="button" className="michi-doc-link-btn" onClick={pageState.refresh}>Retry</button></p>
        : <p className="michi-doc-unknown" role="alert">This page is unavailable. It may have been deleted or disconnected from its backend.</p>;
    return (
      <section className="page-pane" aria-label={title} aria-busy={pageState.status === 'loading' || undefined} {...paneIdentity}>
        {head ? head({ title, under: null, openInPages: openStandalone }) : (
          <header className="page-pane-header">
            <div className="page-pane-heading">
              <span className="page-pane-tag">Page</span>
              <strong title={title}>{title}</strong>
            </div>
            <div className="page-pane-actions">
              <button type="button" className="space-helper-icon" onClick={openStandalone} aria-label="Open standalone" title="Open standalone"><MaximizeIcon /></button>
            </div>
          </header>
        )}
        {/* Unsheeted: a page that loads in a pane is most often a saved one, which fills the pane under its header. */}
        <div className="page-pane-pending">{body}</div>
      </section>
    );
  }

  const ownerName = owner?.name || item.workspaceId;
  const isCrossWorkspace = item.projectId !== item.workspaceId
    || backendConnectionIdForWorkspace(item.projectId) !== item.backendConnectionId;
  const pagePath: string[] = [];
  let pathPage: PageSummaryDto | null = page;
  const byId = new Map((pages ?? []).map((entry) => [entry.id, entry]));
  const visited = new Set<string>();
  while (pathPage && !visited.has(pathPage.id)) {
    visited.add(pathPage.id);
    pagePath.unshift(pathPage.title || 'Untitled page');
    pathPage = pathPage.parentId ? byId.get(pathPage.parentId) ?? null : null;
  }
  const rootTitle = pagePath.length > 1 ? pagePath[0] : null;
  const sourceLabel = (source: PageChangeDto['source']) => ('nodeId' in source ? nodes[source.nodeId]?.title?.trim() : undefined) || undefined;
  return (
    <section
      className="page-pane"
      aria-label={page.title || 'Untitled page'}
      {...paneIdentity}
    >
      {head ? head({ title: page.title || 'Untitled page', under: titleInView ? rootTitle ?? ownerName : null, openInPages: openStandalone }) : (
        <header className="page-pane-header">
          <div className="page-pane-heading">
            <span className="page-pane-tag">Page</span>
            <strong title={pagePath.join(' / ')}>{page.title || 'Untitled page'}</strong>
            <span className="page-pane-visibility">· {isCrossWorkspace ? `Belongs to ${ownerName}` : `${host?.name || ownerName} chats can read and write this`}</span>
          </div>
          <div className="page-pane-actions">
            <button type="button" className="space-helper-icon" onClick={openStandalone} aria-label="Open standalone" title="Open standalone"><MaximizeIcon /></button>
          </div>
        </header>
      )}
      {readOnlyReason && <p className="page-pane-notice" role="status">{readOnlyReason}</p>}
      {pageState.error && <p className="page-pane-notice" role="alert">{pageState.error}</p>}
      <DocumentShell label={`${page.title || 'Untitled page'} document`} compact>
        <DocumentHeader titleRef={setTitleRow} caption={head ? null : rootTitle ? `Page · ${rootTitle}` : `Page · ${ownerName}`} title={page.title || 'Untitled page'} />
        <NativePageDocument
          page={page}
          onEdit={onEdit}
          onOpenPage={onOpenPage}
          onOpenSource={onOpenSource}
          renderDatabaseRef={renderDatabaseRef}
          renderDecorations={(block) => <PageChangeTargets changes={changes} target={{ kind: 'block', pageId: page.id, blockId: block.id }} sourceLabel={sourceLabel}
            {...changeHandlers} onOpenSource={onOpenSource} loading={readOnly} error={pageState.error} />}
          renderComponent={renderComponent}
          renderThreads={(block) => <LiveThreadCards block={block} connectionId={item.backendConnectionId} workspaceId={item.workspaceId}
            onOpen={(card) => { void revealBackendNode(card.workspaceId, card.nodeId); }} />}
          renderTaskView={(block, _compact, blockReadOnly) => <NativeTaskView workspaceId={item.workspaceId} connectionId={item.backendConnectionId}
            viewId={block.viewId} title={block.title} compact readOnly={blockReadOnly || readOnly}
            onOpenThread={(card) => { void revealBackendNode(card.workspaceId, card.nodeId); }} onNavigatePage={onOpenPage} onOpenSource={onOpenSource} />}
          onOpenConversation={(nodeId) => { void revealBackendNode(backendEntityId(item.backendConnectionId, item.workspaceId), backendEntityId(item.backendConnectionId, nodeId)).then((opened) => { if (!opened) toast.error('This conversation is no longer in this workspace.'); }); }}
          onAskAssistant={targeting.onAskAssistant}
          onSelectionChange={targeting.onSelectionChange}
          selectedBlockIds={targeting.selectedBlockIds}
          selectOnClick={targeting.selectOnClick}
          compact
          readOnly={readOnly}
        />
      </DocumentShell>
    </section>
  );
}

export default PagePane;
