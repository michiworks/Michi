import React from 'react';
import { AnimatePresence, motion, useIsPresent, useReducedMotionConfig, type Variants } from 'motion/react';
import type { BlockSource, MichiPageBlock, PageBlock, PageEditOp } from 'michi-shared';
import { DUR, TRANSITION } from '../../../motion/tokens';
import { PAGE_COMPONENT_LIMITS, isComponentRecord, validatePageComponentProps } from 'michi-shared';
import type { JsonSchema, PageComponent } from 'michi-shared';
import { createWorkspaceDatabase, listWorkspaceDatabases, patchPage } from '../../../services/api/pages';
import { openTaskDatabase } from '../../../services/api/taskDatabase';
import { notifyPageChanged } from '../../../state/pages/pageEvents';
import type { MichiMenuEntry } from '../content/page/MichiMenu';
import { useChatActions, useChatProjects, useChatNodesSnapshot } from '../../../state/chatStore';
import { revealPageSource } from '../../../state/pages/revealSource';
import { useSpaceTree } from '../../../state/pages/useSpaceTree';
import { usePage, type PageApplyResult } from '../../../state/pages/usePage';
import { pageIsWithin, pageSpaceSubtree, usePageActions } from './usePageActions';
import NativePageDocument, { companionBlockTarget, spaceBlockTitle, useCompanionTargeting } from './NativePageDocument';
import { dispatchPageHelperDraft } from '../../../state/pages/pageHelperDraft';
import { openCompanionPanel, type CompanionPanelTarget } from '../../../state/companion/companionPanel';
import { useCompanionAssistant, useCompanionOff } from '../../../state/companion/companionStore';
import { companionReadsConnection } from '../../../state/metaAgent/remoteSpaces';
import { AskBar } from '../AskBar';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import NativeDatabase from './NativeDatabase';
import { NativeTaskView } from './NativeTaskView';
import SpaceOutline from './SpaceOutline';
import './spaces.css';
import '../../ui/FormRows.css';
import { DocumentShell } from '../content/page/DocumentShell';
import { MichiMenu } from '../content/page/MichiMenu';
import { GridIcon, KanbanIcon, TableIcon } from '../icons';
import { ModalShell } from '../../ui/ModalShell';
import { Button } from '../../ui/controls';
import { CompanionGlyph } from '../companion/CompanionGlyph';
import { useSpaces } from '../../../state/pages/useSpaces';
import { formatMichiAgo } from '../content/michiFormat';
// A Space page is laid out like the workspace homes: their column, header and block styles.
import './home/home.css';
import { publishSpaceTopbar, spaceActionsButton } from '../../../state/pages/spaceTopbar';
import { PageChanges } from './PageChanges';
import { PageChangeTargets } from './PageChangeTargets';
import { pageChangeHandlers } from './nativePageHost';
import { pageBlockTarget } from './metaChat/blockTarget';
import { MaintenanceStatus } from './MaintenanceStatus';
import { readPageComponent } from '../../../services/api/pageComponents';
import { CustomBlock } from './components/CustomBlock';
import { SpaceSettings } from './SpaceSettings';
import { ComponentLibrary } from './components/ComponentLibrary';
import { LiveThreadCards } from './NativeThreadCards';
import { useHomeNavigation } from './home/useHomeNavigation';
import type { PageChangeDto } from 'michi-shared';
import type { OpenNativePageRoute } from './SpacesPage';
import { NewChatSheetSlot, PageProgressCards } from './conversation/SpaceConversationSlot';
import { openNewChatSheet } from '../../../state/spaceConversations/store';
import { useLayoutRulesMenu } from './layoutRules/LayoutRulesMenu';
import { usePageArrival } from './usePageArrival';
import { StillLoading } from '../../ui/Loading';
import { CjkWrap } from '../../ui/CjkWrap';

export type SpaceRoute = { type: 'spaces' } | { type: 'space'; pageId: string; workspaceId: string; backendConnectionId: string };

function defaultComponentValue(schema: JsonSchema, depth = 0): unknown {
  if (depth > PAGE_COMPONENT_LIMITS.schemaDepth) return null;
  if (Object.prototype.hasOwnProperty.call(schema, 'const')) return schema.const;
  if (schema.enum?.length) return schema.enum[0];
  if (schema.type === 'string') {
    const min = schema.minLength ?? 0;
    const max = schema.maxLength ?? Math.max(min, 'Example'.length);
    return max < min ? null : 'Example'.slice(0, max).padEnd(min, 'x');
  }
  if (schema.type === 'number' || schema.type === 'integer') {
    const min = schema.minimum ?? 0;
    const value = schema.type === 'integer' ? Math.ceil(min) : min;
    return schema.maximum !== undefined && value > schema.maximum ? null : value;
  }
  if (schema.type === 'boolean') return false;
  if (schema.type === 'null') return null;
  if (schema.type === 'array') {
    const count = schema.minItems ?? 0;
    if (count > 2_000 || (schema.maxItems !== undefined && count > schema.maxItems)) return null;
    return Array.from({ length: count }, () => schema.items ? defaultComponentValue(schema.items, depth + 1) : null);
  }
  const props: Record<string, unknown> = {};
  for (const name of schema.required ?? []) {
    const child = schema.properties?.[name];
    if (child) props[name] = defaultComponentValue(child, depth + 1);
  }
  return props;
}

function defaultComponentProps(schema: JsonSchema | null | undefined): Record<string, unknown> {
  const candidate = schema ? defaultComponentValue(schema) : {};
  const props = isComponentRecord(candidate) ? candidate : {};
  const validated = validatePageComponentProps(schema ?? null, props);
  if (!validated) throw new Error('This component needs custom property values before it can be inserted.');
  return validated;
}

/** The line under a Space page's title: pages inside, how many conversations wrote here, when it last changed. */
export function spaceMetaLine({ pagesInside, parentTitle, conversations, updatedAt, state, now = Date.now() }: {
  pagesInside: number | null;
  parentTitle: string | null;
  conversations: number | null;
  updatedAt: number;
  state: string | null;
  now?: number;
}): string {
  const line = [
    pagesInside ? `${pagesInside} ${pagesInside === 1 ? 'page' : 'pages'} inside` : null,
    parentTitle ? `in ${parentTitle}` : null,
    conversations ? `${conversations} ${conversations === 1 ? 'conversation' : 'conversations'} wrote here` : null,
    `updated ${formatMichiAgo(updatedAt, now)}`,
    state,
  ].filter(Boolean).join(' · ');
  return line.charAt(0).toUpperCase() + line.slice(1);
}

/** One question the small dialog asks. `submit` checks or carries out the answer; what it throws shows in the dialog. */
type FieldPrompt = {
  id: number;
  title: string;
  label: string;
  value: string;
  action: string;
  busyLabel?: string;
  multiline?: boolean;
  submit(value: string): Promise<void>;
  cancel(): void;
};

/** One field, Cancel and the action, built like the New page dialog (usePageActions). */
function FieldDialog({ prompt, onClose }: { prompt: FieldPrompt; onClose(): void }) {
  const [value, setValue] = React.useState(prompt.value);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const running = React.useRef(false);
  const cancel = () => { if (running.current) return; prompt.cancel(); onClose(); };
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (running.current || !value.trim()) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await prompt.submit(value);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Couldn’t save this.');
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  const fieldId = React.useId();
  const field = {
    id: fieldId, className: 'ui-form-field', 'aria-label': prompt.label === 'Name' ? 'Name' : undefined, value, disabled: busy, autoFocus: true,
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setValue(event.target.value),
  };
  return <ModalShell open onClose={cancel} title={prompt.title} width={420} dismissible={!busy} captureEscape>
    <form className="ui-form" onSubmit={(event) => void submit(event)}>
      {/* A name needs no label under its dialog's title; what a field takes (its range, its shape) does. */}
      {prompt.label !== 'Name' && <label className="ui-form-label" htmlFor={fieldId}>{prompt.label}</label>}
      {prompt.multiline
        ? <textarea {...field} rows={8} spellCheck={false} data-mono />
        : <input {...field} onFocus={(event) => event.target.select()} />}
      {error && <p role="alert" className="ui-form-message">{error}</p>}
      <footer className="ui-dialog-footer">
        <Button variant="ghost" onClick={cancel} disabled={busy}>Cancel</Button>
        <Button busy={busy} busyLabel={prompt.busyLabel} type="submit" variant="primary" disabled={!value.trim()}>{prompt.action}</Button>
      </footer>
    </form>
  </ModalShell>;
}

const databaseFailure = (error: unknown) => (error instanceof Error ? error.message : 'Could not add the database reference.');

type DatabaseRowRef = { databaseId: string; rowId: string; text: string };

/**
 * A database block's target narrowed to one of its rows (the row drawer's
 * Ask): the chip names the row, and the message carries it as `blockRow`,
 * never together with a checklist item.
 */
function databaseRowTarget(target: CompanionPanelTarget, row: DatabaseRowRef): CompanionPanelTarget & { row: DatabaseRowRef } {
  const flat = row.text.replace(/\s+/g, ' ').trim();
  const chars = Array.from(flat);
  const { itemIndex: _index, itemText: _text, ...rest } = target;
  return { ...rest, title: chars.length > 60 ? `${chars.slice(0, 59).join('')}…` : flat || 'Untitled row', row: { ...row, text: flat } };
}

/** The conversations whose words are on these blocks. */
function blockSourceCount(blocks: readonly PageBlock[]): number {
  return new Set(blocks.flatMap((block) => block.sources?.map((source) => source.nodeId) ?? [])).size;
}

/** The page column of a page's shell. */
const docColumn = (shell: HTMLElement | null) => shell?.querySelector<HTMLElement>(':scope > .area-settings__doc') ?? null;
type PanelCustom = { still: boolean; column: () => Element | null };
/** The page column's gap, as its CSS has it now: a panel opening or closing brings its gap with it. */
const columnGap = ({ column }: PanelCustom) => {
  const el = column();
  return el ? parseFloat(getComputedStyle(el).rowGap) || 0 : 0;
};
// Expand soft, collapse fast. Under reduced motion only the fade, at its own height.
const PANEL_REVEAL: Variants = {
  closed: (custom: PanelCustom) => (custom.still
    ? { opacity: 0, transition: { duration: DUR.exit } }
    : { height: 0, marginTop: -columnGap(custom), opacity: 0, overflow: 'hidden', transition: TRANSITION.collapse }),
  open: ({ still }: PanelCustom) => (still
    ? { opacity: 1, transition: { duration: DUR.enter } }
    : { height: 'auto', marginTop: 0, opacity: 1, transition: { ...TRANSITION.expand, marginTop: TRANSITION.expand.height }, transitionEnd: { overflow: 'visible' } }),
};

/**
 * A panel the page menu opens above the page (outline, maintenance,
 * components, activity): it opens by height, so the page below moves down
 * rather than jumping, and closes the same way. While it closes it is out
 * of the accessibility tree and inert.
 */
function PanelReveal({ column, children }: { column: () => Element | null; children: React.ReactNode }) {
  const present = useIsPresent();
  const still = useReducedMotionConfig() === true;
  return (
    <motion.div className="space-panel-reveal" custom={{ still, column } satisfies PanelCustom} variants={PANEL_REVEAL} initial="closed" animate="open" exit="closed"
      aria-hidden={present ? undefined : true} inert={!present}>
      {children}
    </motion.div>
  );
}

function SpaceView({ route, onBack, onOpenPage, onOpenSource }: {
  route: Extract<SpaceRoute, { type: 'space' }>;
  onBack(): void;
  onOpenPage(route: OpenNativePageRoute): void;
  onOpenSource?: (source: BlockSource & { kind: 'chat' | 'helper' }) => void | boolean | Promise<void | boolean>;
}) {
  const identity = { backendConnectionId: route.backendConnectionId, workspaceId: route.workspaceId };
  const { openPagePane, revealBackendNode } = useChatActions();
  const { projects } = useChatProjects();
  const nodes = useChatNodesSnapshot();
  const { pages, status: treeStatus, error: treeError, refresh: refreshTree } = useSpaceTree({ ...identity });
  const pageState = usePage({ ...identity, pageId: route.pageId });
  const page = pageState.page;
  const changes = pageState.changes ?? [];
  const archivedWorkspace = projects.some((project) => project.id === route.workspaceId && Boolean(project.archivedAt || project.deletedAt));
  const readOnly = archivedWorkspace || pageState.stale || pageState.status !== 'ready';
  const pageTree = React.useMemo(() => pageSpaceSubtree(pages ?? [], route.pageId), [pages, route.pageId]);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  // Thread cards and a conflict's versions open their conversation the way the homes' rows do.
  const { openThread } = useHomeNavigation(route.backendConnectionId, route.pageId);
  // The Spaces sidebar carries the page tree; the outline (Move, headings) opens as a panel from the page menu.
  const [panel, setPanel] = React.useState<'pages' | 'maintenance' | 'components' | 'activity' | 'settings' | null>(null);
  const [menuAnchor, setMenuAnchor] = React.useState<HTMLElement | null>(null);
  // A closing panel gives focus to the control panels open from, once the page shows it again:
  // the top bar's ⋯ (spaceTopbar), which holds Page settings and the rest (ST-10).
  const panelReturn = React.useRef(false);
  const closePanel = () => {
    if (!panel) return;
    panelReturn.current = true;
    setPanel(null);
  };
  React.useLayoutEffect(() => {
    if (panel || !panelReturn.current) return;
    panelReturn.current = false;
    spaceActionsButton()?.focus({ preventScroll: true });
  }, [panel]);
  const layoutRules = useLayoutRulesMenu({ pageId: route.pageId, backendConnectionId: route.backendConnectionId, readOnly });
  const [componentInsertAfter, setComponentInsertAfter] = React.useState<string | null | undefined>(undefined);
  // Add database: the menu of the workspace's databases, hung where Add below was open.
  const [databaseMenu, setDatabaseMenu] = React.useState<{ anchor: HTMLElement; afterId: string; databases: Array<{ id: string; title: string }> } | null>(null);
  const [fieldPrompt, setFieldPrompt] = React.useState<FieldPrompt | null>(null);
  const fieldPromptSeq = React.useRef(0);
  /** Asks one thing in the small dialog. Resolves with what `read` made of the answer, or undefined when cancelled; what `read` throws stays in the dialog. */
  const askField = React.useCallback(<T,>(ask: Pick<FieldPrompt, 'title' | 'label' | 'value' | 'action' | 'busyLabel' | 'multiline'>, read: (value: string) => T | Promise<T>) => new Promise<T | undefined>((resolve) => {
    setFieldPrompt({ ...ask, id: ++fieldPromptSeq.current, submit: async (value) => { resolve(await read(value)); }, cancel: () => resolve(undefined) });
  }), []);

  const changePage = (pageId: string) => onOpenPage({ pageId, workspaceId: route.workspaceId, backendConnectionId: route.backendConnectionId });
  const pageActions = usePageActions({
    identity, pages: pageTree, readOnly,
    onOpen: changePage,
    onChanged: (id) => { refreshTree(); if (id === route.pageId) pageState.refresh(); },
    onTrashed: (target) => { if (pageIsWithin(pageTree, route.pageId, target.id)) onBack(); },
  });
  const { createChild, rename, move, trash } = pageActions;

  const applyEdits = async (ops: PageEditOp[], revision: number): Promise<PageApplyResult> => {
    if (!page || pageState.stale || archivedWorkspace) return 'failed';
    setBusy(true);
    try { return await pageState.apply(ops, revision); } finally { setBusy(false); }
  };
  const insertComponent = async (component: PageComponent, version: number) => {
    if (readOnly || !page) return;
    setActionError(null);
    try {
      if (!component.enabled || !Number.isSafeInteger(version) || version < 1) throw new Error('Choose an enabled component version.');
      const detail = await readPageComponent(component.id, route.workspaceId, route.backendConnectionId, version);
      if (!detail.component?.enabled || detail.version.version !== version) throw new Error('This component version is no longer available. Refresh the library and try again.');
      const initialProps = defaultComponentProps(detail.version.propsSchema);
      const props = await askField({ title: 'Component properties', label: 'JSON object, validated against the component’s saved schema', value: JSON.stringify(initialProps, null, 2), action: 'Continue', multiline: true }, (propsInput) => {
        let requestedProps: unknown;
        try { requestedProps = JSON.parse(propsInput); }
        catch { throw new Error('Component properties must be valid JSON.'); }
        const checked = isComponentRecord(requestedProps) ? validatePageComponentProps(detail.version.propsSchema ?? null, requestedProps) : null;
        if (!checked) throw new Error('Component properties do not match the saved schema or size limit.');
        return checked;
      });
      if (!props) return;
      const height = await askField({ title: 'Component height', label: `Height in pixels (${PAGE_COMPONENT_LIMITS.heightMin}–${PAGE_COMPONENT_LIMITS.heightMax})`, value: '280', action: 'Insert component' }, (heightInput) => {
        const asked = Number(heightInput);
        if (!Number.isSafeInteger(asked) || asked < PAGE_COMPONENT_LIMITS.heightMin || asked > PAGE_COMPONENT_LIMITS.heightMax) {
          throw new Error(`Component height must be a whole number from ${PAGE_COMPONENT_LIMITS.heightMin} to ${PAGE_COMPONENT_LIMITS.heightMax}.`);
        }
        return asked;
      });
      if (height === undefined) return;
      await pageState.edit([{
        op: 'insert',
        after: componentInsertAfter === undefined ? page.blocks.at(-1)?.id ?? null : componentInsertAfter,
        block: { type: 'component', componentId: component.id, pinnedVersion: version, props, height },
      }]);
      setComponentInsertAfter(undefined);
      closePanel();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not insert the component.');
    }
  };
  const renderDatabaseRef = (block: Extract<PageBlock, { type: 'database-ref' }>, compact = false, blockReadOnly = readOnly) => <>
    <NativeDatabase
    databaseId={block.databaseId}
    workspaceId={route.workspaceId}
    connectionId={route.backendConnectionId}
    viewId={block.viewId}
    compact={compact}
    readOnly={blockReadOnly || readOnly}
    presentation="page"
    onNavigatePage={changePage}
    onOpenSource={openExactSource}
    onAskDraft={(text) => {
      // A page helper's draft: the panel opens with it, about this block (DESIGN-v2 §1.3).
      dispatchPageHelperDraft({
        ...identity,
        pageId: page?.id ?? route.pageId,
        text,
        blockContext: { blockId: block.id, title: pageBlockTarget(block).title, content: 'Native database view' },
      });
    }}
    // A row's Ask opens the panel about that row of this block, as a block's Ask does about the block.
    onAskRow={targeting.onAskAssistant && page ? (row) => openCompanionPanel({
      target: databaseRowTarget(companionBlockTarget(page, block.id, spaceBlockTitle(block)), { databaseId: block.databaseId, rowId: row.id, text: row.title }),
      focusComposer: true,
    }) : undefined}
    />
    <PageChangeTargets quiet changes={changes} target={{ kind: 'database', databaseId: block.databaseId }}
      {...changeHandlers} onOpenSource={openChangeSource} loading={readOnly} error={pageState.error} />
  </>;
  // A task board needs the workspace's task database: made first, the first time.
  const { backendConnectionId, workspaceId } = route;
  const taskBoardEntry = React.useCallback((place: (block: { type: 'task-view' }) => Promise<unknown> | void): MichiMenuEntry => ({
    id: 'native-task-board', label: 'Task board', glyph: <KanbanIcon />, sub: 'Tasks from this workspace’s conversations', onSelect: () => {
      setActionError(null);
      void (async () => {
        try {
          await openTaskDatabase({ backendConnectionId, workspaceId });
          notifyPageChanged({ backendConnectionId, workspaceId });
          await place({ type: 'task-view' });
        } catch (error) {
          setActionError(error instanceof Error ? error.message : 'Could not add the task board.');
        }
      })();
    },
  }), [backendConnectionId, workspaceId]);
  const slotAddEntries = React.useCallback((insert: (block: MichiPageBlock) => void): MichiMenuEntry[] => (readOnly ? [] : [taskBoardEntry(insert)]), [readOnly, taskBoardEntry]);
  const addEntries = React.useCallback((afterId: string, addAnchor: HTMLElement | null): MichiMenuEntry[] => readOnly ? [] : [{
    id: 'native-component', label: 'Component', glyph: <GridIcon />, onSelect: () => {
      setComponentInsertAfter(afterId || null);
      setPanel('components');
    },
  }, {
    id: 'native-database-ref', label: 'Database', glyph: <TableIcon />, sub: 'Create or link a database', onSelect: () => {
      // Add below's editor closes with this pick and takes its button along: the menu hangs from the block it was open under.
      const anchor = addAnchor?.closest<HTMLElement>('.michi-doc-block') ?? spaceActionsButton();
      setActionError(null);
      void (async () => {
        try {
          const databases = await listWorkspaceDatabases(route.workspaceId, identity);
          if (anchor?.isConnected) setDatabaseMenu({ anchor, afterId, databases });
        } catch (error) { setActionError(databaseFailure(error)); }
      })();
    },
  }, taskBoardEntry((block) => pageState.edit([{ op: 'insert', block, after: afterId || null }]))], [identity, pageState, readOnly, route.workspaceId, taskBoardEntry]);
  const linkDatabase = (databaseId: string, afterId: string) => pageState.edit([{ op: 'insert', block: { type: 'database-ref', databaseId }, after: afterId }]);
  const databaseMenuEntries = (menu: NonNullable<typeof databaseMenu>): MichiMenuEntry[] => [{
    id: 'new-database', label: 'New database', onSelect: () => {
      // A retry after a failed link places the database the first try made, not another.
      let createdId: string | null = null;
      void askField({ title: 'New database', label: 'Name', value: 'New database', action: 'Create', busyLabel: 'Creating…' }, async (title) => {
        createdId ??= (await createWorkspaceDatabase(route.workspaceId, { title: title.trim() }, identity)).database.id;
        await linkDatabase(createdId, menu.afterId);
      });
    },
  }, ...menu.databases.map((database): MichiMenuEntry => ({
    id: `database:${database.id}`, label: database.title || 'Untitled database', onSelect: () => {
      setActionError(null);
      linkDatabase(database.id, menu.afterId).catch((error: unknown) => setActionError(databaseFailure(error)));
    },
  }))];
  // Blocks are the panel's targets: Ask <name>, and a click while the panel is open (DESIGN-v2 §1.3).
  const targeting = useCompanionTargeting(page, spaceBlockTitle, readOnly);
  // The bar at the bottom says what to change on the whole page: only where the panel can open
  // and read the page (not read-only, archived or offline; Michi on; a page on this computer).
  const assistantStatus = useCompanionAssistant().status;
  const companionOff = useCompanionOff();
  const phone = usePhoneLayout();
  const askBar = !readOnly && !companionOff && assistantStatus !== 'unsupported' && companionReadsConnection(route.backendConnectionId);
  const openExactSource = (source: { kind: 'chat' | 'helper'; nodeId: string; turnId: string; assistantId: string }) => {
    if (onOpenSource) return Promise.resolve(onOpenSource(source)).then((result) => result !== false);
    return revealPageSource(identity, source, revealBackendNode);
  };
  const openChangeSource = (source: { kind: 'chat' | 'helper'; nodeId: string; turnId: string; assistantId: string }) => openExactSource(source);
  const changeHandlers = pageChangeHandlers(pageState);
  const renderComponent = React.useCallback((block: PageBlock) => block.type === 'component' && page ? (
    <CustomBlock
      block={block}
      pageId={page.id}
      workspaceId={route.workspaceId}
      connectionId={route.backendConnectionId}
      readOnly={readOnly}
      onNavigatePage={changePage}
      onOpenSource={openExactSource}
      onAskDraft={(text) => {
        dispatchPageHelperDraft({
          ...identity,
          pageId: page.id,
          text,
          blockContext: { blockId: block.id, title: pageBlockTarget(block).title, content: 'Custom page component' },
        });
      }}
    />
  ) : null, [changePage, openExactSource, page, readOnly, route.backendConnectionId, route.workspaceId]);
  const renderThreads = React.useCallback((block: Extract<PageBlock, { type: 'threads' }>) => <LiveThreadCards block={block} connectionId={route.backendConnectionId} workspaceId={route.workspaceId}
    onOpen={(card) => { openThread({ nodeId: card.nodeId, workspaceId: card.workspaceId, messageId: card.messageId }); }} />,
  [openThread, route.backendConnectionId, route.workspaceId]);
  // A conversation a block names may have moved or gone since; the backend says where it is, or that it is gone.
  const openConversation = React.useCallback((nodeId: string) => { void openThread({ nodeId, workspaceId: null }); }, [openThread]);
  const renderTaskView = (block: { viewId?: string; title?: string }, compact = false, blockReadOnly = readOnly) => (
    <NativeTaskView
      workspaceId={route.workspaceId}
      connectionId={route.backendConnectionId}
      viewId={block.viewId}
      title={block.title}
      compact={compact}
      readOnly={blockReadOnly || readOnly}
      onOpenThread={(item) => { void openThread({ nodeId: item.nodeId, workspaceId: item.workspaceId, messageId: item.messageId }); }}
      onNavigatePage={changePage}
      onOpenSource={openExactSource}
    />
  );

  const rootId = pageTree.find((candidate) => !candidate.parentId || !pageTree.some((other) => other.id === candidate.parentId))?.id ?? null;
  const root = pageTree.find((candidate) => candidate.id === rootId) ?? null;
  const workspaceName = projects.find((project) => project.id === route.workspaceId)?.name ?? 'workspace';
  const sourceLabel = React.useCallback((source: PageChangeDto['source']) => {
    if (source.kind === 'chat' || source.kind === 'helper') {
      const title = nodes[source.nodeId]?.title?.trim();
      return title || (source.kind === 'helper' ? 'page assistant' : undefined);
    }
    if (source.kind === 'maintenance') return 'conversation maintenance';
    return undefined;
  }, [nodes]);
  const openBeside = React.useCallback(() => {
    if (!page) return;
    openPagePane({ pageId: route.pageId, workspaceId: route.workspaceId, backendConnectionId: route.backendConnectionId, title: page.title });
  }, [openPagePane, page, route.backendConnectionId, route.pageId, route.workspaceId]);
  // The page's ⋯ is the top bar's button: it opens the menu under itself, and closes it again. Page settings
  // takes the page's place and the menu's with it, so from there ⋯ first brings the page back.
  const toggleActions = React.useCallback((anchor: HTMLElement) => {
    setPanel((open) => (open === 'settings' ? null : open));
    setMenuAnchor((open) => (open ? null : anchor));
  }, []);
  const actionsOpen = Boolean(menuAnchor);
  React.useEffect(() => {
    if (!page) return undefined;
    publishSpaceTopbar({ title: page.title || 'Untitled page', onOpenBeside: openBeside, onToggleActions: toggleActions, actionsOpen });
    return undefined;
  }, [openBeside, page, toggleActions, actionsOpen]);
  React.useEffect(() => () => publishSpaceTopbar(null), []);
  const { spaces } = useSpaces(route.backendConnectionId);
  const conversationScope = React.useMemo(() => ({
    backendConnectionId: route.backendConnectionId,
    pageId: route.pageId,
    workspaceId: route.workspaceId,
    workspaceName,
    pageTitle: page?.title || 'Untitled page',
  }), [page?.title, route.backendConnectionId, route.pageId, route.workspaceId, workspaceName]);
  const startConversation = React.useCallback((text: string, workspaceId: string) => { openNewChatSheet({ text, workspaceId }); }, []);

  // A page that was loading (its skeleton on screen) arrives as Home does; one already read is simply there.
  const skeleton = pageState.status === 'loading' && !page;
  const arriving = usePageArrival(skeleton, route.pageId);
  const shellRef = React.useRef<HTMLElement>(null);
  const pageColumn = React.useCallback(() => docColumn(shellRef.current), []);

  const shell = { layout: 'column' as const, className: 'space-doc spaces-home spaces-space', columnClassName: 'spaces-home__doc', scrollerRef: shellRef };
  const skeletonBars = <div className="michi-doc-skeleton" aria-hidden="true"><span style={{ width: '46%', height: 24 }} /><span style={{ width: '62%' }} /><span style={{ width: '100%', height: 64 }} /></div>;
  if (skeleton) return <DocumentShell label="Page" {...shell} busy>{skeletonBars}<p className="sr-only" role="status">Loading page…</p><StillLoading onRetry={pageState.refresh} resetKey={route.pageId} /></DocumentShell>;
  if (pageState.status === 'error' && !page) return <DocumentShell label="Page" {...shell}><p className="michi-doc-unknown michi-doc-retry" role="alert">{pageState.error || 'This page could not be loaded.'} <button type="button" className="michi-doc-link-btn" onClick={pageState.refresh}>Retry</button> <button type="button" className="michi-doc-link-btn" onClick={onBack}>All Pages</button></p></DocumentShell>;
  if (!page) return <DocumentShell label="Page" {...shell}><p className="michi-doc-unknown" role="alert">This page is unavailable. It may have been deleted or disconnected from its backend. <button type="button" className="michi-doc-link-btn" onClick={onBack}>All Pages</button></p></DocumentShell>;

  const isRoot = page.id === rootId;
  const summary = isRoot ? spaces?.find((space) => space.id === page.id) ?? null : null;
  const meta = spaceMetaLine({
    pagesInside: isRoot ? Math.max(0, pageTree.length - 1) : null,
    parentTitle: isRoot ? null : root?.title ?? null,
    // A Space counts the conversations that wrote anywhere in it; a page inside, those whose words are on it.
    conversations: summary ? summary.contributorNodeIds.length : isRoot && !spaces ? null : blockSourceCount(page.blocks),
    updatedAt: page.updatedAt,
    state: pageState.stale ? 'connection unavailable · edits paused' : busy ? 'saving…' : null,
  });
  const panelHeader = (title: string) => <header className="space-panel__head"><span className="michi-doc-caption">{title}</span><button type="button" className="michi-doc-link-btn" onClick={closePanel}>Close</button></header>;

  if (panel === 'settings' && !readOnly) return <DocumentShell label={`${page.title} settings`} {...shell}>
    <SpaceSettings key={page.id} page={page} connectionId={route.backendConnectionId} spaceId={rootId ?? page.id} spaceTitle={root?.title ?? page.title}
      onBack={closePanel} onComponents={() => setPanel('components')} onRename={async (title) => {
        await patchPage(page.id, { title, revision: page.revision }, identity);
        pageState.refresh(); refreshTree(); notifyPageChanged({ ...identity, pageId: page.id });
      }} />
  </DocumentShell>;

  return <DocumentShell
    label={page.title || 'Untitled page'}
    {...shell}
    data={{ ...(arriving ? { 'data-arriving': '' } : {}), ...(askBar ? { 'data-ask-bar': '' } : {}) }}
    after={<>
    {/* Last in the scroller's flow: it sticks to the bottom and the page scrolls under it (askBar.css). */}
    {askBar && <AskBar className="space-ask-bar" hint="Say what to change" label="Say what to change" onSend={(text) => openCompanionPanel({
      send: text,
      target: { pageId: page.id, workspaceId: route.workspaceId, backendConnectionId: route.backendConnectionId, title: page.title || 'Untitled page' },
      // On a phone the panel takes the screen: it does not take the keyboard back up after the send.
      focusComposer: !phone,
    })} />}
    {/* The skeleton fades out under the page as it arrives, in a copy of the column laid over it. */}
    {arriving && <div className="area-settings__doc spaces-home__doc spaces-arrival-ghost" aria-hidden="true" inert>{skeletonBars}</div>}
    <AnimatePresence>{menuAnchor && <MichiMenu
      key="page-actions"
      anchor={menuAnchor}
      label="Page actions"
      width={232}
      align="end"
      entries={[
        { id: 'settings', label: 'Page settings', disabled: readOnly, onSelect: () => setPanel('settings') },
        { id: 'rename', label: 'Rename', disabled: readOnly, onSelect: () => { const summary = pageTree.find((item) => item.id === page.id); if (summary) void rename(summary); } },
        { id: 'child', label: 'Add a page inside', disabled: readOnly, onSelect: () => void createChild(page.id) },
        { id: 'pages', label: 'Page outline', sub: 'Move pages and jump to headings', onSelect: () => setPanel('pages') },
        { divider: true, id: 'd1' },
        { id: 'maintenance', label: 'Conversation maintenance', sub: 'Keep this page up to date', disabled: readOnly, onSelect: () => setPanel('maintenance') },
        layoutRules.entry(menuAnchor),
        { id: 'components', label: 'Components', disabled: readOnly, onSelect: () => { setComponentInsertAfter(page.blocks.at(-1)?.id ?? null); setPanel('components'); } },
        { id: 'activity', label: 'Activity', sub: changes.length ? `${changes.length} changes` : undefined, onSelect: () => setPanel('activity') },
        { divider: true, id: 'd2' },
        { id: 'trash', label: isRoot ? 'Move page to trash' : 'Move to trash', danger: true, disabled: readOnly, onSelect: () => { const summary = pageTree.find((item) => item.id === page.id); if (summary) void trash(summary); } },
      ]}
      onClose={(restore) => { const anchor = menuAnchor; setMenuAnchor(null); if (restore) anchor.focus({ preventScroll: true }); }}
    />}</AnimatePresence>
    <AnimatePresence>{databaseMenu && <MichiMenu
      key="add-database"
      anchor={databaseMenu.anchor}
      label="Add database"
      entries={databaseMenuEntries(databaseMenu)}
      onClose={(restore) => { const { anchor } = databaseMenu; setDatabaseMenu(null); if (restore) anchor.focus({ preventScroll: true }); }}
    />}</AnimatePresence>
    </>}
  >
    {pageActions.dialog}
    {/* The dialog that takes over from one just answered (properties, then height) fades in as the other fades out. */}
    <AnimatePresence>{fieldPrompt && <FieldDialog key={fieldPrompt.id} prompt={fieldPrompt} onClose={() => setFieldPrompt((current) => (current === fieldPrompt ? null : current))} />}</AnimatePresence>
    <NewChatSheetSlot scope={conversationScope} />
    {layoutRules.popover}
    <header className="spaces-home__head">
      <div className="spaces-home__title-row michi-doc-title-row">
        <h1 className="spaces-home__title"><CjkWrap text={page.title || 'Untitled page'} /></h1>
      </div>
      <p className="michi-doc-meta space-doc__source"><CompanionGlyph size={12} /><span>{meta}</span></p>
    </header>
    {(pageState.error || actionError) && <p className="space-doc__notice" role="alert">{actionError || pageState.error} <button type="button" className="michi-doc-link-btn" onClick={() => { setActionError(null); pageState.refresh(); }}>Retry</button></p>}
    {pageState.stale && <p className="space-doc__notice" role="status">This page is showing its last saved version. Reconnect and retry before editing.</p>}
    {archivedWorkspace && <p className="space-doc__notice" role="status">This workspace is archived. The page is read-only.</p>}
    <PageProgressCards scope={conversationScope} />
    <AnimatePresence initial={false}>
    {panel === 'pages' && <PanelReveal column={pageColumn} key="pages"><section className="space-panel space-panel--pages" aria-label="Page outline">{panelHeader('Page outline')}<SpaceOutline
      pages={pageTree}
      activePageId={page.id}
      rootId={rootId}
      blocks={page.blocks}
      readOnly={archivedWorkspace || pageState.stale}
      loading={treeStatus === 'loading'}
      error={treeStatus === 'error' ? treeError : null}
      onRetry={refreshTree}
      onOpen={changePage}
      onCreateChild={(parentId) => void createChild(parentId)}
      onRename={(target) => void rename(target)}
      onMove={(target) => void move(target)}
      onTrash={(target) => void trash(target)}
    /></section></PanelReveal>}
    {panel === 'maintenance' && !readOnly && <PanelReveal column={pageColumn} key="maintenance"><section className="space-panel" aria-label="Conversation maintenance">{panelHeader('Conversation maintenance')}<MaintenanceStatus backendConnectionId={route.backendConnectionId} workspaceId={route.workspaceId} spaceId={rootId ?? page.id} spaceTitle={root?.title ?? page.title} pendingProposals={page.pendingProposals} /></section></PanelReveal>}
    {panel === 'components' && !readOnly && <PanelReveal column={pageColumn} key="components"><section className="space-panel space-panel--components" aria-label="Components"><ComponentLibrary workspaceId={route.workspaceId} connectionId={route.backendConnectionId} onClose={closePanel} onInsertBlock={async (block) => {
      const result = await applyEdits([{ op: 'insert', block, after: componentInsertAfter === undefined ? page.blocks.at(-1)?.id ?? null : componentInsertAfter }], page.revision);
      if (result !== 'ok') throw new Error('Could not add this component. Refresh the page and try again.');
      closePanel();
    }} onInsert={(component, version) => insertComponent(component, version)} onOpenSource={openExactSource} /></section></PanelReveal>}
    {panel === 'activity' && <PanelReveal column={pageColumn} key="activity"><section className="space-panel" aria-label="Activity">{panelHeader('Activity')}<PageChanges changes={changes} {...changeHandlers} onRevertBatch={(batchId) => pageState.revertBatch(batchId)} onOpenSource={openChangeSource} loading={pageState.status === 'loading'} readOnly={readOnly} error={pageState.error} hasMore={pageState.hasMoreChanges} onLoadMore={pageState.loadMoreChanges} /></section></PanelReveal>}
    </AnimatePresence>
    <NativePageDocument page={page} onEdit={applyEdits} onOpenPage={changePage} onOpenSource={(source) => openExactSource({ kind: 'chat', ...source })} sourceLabel={(source) => sourceLabel({ kind: 'chat', ...source })} onAskAssistant={targeting.onAskAssistant} onSelectionChange={targeting.onSelectionChange} selectedBlockIds={targeting.selectedBlockIds} selectOnClick={targeting.selectOnClick} renderDatabaseRef={renderDatabaseRef} renderComponent={renderComponent} renderThreads={renderThreads} renderTaskView={renderTaskView} onOpenConversation={openConversation} onStartConversation={readOnly ? undefined : startConversation} renderDecorations={(block) => page ? <><PageChangeTargets quiet changes={changes} target={{ kind: 'block', pageId: page.id, blockId: block.id }} sourceLabel={sourceLabel} {...changeHandlers} onOpenSource={openChangeSource} loading={readOnly} error={pageState.error} /></> : null} addEntries={addEntries} slotAddEntries={slotAddEntries} readOnly={readOnly} />
  </DocumentShell>;
}

export default SpaceView;
