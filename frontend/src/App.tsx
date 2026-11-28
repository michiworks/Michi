import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Toaster } from 'sonner';
import TerminalShell from './components/terminal/TerminalShell';
import { TOPBAR_HEIGHT } from './components/terminal/Topbar';
import { phoneToastClearance } from './components/toastPlacement';
import { usePhoneLayout } from './hooks/usePhoneLayout';
import { MichiLinkScope } from './components/terminal/assistant/AssistantLinks';
import ApiKeyGate from './components/ApiKeyGate';
import FirstRunSetup from './components/FirstRunSetup';
import { ConfirmDialogHost } from './components/ui/ConfirmDialog';
import { LandingPage } from './components/LandingPage';
import { AuthSessionContext, authClient, fetchAuthConfig } from './services/auth';
import DigestPromptDialog from './components/DigestPromptDialog';
import type { ExportPanelState } from './components/ExportPanel';
import { ChatProvider, useChatActions, useChatStore, useChatNodesSnapshot, activeTreeRootNodeId, chatLabel } from './state/chatStore';
import { PrefsProvider, usePrefs } from './state/prefs';
import { AgentDomainProvider } from './state/agentDomain';
import { RunsDomainProvider } from './state/runsDomain';
import { WorkflowDomainProvider, type EndedBackgroundSubagentsOfWorkspace } from './state/workflowDomain';
import { WorkflowScriptProviders } from './components/terminal/workflows/WorkflowScriptProviders';
import { useHoldBackgroundSubagentFeeds } from './state/runningWork';
import { DARK_PALETTES } from './components/terminal/tokens';
import {
  runTranscript,
  runSelectionTranscript,
  saveMarkdown,
  defaultExportFilename,
} from './lib/exportWorkspace';
import { exportPanelEvent, leaveOverlaysEvent, type ExportPanelRequest } from './state/appEvents';
import { visibleDigestMarkdown } from './state/digest';
import { startupMarkOnce } from './services/startupTrace';
import AppErrorBoundary from './components/AppErrorBoundary';
import { MotionRoot } from './motion/MotionRoot';
import './index.css';

const ExportPanel = React.lazy(() => import('./components/ExportPanel'));

function exportTitleForThread(
  project: NonNullable<ReturnType<typeof useChatStore>['activeProject']>,
  nodes: ReturnType<typeof useChatNodesSnapshot>,
  treeId?: string,
) {
  const tree = treeId
    ? project.trees.find((candidate) => candidate.id === treeId)
    : project.trees.find((candidate) => candidate.id === project.activeTreeId);
  const rootNode = tree ? nodes[tree.rootNodeId] : undefined;
  const threadTitle = tree?.name?.trim() || rootNode?.title?.trim() || chatLabel(rootNode);
  return threadTitle ? `${project.name} / ${threadTitle}` : project.name;
}

function DigestPromptListener() {
  const { createDigest, openPane } = useChatStore();
  const [pending, setPending] = useState<{ projectId: string; sourceIds: string[] } | null>(null);
  useEffect(() => {
    const handler = (e: Event) => {
      const { projectId, sourceIds } = (e as CustomEvent).detail;
      setPending({ projectId, sourceIds });
    };
    window.addEventListener('michi:digest-prompt', handler);
    return () => window.removeEventListener('michi:digest-prompt', handler);
  }, []);
  return (
    <DigestPromptDialog
      open={!!pending}
      onCancel={() => setPending(null)}
      onConfirm={(cp) => {
        if (!pending) return;
        const { projectId, sourceIds } = pending;
        setPending(null);
        void createDigest(projectId, sourceIds, cp || undefined).then((id) => openPane(id)).catch(() => {});
      }}
    />
  );
}

function ExportPanelManager() {
  const { activeProject, projects, selection } = useChatStore();
  const { ensureCompleteHistory } = useChatActions();
  const nodesSnapshot = useChatNodesSnapshot();
  const [exportState, setExportState] = useState<ExportPanelState>({ kind: 'idle' });
  const [open, setOpen] = useState(false);
  const activeProjectRef = React.useRef(activeProject);
  const projectsRef = React.useRef(projects);
  const nodesRef = React.useRef(nodesSnapshot);
  const selectionRef = React.useRef(selection);
  const exportRequestRef = React.useRef(0);

  activeProjectRef.current = activeProject;
  projectsRef.current = projects;
  nodesRef.current = nodesSnapshot;
  selectionRef.current = selection;

  const close = React.useCallback(() => { exportRequestRef.current += 1; setOpen(false); }, []);
  // A notification's click opens its target, which the panel would cover.
  useEffect(() => leaveOverlaysEvent.subscribe(close), [close]);

  const save = React.useCallback(() => {
    if (exportState.kind !== 'done') return;
    void saveMarkdown(exportState.suggestedFilename, exportState.markdown);
  }, [exportState]);

  useEffect(() => {
    const onExport = async (detail: ExportPanelRequest) => {
      const request = ++exportRequestRef.current;
      setOpen(true);
      setExportState({ kind: 'idle' });

      const projectId =
        detail?.projectId
        ?? (detail?.digestNodeId ? nodesRef.current[detail.digestNodeId]?.projectId : undefined);
      const project = projectId
        ? projectsRef.current.find((candidate) => candidate.id === projectId && !candidate.deletedAt) ?? null
        : activeProjectRef.current;
      if (!project) return;

      // Direct-export path: caller already has the markdown (e.g. the Digest
      // page exporting the currently visible digest). Surface the content
      // immediately.
      if (detail?.digestNodeId) {
        const digestNode = nodesRef.current[detail.digestNodeId];
        const markdown = visibleDigestMarkdown(digestNode?.digest?.content ?? '');
        if (!markdown) {
          setExportState({
            kind: 'error',
            projectName: project.name,
            exportTitle: exportTitleForThread(project, nodesRef.current),
            error: 'Digest is empty.',
          });
          return;
        }
        const title = digestNode?.title || project.name;
        setExportState({
          kind: 'done',
          projectName: project.name,
          exportTitle: `${project.name} / ${title}`,
          markdown,
          suggestedFilename: defaultExportFilename(title),
        });
        return;
      }

      const rootId = detail?.treeId
        ? project.trees.find((tree) => tree.id === detail.treeId)?.rootNodeId
        : activeTreeRootNodeId(project) ?? project.chatIds[0];
      if (!rootId) return;

      const selectedIds =
        detail?.nodeIds
        ?? (!detail?.treeId && selectionRef.current.size >= 2
          ? Array.from(selectionRef.current)
          : undefined);

      const exportTitle = exportTitleForThread(project, nodesRef.current, detail?.treeId);

      try {
        setExportState({ kind: 'loading', projectName: project.name, exportTitle });
        const completeNodes = await ensureCompleteHistory(selectedIds ?? project.chatIds);
        if (request !== exportRequestRef.current) return;
        const { markdown, suggestedFilename } = selectedIds && selectedIds.length > 0
          ? runSelectionTranscript(project, rootId, completeNodes, selectedIds)
          : runTranscript(project, rootId, completeNodes);
        setExportState({
          kind: 'done',
          projectName: project.name,
          exportTitle,
          markdown,
          suggestedFilename,
        });
      } catch (err) {
        if (request !== exportRequestRef.current) return;
        setExportState({
          kind: 'error',
          projectName: project.name,
          exportTitle,
          error: (err as Error).message,
        });
      }
    };

    const unsubscribe = exportPanelEvent.subscribe((detail) => { void onExport(detail); });
    return () => {
      exportRequestRef.current += 1;
      unsubscribe();
    };
  }, [ensureCompleteHistory]);

  return (
    <React.Suspense fallback={null}>
      <ExportPanel
        open={open}
        state={exportState}
        onClose={close}
        onSave={save}
      />
    </React.Suspense>
  );
}

/** A phone toast's foot: 12px above the safe area, or above a docked Composer (--app-toast-clear, which AppToaster keeps). */
const PHONE_TOAST_BOTTOM = 'calc(max(env(safe-area-inset-bottom, 0px), var(--app-toast-clear, 0px)) + 12px)';

/** Theme-aware toast container. Reads prefs to sync sonner's theme with the app. */
function AppToaster() {
  const { prefs } = usePrefs();
  const isDark = DARK_PALETTES.has(prefs.terminalPalette);
  const phone = usePhoneLayout();
  const host = useRef<HTMLDivElement>(null);
  // A phone toast stands clear of a docked Composer. Measured as a toast is
  // added: the observer runs after sonner inserts it and before that frame
  // is painted.
  useEffect(() => {
    const node = host.current;
    if (!phone || !node) return;
    const place = () => node.style.setProperty('--app-toast-clear', `${phoneToastClearance()}px`);
    const observer = new MutationObserver(place);
    observer.observe(node, { childList: true, subtree: true });
    window.addEventListener('resize', place);
    place();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      node.style.removeProperty('--app-toast-clear');
    };
  }, [phone]);
  // Desktop: top-right, docked to the window's right edge just below the
  // topbar's icon cluster (index.css shapes it as a tab that slides in from
  // the right), so a toast never covers the Composer the user is typing in.
  // Phones: at the bottom, in thumb reach of Undo (owner, 2026-11-23).
  const offset = phone ? { bottom: PHONE_TOAST_BOTTOM } : { top: TOPBAR_HEIGHT + 6, right: 0 };
  return (
    <div ref={host} className="app-toaster-host">
      <Toaster
        position={phone ? 'bottom-center' : 'top-right'}
        theme={isDark ? 'dark' : 'light'}
        richColors
        offset={offset}
        mobileOffset={offset}
      />
    </div>
  );
}

function ShellSwitcher() {
  return <TerminalShell />;
}

function StartupInteractiveMark({ surface }: { surface: string }) {
  useEffect(() => {
    startupMarkOnce('app_interactive', { surface });
  }, [surface]);
  return null;
}

/**
 * Probe `/api/auth-config` once on mount, then drive a 3-state machine:
 *
 *   - 'loading'        : initial probe in flight; render nothing
 *   - 'no-auth'        : backend doesn't require auth (dev / Electron) →
 *                        render shell unconditionally, like before
 *   - 'unauthenticated': backend requires auth + no session → landing page
 *   - 'authenticated'  : backend requires auth + valid session → shell
 *
 * The session check uses better-auth's useSession hook so it's reactive
 * to sign-in / sign-out happening elsewhere in the tab.
 */
export function AuthGate({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<'loading' | 'no-auth' | 'gated'>('loading');

  useEffect(() => {
    let cancelled = false;
    void fetchAuthConfig().then((config) => {
      if (cancelled) return;
      setState(config.requireAuth ? 'gated' : 'no-auth');
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (state === 'loading') return null;

  // No-auth path: identical pre-auth behavior. No userId needed (Electron / dev).
  if (state === 'no-auth') {
    return (
      <ChatProvider>
        <StartupInteractiveMark surface="shell" />
        {children}
      </ChatProvider>
    );
  }

  return <AuthenticatedShell>{children}</AuthenticatedShell>;
}

function AuthenticatedShell({ children }: { children: React.ReactNode }) {
  // Local backends do not expose /api/auth/*; only subscribe after the probe.
  const session = authClient.useSession();

  // Gated path: while better-auth is still hydrating its initial session
  // request, render nothing rather than flashing the landing page.
  if (session.isPending) return null;

  if (!session.data?.user) {
    return (
      <>
        <StartupInteractiveMark surface="landing" />
        <LandingPage />
      </>
    );
  }
  const userId = session.data.user.id;
  return (
    <AuthSessionContext.Provider value={session.data}>
      <ChatProvider key={userId} userId={userId}>
        <StartupInteractiveMark surface="shell" />
        {children}
      </ChatProvider>
    </AuthSessionContext.Provider>
  );
}

/**
 * The workflow domain, with a workspace feed's ended background subagents
 * applied to the chat node they belong to (no turn, no focus change).
 */
function ChatWorkflowDomainProvider({ children }: { children: React.ReactNode }) {
  const { dispatch } = useChatActions();
  const onBackgroundSubagentsEnded = useCallback((ended: EndedBackgroundSubagentsOfWorkspace) => {
    dispatch({ type: 'background-subagents-ended', nodeId: ended.nodeId, workspaceId: ended.workspaceId, subagents: ended.subagents });
  }, [dispatch]);
  return (
    <WorkflowDomainProvider onBackgroundSubagentsEnded={onBackgroundSubagentsEnded}>
      <BackgroundSubagentFeeds />
      <WorkflowScriptProviders>{children}</WorkflowScriptProviders>
    </WorkflowDomainProvider>
  );
}

/** Keeps the feeds of workspaces with pending background agents live (useHoldBackgroundSubagentFeeds). */
function BackgroundSubagentFeeds() {
  useHoldBackgroundSubagentFeeds();
  return null;
}

function App() {
  return (
    <PrefsProvider>
      <MotionRoot>
      <AppToaster />
      <AppErrorBoundary>
        <AuthGate>
          <AgentDomainProvider>
            <RunsDomainProvider>
            <ChatWorkflowDomainProvider>
            <MichiLinkScope>
            <ShellSwitcher />
            <FirstRunSetup />
            <ApiKeyGate />
            <DigestPromptListener />
            <ExportPanelManager />
            <ConfirmDialogHost />
            </MichiLinkScope>
            </ChatWorkflowDomainProvider>
            </RunsDomainProvider>
          </AgentDomainProvider>
        </AuthGate>
      </AppErrorBoundary>
      </MotionRoot>
    </PrefsProvider>
  );
}

export default App;
