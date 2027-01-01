import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { AnimatePresence } from 'motion/react';
import { activeTreeRootNodeId, useChatNodeReader, shallowArrayEqual, useChatActions, useChatPanes, useChatProjects, useStructuralSelector } from '../../state/chatStore';
import { useLiveNodeIds, usePaneStatuses } from '../../state/nodeStatusHooks';
import type { ChatNodeState, Project } from '../../state/chatTypes';
import type { PaneLauncherChoice } from '../../state/paneItems';
import { terminalTargetForWorkspace } from '../../state/terminalTarget';
import { buildTree, type TreeNode } from '../../state/tree';
import { paneTitle } from '../../state/paneLabels';
import { isBlankBranch, isSidebarConversationNode } from '../../state/conversationVisibility';
import { useCloseOtherPanes } from '../../state/closeOtherPanes';
import { boundChatOfPane } from '../../state/boundReviewPanes';
import { toast } from 'sonner';
import type { PageId } from '../../state/commands';
import { getElectron } from '../../lib/electronBridge';
import { usePrefs } from '../../state/prefs';
import { useBackgroundWorkIndicator } from './backgroundWork/BackgroundWorkButton';
import { openBackgroundWork } from './backgroundWork/backgroundWorkEvents';
import { TRANSITION } from '../../motion/tokens';
import ContextMenu, { MenuPresence, menuOpenKey } from '../ContextMenu';
import { PopoverSurface } from '../ui/Popover';
import { InlineRenameInput } from '../ui/InlineRenameInput';
import { buildTreeContextMenu } from '../../lib/treeContextMenu';
import { exportPanelEvent } from '../../state/appEvents';
import { isImeComposing } from '../../lib/ime';
import { branchMotionAllowed, branchMotionReduced, isFreshBranch, playBranchFlight, type BranchFlightOrigin } from './branchMotion';
import { ArtifactsIcon, BranchIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, CloseIcon, DiffIcon, FolderOpenIcon, GlobeIcon, LockIcon, PagesIcon, PaneSwitchIcon, TerminalIcon } from './icons';
import { TemporaryChatGlyph } from './TemporaryChat';
import { AgentFace } from './backgroundWork/WorkFace';
import { TerminalOffNote, useTerminalChoices } from './terminalChoices';
import { isNodeUnread, nodeAttention, type RowAttention } from '../../state/sidebarSelectors';
import { useWaitingOnYouNodeIds } from '../../state/attention/waitingNodes';
import { RowAttentionChip, attentionLabel } from './RowAttentionChip';
import { UnreadDot, UNREAD_TITLE_WEIGHT } from './UnreadDot';
import { FileMenuFoot, FileNotice, FileSourceToggle } from './FileBarParts';
import { useFilePaneBar } from './filePaneBar';
import './mobile.css';

const UNREAD_TITLE_STYLE: React.CSSProperties = { color: 'var(--term-fg)', fontWeight: UNREAD_TITLE_WEIGHT };

/** A tap this recent is the gesture that started the branch. */
const FLIGHT_TAP_MS = 2000;
/** The list lifts back toward its trigger as it fades (PopoverSurface keeps the
 *  ghost inert and roleless while it leaves). */
const LIST_EXIT = { opacity: 0, y: -4, transition: TRANSITION.exit };

const openFailed = (error: unknown) => { toast.error(error instanceof Error ? error.message : 'Unable to open pane'); };

interface TitleMenuProps {
  title: string;
  titlePaneId?: string;
  temporary?: boolean;
  /** The Run this chat was opened from: its face stands before the title. */
  agentRun?: string;
  drawerOpen?: boolean;
  page: PageId;
  onNav: (page: PageId) => void;
  workspaceControls: boolean;
  artifactsAsPages: boolean;
  toggleArtifacts: () => void;
}

export function MobilePaneSwitcher({ title, titlePaneId, temporary, agentRun, drawerOpen, page, onNav, workspaceControls,
  artifactsAsPages, toggleArtifacts }: TitleMenuProps) {
  const { activeProject, focusedNodeId } = useChatProjects();
  const { openPanes, tabPanes, focusedPane, paneItems = {} } = useChatPanes();
  const actions = useChatActions();
  const { openPane, focusPane, closePane, openLauncherPane, activateLauncherPane, openReviewPane, openTerminalPane, createBlankChild } = actions;
  const readNode = useChatNodeReader();
  // What the File pane on screen says of itself: this bar is the only one it has.
  const file = useFilePaneBar(titlePaneId);
  const [open, setOpen] = useState(false);
  const [rowMenu, setRowMenu] = useState<{ id: string; x: number; y: number; inTree?: boolean } | null>(null);
  const [renamingNodeId, setRenamingNodeId] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const paneIcon = useRef<HTMLSpanElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const panes = tabPanes ?? openPanes;
  const count = panes.filter(paneId => !paneItems[paneId]).length;
  const indicator = useBackgroundWorkIndicator(panes, paneItems, focusedPane ?? titlePaneId, activeProject?.id ?? '');
  // The workspace's live nodes, from the node status index: one set until one is added, trashed or restored.
  const alive = useLiveNodeIds(activeProject?.id);
  // Blank branches remain reachable here after the phone evicts their UI. A Bot's conversation is listed only while it is open.
  const selectUnlisted = useCallback((nodes: Record<string, ChatNodeState>) => {
    const unlisted: string[] = [];
    for (const key of alive) if (!isSidebarConversationNode(nodes[key]) && !isBlankBranch(nodes[key])) unlisted.push(key);
    return unlisted.sort();
  }, [alive]);
  const unlisted = useStructuralSelector(selectUnlisted, shallowArrayEqual);
  const rows = useMemo(() => {
    const root = activeProject && activeTreeRootNodeId(activeProject);
    const result: { id: string; depth: number; inTree: boolean }[] = [];
    const add = (node: TreeNode) => { result.push({ id: node.nodeId, depth: node.depth, inTree: true }); node.children.forEach(add); };
    const shown = (key: string) => alive.has(key) && (!unlisted.includes(key) || panes.includes(key));
    if (root && alive.has(root)) add(buildTree(root, activeProject!.edges, shown));
    for (const paneId of panes) if (paneItems[paneId]?.kind !== 'browser' && !result.some(row => row.id === paneId)) result.push({ id: paneId, depth: 0, inTree: false });
    return result;
  }, [activeProject, alive, unlisted, panes, paneItems]);
  const treeIds = useMemo(() => new Set(rows.filter(row => row.inTree).map(row => row.id)), [rows]);
  const keepReviewChat = rowMenu ? boundChatOfPane(rowMenu.id) : null;
  const excludedFromCloseOthers = useMemo(() => {
    // A bound Review cannot survive closing its chat.
    return keepReviewChat ? new Set([...treeIds, keepReviewChat]) : treeIds;
  }, [treeIds, keepReviewChat]);
  const { closeOtherPanes, canCloseOtherPanes } = useCloseOtherPanes(excludedFromCloseOthers);
  const titleCanClose = !!titlePaneId && panes.includes(titlePaneId) && !treeIds.has(titlePaneId);
  const rowIds = useMemo(() => rows.map(row => row.id), [rows]);
  // Stable selectors, so the structure version's cache holds between renders.
  const titlesSelector = useCallback(
    (nodes: Record<string, ChatNodeState>) => rows.map(row => paneTitle(nodes[row.id], paneItems[row.id]) || 'Untitled'),
    [rows, paneItems],
  );
  const titles = useStructuralSelector(titlesSelector, shallowArrayEqual);
  const statuses = usePaneStatuses(rowIds);
  const temporariesSelector = useCallback(
    (nodes: Record<string, ChatNodeState>) => rows.map(row => !paneItems[row.id] && nodes[row.id]?.temporary === true),
    [rows, paneItems],
  );
  const temporaries = useStructuralSelector(temporariesSelector, shallowArrayEqual);
  // Every branch has its own row here, so state never rolls up from its children.
  const unreadSelector = useCallback(
    (nodes: Record<string, ChatNodeState>) => rows.map(row => {
      const node = nodes[row.id];
      return !paneItems[row.id] && !!node && isNodeUnread(node, focusedNodeId);
    }),
    [rows, paneItems, focusedNodeId],
  );
  const unreads = useStructuralSelector(unreadSelector, shallowArrayEqual);
  const questions = useWaitingOnYouNodeIds();
  const attentionSelector = useCallback((nodes: Record<string, ChatNodeState>): RowAttention[] => {
    const now = Date.now();
    return rows.map(row => paneItems[row.id] ? 'none' : nodeAttention(row.id, nodes[row.id], focusedNodeId, now, questions));
  }, [rows, paneItems, focusedNodeId, questions]);
  const attentions = useStructuralSelector(attentionSelector, shallowArrayEqual);
  const dismiss = (restore = true) => { setOpen(false); if (restore) trigger.current?.focus({ preventScroll: true }); };
  useEffect(() => { setOpen(false); }, [activeProject?.id, activeProject?.activeTreeId]);
  useEffect(() => { if (!open) { setRowMenu(null); setRenamingNodeId(null); } }, [open]);
  const renameReturnFocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    const nodeId = renameReturnFocus.current;
    if (nodeId && !renamingNodeId) {
      renameReturnFocus.current = null;
      Array.from(panel.current?.querySelectorAll<HTMLButtonElement>('button[data-pane-id]') ?? [])
        .find(row => row.dataset.paneId === nodeId)?.focus({ preventScroll: true });
    }
  }, [renamingNodeId]);

  // A branch started in the background changes nothing on screen, so show it
  // leaving the tap for the switcher. Foreground branches push in (Dashboard).
  const [flight, setFlight] = useState<{ id: string; from: BranchFlightOrigin } | null>(null);
  const chip = useRef<HTMLSpanElement>(null);
  const lastTap = useRef<BranchFlightOrigin & { at: number } | null>(null);
  useEffect(() => {
    const remember = (event: PointerEvent) => { lastTap.current = { x: event.clientX, y: event.clientY, at: performance.now() }; };
    document.addEventListener('pointerdown', remember, true);
    return () => document.removeEventListener('pointerdown', remember, true);
  }, []);
  const knownRows = useRef({ tree: activeProject?.activeTreeId, ids: new Set(rows.map(row => row.id)) });
  useLayoutEffect(() => {
    const previous = knownRows.current;
    knownRows.current = { tree: activeProject?.activeTreeId, ids: new Set(rows.map(row => row.id)) };
    if (previous.tree !== activeProject?.activeTreeId) return;
    const arrived = rows.find(row => !previous.ids.has(row.id) && row.id !== focusedPane && isFreshBranch(activeProject?.edges, row.id));
    if (!arrived || !branchMotionAllowed() || branchMotionReduced()) return;
    const tap = lastTap.current;
    const from = tap && performance.now() - tap.at < FLIGHT_TAP_MS ? tap : { x: window.innerWidth / 2, y: window.innerHeight - 72 };
    setFlight({ id: arrived.id, from: { x: from.x, y: from.y } });
  }, [rows, focusedPane, activeProject?.activeTreeId, activeProject?.edges]);
  useLayoutEffect(() => {
    if (!flight || !chip.current || !trigger.current) return;
    return playBranchFlight(chip.current, paneIcon.current ?? trigger.current, flight.from, () => setFlight(null));
  }, [flight]);

  useEffect(() => {
    if (!open) return;
    (panel.current?.querySelector<HTMLButtonElement>('.mobile-pane-row[aria-current="page"]') ?? panel.current?.querySelector<HTMLButtonElement>('button'))?.focus({ preventScroll: true });
    const pointer = (event: PointerEvent) => {
      // A row's own menu is part of the list.
      if ((event.target as Element | null)?.closest?.('[data-phone-menu], [role="menu"]')) return;
      if (!panel.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) {
        // Save an inline edit before unmounting it, even when the tap cannot take focus.
        panel.current?.querySelector<HTMLInputElement>('.mobile-pane-rename')?.blur();
        setOpen(false);
      }
    };
    const key = (event: KeyboardEvent) => {
      if (document.querySelector('[data-phone-menu]:not([aria-hidden="true"]), [role="menu"]:not([aria-hidden="true"])')) return;
      // The field owns Escape and caret keys, including IME composition.
      if ((event.target as Element | null)?.closest?.('.mobile-pane-rename')) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); dismiss(); }
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        const buttons = Array.from(panel.current?.querySelectorAll<HTMLButtonElement>('button:not(.mobile-pane-close)') ?? []);
        const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
          : (current + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
        event.preventDefault(); buttons[next]?.focus();
      }
    };
    document.addEventListener('pointerdown', pointer, true);
    document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('pointerdown', pointer, true); document.removeEventListener('keydown', key, true); };
  }, [open]);
  const working = rows.some((row, index) => row.id !== focusedPane && statuses[index] === 'streaming');
  const waiting = rows.some((row, index) => row.id !== focusedPane && attentions[index] === 'waiting');
  const returnToChat = () => { if (page !== 'dashboard') onNav('dashboard'); };
  const openRow = (nodeId: string) => {
    if (panes.includes(nodeId)) focusPane(nodeId); else openPane(nodeId);
    returnToChat(); dismiss();
  };
  const treeMenuSections = rowMenu?.inTree && activeProject
    ? mobileTreeMenuSections(activeProject, rowMenu.id, readNode(rowMenu.id), actions, openRow, (nodeId) => {
      setRowMenu(null);
      setRenamingNodeId(nodeId);
    })
    : null;
  /** A pane chooser's choice, made here: a launcher opens and takes it, or, with none, stays to choose in. */
  const launch = (choice?: PaneLauncherChoice) => {
    try {
      if (!choice) { openLauncherPane(); return; }
      // activateLauncherPane reads the launcher from paneItemsRef, which the store
      // sets as it renders (chatStore.tsx): render it before asking.
      let launcher = '';
      flushSync(() => { launcher = openLauncherPane(); });
      activateLauncherPane(launcher, choice).catch(openFailed);
    } catch (error) { openFailed(error); }
  };
  /** A pane the store opens directly, in the thread's slot; from Map the conversation comes back to show it. */
  const reveal = (open: () => unknown) => {
    try { open(); returnToChat(); } catch (error) { openFailed(error); }
  };
  /** ⇧⌘T's branch (TerminalShell): off the focused chat at its last message, else off the tree's root. It pushes in over its parent. */
  const blankBranch = () => {
    const focused = focusedPane && !paneItems[focusedPane] ? focusedPane : undefined;
    const parent = focused ?? (activeProject ? activeTreeRootNodeId(activeProject) : undefined);
    if (!parent) { openFailed(new Error('No chat is available to branch from')); return; }
    const messages = focused ? readNode(focused)?.messages : undefined;
    createBlankChild(parent, messages?.length ? { anchorMessageId: messages[messages.length - 1].id } : undefined)
      .then(returnToChat, openFailed);
  };
  return <>
    <button ref={trigger} type="button" className="mobile-pane-trigger" aria-label={`Switch pane or view, ${title}${waiting ? ', another conversation needs you' : ''}`}
      disabled={drawerOpen} aria-haspopup="dialog" aria-expanded={open} aria-controls={id} data-working={working ? 'true' : undefined}
      data-waiting={waiting ? 'true' : undefined}
      data-context-target={titleCanClose ? '' : undefined}
      onContextMenu={event => {
        event.preventDefault();
        if (titleCanClose) setRowMenu({ id: titlePaneId!, x: event.clientX, y: event.clientY });
      }} onClick={() => setOpen(value => !value)}>
      <span className="mobile-pane-title" data-removed={file?.notice === 'removed' || undefined}>{temporary && <TemporaryChatGlyph size={16} inline />}{agentRun && <span className="mobile-pane-title__face"><AgentFace seed={agentRun} size={18} /></span>}{title}</span>
      {count >= 2 && <><span ref={paneIcon} className="mobile-pane-icon"><PaneSwitchIcon size={20} liveLineClassName="mobile-pane-trigger__live" /></span>{count}</>}
      <span className="mobile-pane-chevron" aria-hidden="true"><ChevronDownIcon /></span>
    </button>
    {file && !drawerOpen && <>
      <FileNotice bar={file} />
      {file.source && <FileSourceToggle on="row" source={file.source} />}
    </>}
    <AnimatePresence>{open && <PopoverSurface key="list" ref={panel} role="dialog" escapeLayer="over" aria-label="Branches and panes" left={8} right={8} top={52}
      maxHeight="calc(100dvh - 76px)" style={{ overflow: 'hidden' }} className="mobile-pane-list" glass exit={LIST_EXIT}>
      <div id={id} className="mobile-pane-menu" onBlur={event => {
        const next = event.relatedTarget as Element | null;
        if (next && next !== trigger.current && !event.currentTarget.contains(next) && !next.closest('[data-phone-menu], [role="menu"]')) setOpen(false);
      }}>
        {file && <div className="mobile-pane-file" role="group" aria-label="File">
          {file.actions.map(action => <button key={action.id} type="button" className="mobile-pane-action" onClick={() => { dismiss(); action.run(); }}>
            <span>{action.label}</span>{action.glyph}
          </button>)}
          <div className="mobile-pane-file__foot"><FileMenuFoot bar={file} /></div>
        </div>}
        <MenuTiles workspace={workspaceControls ? activeProject ?? undefined : undefined} onNav={onNav}
          artifactsAsPages={artifactsAsPages} toggleArtifacts={toggleArtifacts} trigger={trigger} launch={launch} openReview={() => reveal(openReviewPane)} openTerminal={() => reveal(openTerminalPane)} dismiss={dismiss} />
        <nav aria-label="Branches and panes" className="mobile-pane-rows">{rows.map((row, index) => {
          const isOpen = panes.includes(row.id);
          const unread = unreads[index];
          const attention = attentions[index];
          const treeChat = row.inTree && !paneItems[row.id] && readNode(row.id)?.kind === 'chat';
          const renaming = renamingNodeId === row.id;
          // An input cannot be inside a button. Keep the row's box while it is renamed.
          const RowTag = renaming ? 'div' : 'button';
          // A waiting turn still streams; its state word takes the dot's place.
          const running = attention === 'none' && statuses[index] === 'streaming';
          return <React.Fragment key={row.id}>
            {!row.inTree && rows[index - 1]?.inTree && <div className="michi-menu-divider" role="separator" style={{ '--m-separatorInset': '12px' } as React.CSSProperties} />}
            <div className="mobile-pane-item" data-current={focusedPane === row.id ? '' : undefined}
            data-context-target={!renaming && (treeChat || isOpen && !row.inTree) ? '' : undefined}
            onContextMenu={event => {
              event.preventDefault();
              if (!renaming && (treeChat || isOpen && !row.inTree)) setRowMenu({ id: row.id, x: event.clientX, y: event.clientY, inTree: treeChat });
            }}>
            <RowTag type={renaming ? undefined : 'button'} className="mobile-pane-row" data-pane-id={row.id}
              style={{ '--pane-depth': Math.min(row.depth, 10) } as React.CSSProperties}
              aria-current={focusedPane === row.id ? 'page' : undefined}
              aria-label={attentionLabel([titles[index], unread && 'unread', running && 'working'], attention)}
              onClick={() => { if (!renaming) openRow(row.id); }}>
              {!paneItems[row.id] && <UnreadDot mark={unread ? 'self' : 'none'} />}
              {renaming
                ? <MobilePaneRenameInput title={titles[index]} onCommit={name => actions.renameNode(row.id, name)} onEnd={restoreFocus => {
                  renameReturnFocus.current = restoreFocus ? row.id : null;
                  setRenamingNodeId(null);
                }} />
                : <span className="mobile-pane-row-title" style={unread ? UNREAD_TITLE_STYLE : undefined}>{temporaries[index] && <TemporaryChatGlyph size={15} inline />}{titles[index]}</span>}
              <RowAttentionChip attention={attention} />
              {running && <i className="mobile-pane-status term-dot-i--run" data-status="streaming" aria-hidden="true" />}
            </RowTag>
            {isOpen && !row.inTree && <button type="button" className="mobile-pane-close" aria-label={`Close ${titles[index]}`}
              onClick={event => {
                const buttons = Array.from(panel.current?.querySelectorAll<HTMLButtonElement>('.mobile-pane-row') ?? []);
                const at = buttons.indexOf(event.currentTarget.previousElementSibling as HTMLButtonElement);
                (buttons[at - 1] ?? buttons[at + 1] ?? trigger.current)?.focus({ preventScroll: true });
                closePane(row.id);
              }}>
              <CloseIcon />
            </button>}
          </div></React.Fragment>;
        })}</nav>
        {workspaceControls && <button type="button" className="mobile-pane-action" onClick={() => { blankBranch(); dismiss(); }}>
          <BranchIcon />Blank branch
        </button>}
        {workspaceControls && indicator && <button type="button" className="mobile-pane-action mobile-pane-work" onClick={() => {
          dismiss(); openBackgroundWork({ nodeId: indicator.nodeId });
        }}><span>Background work</span><CheckIcon />{indicator.total}
          {!!indicator.restrictedCount && <><LockIcon />Restricted {indicator.restrictedCount}</>}<ChevronRightIcon />
        </button>}
      </div>
    </PopoverSurface>}</AnimatePresence>
    {/* Rename takes keyboard ownership at once; an exiting phone menu would still catch Escape. */}
    {!renamingNodeId && <MenuPresence>{rowMenu && <ContextMenu key={menuOpenKey(rowMenu)} x={rowMenu.x} y={rowMenu.y} onClose={() => setRowMenu(null)} sections={treeMenuSections ?? [{
      items: [
        { id: 'close', label: 'Close', run: () => closePane(rowMenu.id) },
        {
          id: 'close-others',
          label: 'Close others',
          disabled: !canCloseOtherPanes(rowMenu.id),
          run: () => closeOtherPanes(rowMenu.id),
        },
      ],
    }]} />}</MenuPresence>}
    {flight && createPortal(<span ref={chip} key={flight.id} className="mobile-branch-flight" aria-hidden="true"><BranchIcon size="lg" /></span>, document.body)}
  </>;
}

/** A single conversation's menu, with no selection mode in the title list. */
function mobileTreeMenuSections(project: Project, nodeId: string, node: ChatNodeState | undefined,
  actions: ReturnType<typeof useChatActions>, open: (nodeId: string) => void, rename: (nodeId: string) => void) {
  return buildTreeContextMenu({
    project, targetId: nodeId, nodes: node ? { [nodeId]: node } : {}, selection: new Set(),
    actions: {
      ...actions,
      openPane: open,
      focusOrOpen: open,
      beginInlineRename: rename,
      openExportPanel: () => exportPanelEvent.dispatch({}),
    },
  }).map(section => ({ ...section, items: section.items.filter(item => item.id !== 'select') }));
}

function MobilePaneRenameInput({ title, onCommit, onEnd }: {
  title: string; onCommit: (name: string) => void; onEnd: (restoreFocus: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const keyboardEnd = useRef(false);
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }, []);
  return <InlineRenameInput ref={input} className="mobile-pane-rename" aria-label="Conversation title"
    value={title} onCommit={onCommit} onEnd={() => onEnd(keyboardEnd.current)} onClick={event => event.stopPropagation()}
    onKeyDown={event => { keyboardEnd.current = !isImeComposing(event) && (event.key === 'Enter' || event.key === 'Escape'); }} />;
}

interface MenuTilesProps {
  /** The workspace the tiles open panes in; none in the assistant's, where only Pages or Artifacts shows. */
  workspace: Project | undefined;
  onNav: (page: PageId) => void;
  artifactsAsPages: boolean;
  toggleArtifacts: () => void;
  trigger: React.RefObject<HTMLButtonElement | null>;
  launch: (choice?: PaneLauncherChoice) => void;
  openReview: () => void;
  openTerminal: () => void;
  dismiss: () => void;
}

/**
 * The views, as tiles. Mounted with the list, so Terminal asks the backend as
 * the list opens, as the chooser does. Off here, Terminal is disabled and a
 * tap says why under the tiles; with terminals to resume, or before the
 * backend has answered, it opens the chooser, which lists them or says why.
 */
function MenuTiles({ workspace, onNav, artifactsAsPages, toggleArtifacts, trigger, launch, openReview, openTerminal: newTerminal, dismiss }: MenuTilesProps) {
  const { loading, terminalOff, detachedTerminals, otherTerminals } = useTerminalChoices(workspace ? terminalTargetForWorkspace(workspace) : null);
  const [note, setNote] = useState(false);
  const noteId = useId();
  const offId = useId();
  const openTerminal = () => {
    if (terminalOff) { setNote(open => !open); return; }
    if (loading || detachedTerminals.length + otherTerminals.length > 0) launch();
    else newTerminal();
  };
  return <div className="mobile-pane-views">
    <div className="mobile-pane-tiles" onClick={event => {
      const tile = (event.target as Element).closest('button');
      if (tile && tile.getAttribute('aria-disabled') !== 'true') dismiss();
    }}>
      {workspace && <button type="button" onClick={openReview}><DiffIcon />Review</button>}
      {workspace && <button type="button" aria-label="Terminal" aria-disabled={terminalOff ? 'true' : undefined} aria-describedby={terminalOff ? offId : undefined}
        aria-expanded={terminalOff ? note : undefined} aria-controls={terminalOff && note ? noteId : undefined} onClick={openTerminal}>
        <span className="mobile-pane-tile-icon"><TerminalIcon />{terminalOff && <span id={offId} className="mobile-pane-tile-off">Off</span>}</span>Terminal
      </button>}
      {/* Where this app can list the workspace's folders (the desktop app, a local workspace), as the chooser's Files does. */}
      {workspace && !workspace.backendConnectionId && getElectron()?.listDirectory && <button type="button" onClick={() => launch('files')}><FolderOpenIcon />Files</button>}
      <button type="button" onClick={toggleArtifacts}>{artifactsAsPages ? <PagesIcon /> : <ArtifactsIcon />}{artifactsAsPages ? 'Pages' : 'Artifacts'}</button>
      {workspace && getElectron()?.browserCreate && <BrowserTile trigger={trigger} onNav={onNav} />}
    </div>
    {terminalOff && note && <TerminalOffNote off={terminalOff} id={noteId} className="mobile-pane-note" />}
  </div>;
}

/** The menu is portaled. Measure the Dashboard under its trigger for the same split as BrowserLauncher. */
function BrowserTile({ trigger, onNav }: { trigger: React.RefObject<HTMLButtonElement | null>; onNav: (page: PageId) => void }) {
  const { openPanes, focusedPane, paneItems } = useChatPanes();
  const { openBrowserPane, focusPane, setPaneWidth } = useChatActions();
  const { prefs } = usePrefs();
  const openBrowser = () => {
    try {
      const existing = openPanes.find(id => paneItems[id]?.kind === 'browser');
      if (existing) {
        focusPane(existing);
        onNav('dashboard');
        return;
      }
      const strip = trigger.current?.closest('.terminal-shell')?.querySelector<HTMLElement>('.terminal-dashboard');
      const tracks = Array.from(strip?.querySelectorAll<HTMLElement>(':scope > [data-node-id]') ?? []);
      const current = tracks.find(track => track.dataset.nodeId === focusedPane) ?? tracks[0];
      const available = strip?.getBoundingClientRect().width ?? 0;
      const style = strip && getComputedStyle(strip);
      const padding = parseFloat(style?.getPropertyValue('--term-dashboard-padding') ?? '') || 0;
      const gap = parseFloat(style?.getPropertyValue('--term-dashboard-gap') ?? '') || 0;
      const width = Math.max(1, Math.min(current?.getBoundingClientRect().width || prefs.defaultPaneWidth,
        available > 0 ? (available - padding * 4 - gap) / 2 : prefs.defaultPaneWidth));
      if (tracks.length > 1 && current?.dataset.nodeId) setPaneWidth(current.dataset.nodeId, width);
      setPaneWidth(openBrowserPane(), width);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Unable to open browser');
    }
  };
  return <button type="button" onClick={openBrowser}><GlobeIcon />Browser</button>;
}
