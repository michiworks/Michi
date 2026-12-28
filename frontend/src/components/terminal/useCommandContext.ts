import { useMemo } from 'react';
import { toast } from 'sonner';
import type { useChatStore } from '../../state/chatStore';
import type { ChatNodeState } from '../../state/chatTypes';
import { selectionActionState } from '../../lib/treeContextMenu';
import { startNewCompanionConversation, type CommandContext, type CompanionCommands, type PageId } from '../../state/commands';
import { usePrefs } from '../../state/prefs';
import { isSystemWorkspace } from '../../state/assistant/systemWorkspace';
import { adoptCompanionSnapshot, useCompanion, useCompanionAssistant } from '../../state/companion/companionStore';
import { openCompanionPanel } from '../../state/companion/companionPanel';
import { useCompanionName } from '../../state/companion/companionName';
import { CompanionApiError, checkCompanionNow, patchCompanionSettings } from '../../services/api/companion';
import { OPEN_SETTINGS_SECTION_EVENT } from './scheduled/metaAgent/metaAgentNav';
import { requestAllTasks } from '../../state/pages/allTasksNav';
import { exportPanelEvent } from '../../state/appEvents';
import { setTemporaryChatDraft } from '../../state/temporaryChatDraft';
import { openTerminal } from './openTerminal';

type CommandSource = Pick<ReturnType<typeof useChatStore>,
  'activeProject' | 'selection' | 'clearSelection' | 'openPane' | 'createMergedChat' |
  'archiveTree' | 'selectProject' | 'revealNode' |
  'focusedPane' | 'cancelStream' | 'openTerminalPane'>;

/** The palette and shortcuts share actions and availability; read nodes at invocation time. */
export function useCommandContext(
  activePage: PageId, setPage: (page: PageId) => void, onClose: () => void,
  source: CommandSource, readNode: (id: string) => ChatNodeState | undefined,
): () => CommandContext {
  const {
    activeProject,
    selection,
    clearSelection,
    openPane,
    createMergedChat,
    archiveTree,
    selectProject,
    revealNode,
    focusedPane,
    cancelStream,
    openTerminalPane,
  } = source;
  const botModeEnabled = usePrefs().prefs.enableBotMode === true;
  const companionState = useCompanion();
  const assistant = useCompanionAssistant();
  // The agent's rows (DESIGN-v2 §1.2). Chat needs only the conversation, not
  // the Companion's state: a backend without an assistant has none. Check-ins
  // act on that state, so they show once it has loaded.
  const name = useCompanionName();
  const snapshotLoaded = companionState.availability === 'available' && !!companionState.snapshot;
  const companionPaused = companionState.snapshot?.settings.paused ?? false;
  const conversationNodeId = assistant.info?.nodeId ?? companionState.snapshot?.conversation?.nodeId;
  const companion = useMemo<CompanionCommands | undefined>(() => (assistant.status === 'unsupported' ? undefined : {
    name,
    ask: () => { onClose(); openCompanionPanel({ tab: 'chat', focusComposer: true }); },
    today: () => { onClose(); openCompanionPanel({ tab: 'today' }); },
    newConversation: () => {
      onClose();
      startNewCompanionConversation(conversationNodeId).catch((error: unknown) => {
        toast.error(`Couldn’t start a new conversation: ${error instanceof Error ? error.message : 'unknown error'}`);
      });
    },
    settings: () => {
      onClose();
      window.dispatchEvent(new CustomEvent(OPEN_SETTINGS_SECTION_EVENT, { detail: { section: 'companion' } }));
    },
    ...(snapshotLoaded ? { checkIns: {
      checkNow: () => {
        onClose();
        checkCompanionNow().then(() => { toast(`${name}: checking now`); }, (error: unknown) => {
          toast.error(error instanceof CompanionApiError && error.code === 'not_owner'
            ? 'Another Michi window is doing the checking'
            : `Couldn’t check now: ${error instanceof Error ? error.message : 'unknown error'}`);
        });
      },
      paused: companionPaused,
      togglePause: () => {
        onClose();
        patchCompanionSettings({ paused: !companionPaused }).then((snapshot) => {
          adoptCompanionSnapshot(snapshot);
          toast(snapshot.settings.paused ? `${name} is off` : `${name} is on`);
        }, (error: unknown) => { toast.error(`Couldn’t turn ${name} ${companionPaused ? 'on' : 'off'}: ${error instanceof Error ? error.message : 'unknown error'}`); });
      },
    } } : {}),
  }), [assistant.status, snapshotLoaded, companionPaused, conversationNodeId, name, onClose]);

  const threadProject = isSystemWorkspace(activeProject) ? null : activeProject;
  return () => {
    const nodesSnapshot: Record<string, ChatNodeState> = {};
    for (const id of selection) {
      const node = readNode(id);
      if (node) nodesSnapshot[id] = node;
    }
    return {
      activePage,
      focusedChat: activePage === 'dashboard' && focusedPane ? readNode(focusedPane) : undefined,
      cancelStream,
      selection,
      allChats: [],
      workspaces: [],
      switchWorkspace: selectProject,
      switchProject: selectProject,
      hasActiveProject: !!activeProject,
      setPage: (p) => { setPage(p); onClose(); },
      canMergeSelection: !!activeProject && selectionActionState({ ids: Array.from(selection), project: activeProject, nodes: nodesSnapshot }).canWeave,
      fanoutFromSelection: () => {
        if (selection.size < 2) return;
        void createMergedChat(Array.from(selection)).then((nodeId) => {
          openPane(nodeId);
          clearSelection();
          setPage('dashboard');
          onClose();
        }).catch(() => {});
      },
      botModeEnabled,
      exportSelection: () => {
        exportPanelEvent.dispatch({});
        onClose();
      },
      clearSelection: () => { clearSelection(); onClose(); },
      openChat: (id) => {
        revealNode(id);
        onClose();
      },
      createThread: () => { setPage('home'); onClose(); },
      createTemporaryChat: () => { setTemporaryChatDraft(true); setPage('home'); onClose(); },
      openTerminal: threadProject ? () => { onClose(); openTerminal(openTerminalPane); } : undefined,
      archiveTree: (treeId) => { archiveTree(treeId); onClose(); },
      activeTreeId: threadProject?.activeTreeId ?? null,
      openAllTasks: () => { requestAllTasks(); onClose(); },
      companion,
    };
  };
}
