import { WorkspaceChipName } from '../../WorkspaceChipName';
import React from 'react';
import { AnimatePresence } from 'motion/react';
import { BranchIcon, ChatIcon, ChevronDownIcon, CloseIcon, FolderIcon } from '../../icons';
import { useChatProjects } from '../../../../state/chatStore';
import { isSystemWorkspace } from '../../../../state/assistant/systemWorkspace';
import { backendConnectionIdForWorkspace, workspaceBackendApiBase } from '../../../../config/backendConnections';
import { usePhoneLayout } from '../../../../hooks/usePhoneLayout';
import { usePrefsContext } from '../../../../state/prefs';
import { DictationButton, useDictationControls, useFocusWithin } from '../../composerDictation';
import {
  closeNewChatSheet,
  requestSpaceConversation,
  setNewChatSheetWorkspace,
  type NewChatSheetState,
  type SpaceConversationScope,
} from '../../../../state/spaceConversations/store';
import { ActionMenu } from '../../../ui/ActionMenu';
import { Button } from '../../../ui/controls';
import { ComposerShell } from '../../ComposerShell';
import { escapeTakenBefore } from '../../../composerEscape';
import { isImeComposing } from '../../../../lib/ime';
import type { MentionEditorHandle } from '../../../MentionEditor';
import LazyMentionEditor from '../../../LazyMentionEditor';
import type { MentionRecord } from '../../../../lib/mentions';
import './conversation.css';

const NONE: never[] = [];

/**
 * The sheet "Start a task in [workspace]": one message starts an ordinary
 * conversation on the user's global settings.
 */
export function NewChatSheet({ sheet, scope }: { sheet: NewChatSheetState; scope: SpaceConversationScope }) {
  const { projects, activeProjectId, agentStatus } = useChatProjects();
  const workspaces = React.useMemo(() => projects.filter((project) =>
    backendConnectionIdForWorkspace(project.id) === scope.backendConnectionId
    && !project.archivedAt && !project.deletedAt && !isSystemWorkspace(project)), [projects, scope.backendConnectionId]);
  const chosen = workspaces.find((workspace) => workspace.id === sheet.workspaceId)
    ?? workspaces.find((workspace) => workspace.id === activeProjectId)
    ?? workspaces[0]
    ?? null;
  const label = chosen?.name ?? 'No workspace';
  const [draft, setDraftState] = React.useState<{ value: string; mentions: MentionRecord[] }>({ value: sheet.text, mentions: [] });
  // Read at send time: a dictation's final lands and sends in one tick, before a render.
  const draftRef = React.useRef(draft);
  const setDraft = React.useCallback((next: { value: string; mentions: MentionRecord[] }) => {
    draftRef.current = next;
    setDraftState(next);
  }, []);
  const [menuAnchor, setMenuAnchor] = React.useState<HTMLButtonElement | null>(null);
  const editorRef = React.useRef<MentionEditorHandle>(null);
  const sectionRef = React.useRef<HTMLElement>(null);
  const seededSeq = React.useRef(sheet.seq);

  React.useEffect(() => {
    if (seededSeq.current === sheet.seq) return;
    seededSeq.current = sheet.seq;
    setDraft({ value: sheet.text, mentions: [] });
  }, [setDraft, sheet.seq, sheet.text]);

  React.useEffect(() => {
    // A next step far down the page opens the sheet at the page's top.
    sectionRef.current?.scrollIntoView?.({ block: 'nearest' });
    let tries = 0;
    let timer = 0;
    const attempt = () => {
      if (editorRef.current) { editorRef.current.focus(); return; }
      if (tries++ < 60) timer = window.setTimeout(attempt, 50);
    };
    attempt();
    return () => window.clearTimeout(timer);
  }, [sheet.seq]);

  // Closing gives focus back to what opened the sheet, which stays (ST-10).
  const [opener] = React.useState(() => document.activeElement);
  const returnFocus = () => {
    if (opener instanceof HTMLElement && opener !== document.body && opener.isConnected) opener.focus({ preventScroll: true });
  };
  const close = () => { returnFocus(); closeNewChatSheet(); };

  const text = draft.value.trim();
  const canStart = Boolean(chosen && text && scope.pageId);
  const start = () => {
    const text = draftRef.current.value.trim();
    if (!chosen || !text || !scope.pageId) return;
    returnFocus();
    requestSpaceConversation({
      text,
      workspaceId: chosen.id,
      backendConnectionId: scope.backendConnectionId,
      startedFromPageId: scope.pageId,
    });
  };

  // Dictation as in a pane's composer; shortcuts reach it while it holds focus.
  const phone = usePhoneLayout();
  const focusWithin = useFocusWithin();
  const dictationPrefs = usePrefsContext()?.prefs;
  const dictationShortcut = dictationPrefs?.dictationShortcut;
  const dictation = useDictationControls({ base: chosen ? workspaceBackendApiBase(chosen.id) : undefined,
    focused: focusWithin.focused, editorRef, send: start, phone, shortcut: dictationShortcut, language: dictationPrefs?.dictationLanguage });

  return (
    <section
      ref={sectionRef}
      className="space-new-chat"
      aria-label="Start a task"
      onFocus={focusWithin.onFocus}
      onBlur={focusWithin.onBlur}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || isImeComposing(event) || menuAnchor || escapeTakenBefore(event.nativeEvent)) return;
        event.preventDefault();
        close();
      }}
    >
      <ComposerShell
        position="static"
        preBlocks={(
          <>
          <div className="space-new-chat__head">
            <ChatIcon aria-hidden="true" />
            <b>Start a task</b>
            <span>in</span>
            <button
              type="button"
              className="space-new-chat__ws"
              aria-haspopup="menu"
              aria-expanded={Boolean(menuAnchor)}
              aria-label={`Workspace: ${chosen?.name ?? 'none'}`}
              disabled={workspaces.length === 0}
              onClick={(event) => setMenuAnchor(menuAnchor ? null : event.currentTarget)}
            >
              <FolderIcon size="sm" aria-hidden="true" />
              <WorkspaceChipName label={label} />
              <ChevronDownIcon size="sm" aria-hidden="true" />
            </button>
            <span className="space-new-chat__spacer" />
            <button type="button" className="t-icon-btn" aria-label="Close" title="Close (Esc)" onClick={close}>
              <CloseIcon aria-hidden="true" />
            </button>
          </div>
          {dictation.notice}
          </>
        )}
        input={(
          <LazyMentionEditor
            ref={editorRef}
            value={draft.value}
            mentions={draft.mentions}
            onChange={setDraft}
            className="hide-sb space-new-chat__input"
            data-testid="space-new-chat-input"
            artifacts={NONE}
            currentNodeId="__space_new_chat__"
            enableSlash={false}
            placeholder={dictation.listening ? 'Listening…' : undefined}
            onSubmit={dictation.submitOr(start)}
          />
        )}
        toolbarLeft={(
          <span className="space-new-chat__runtime">
            <BranchIcon size="sm" aria-hidden="true" />
            {agentStatus?.label ?? 'Default runtime'} · your global settings
          </span>
        )}
        toolbarRight={(
          <>
            <span className="space-new-chat__hint">Follow the chat and replies on the chat page</span>
            {dictation.button && <DictationButton dictation={dictation.button} phone={phone} />}
            <Button variant="primary" size="sm" disabled={!canStart && !dictation.active} onClick={dictation.submitOr(start)}>Start</Button>
          </>
        )}
      />
      {workspaces.length === 0 && <p className="space-new-chat__error" role="alert">There is no workspace on this backend to start a chat in.</p>}
      <AnimatePresence>{menuAnchor && (
        <ActionMenu
          key="workspaces"
          anchor={menuAnchor}
          label="Start the chat in"
          onClose={() => setMenuAnchor(null)}
          items={workspaces.map((workspace) => ({
            id: workspace.id,
            label: workspace.name,
            icon: <FolderIcon size="sm" aria-hidden="true" />,
            onSelect: () => { setNewChatSheetWorkspace(workspace.id); editorRef.current?.focus(); },
          }))}
        />
      )}</AnimatePresence>
    </section>
  );
}
