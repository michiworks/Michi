import { useCallback, useLayoutEffect, useRef, type DragEvent, type ReactNode, type Ref, type RefAttributes, type RefObject } from 'react';
import type { BotProfile } from 'michi-shared';
import { usePhoneLayout } from '../../../../hooks/usePhoneLayout';
import type { AttachmentRef } from '../../../../lib/composerAttachments';
import type { BotMachine } from '../../../../state/bots/botMachines';
import { expandMentions, type MentionRecord } from '../../../../lib/mentions';
import { useUnsent } from '../../../../state/unsent';
import LazyMentionEditor from '../../../LazyMentionEditor';
import type { MentionEditorHandle } from '../../../MentionEditor';
import { Button } from '../../../ui/controls';
import { HoverTip } from '../../../ui/Popover';
import { BaselineCloud } from '../../../WorkspaceLocation';
import UploadProgressBar from '../../../UploadProgressBar';
import { ComposerShell, type ComposerShellHandle, type ComposerShellProps } from '../../ComposerShell';
import { PlusIcon } from '../../icons';
import { PaneComposerActions } from '../../PaneComposerActions';
import { PendingAttachmentRow } from '../../PaneComposerPreBlocks';
import { composerGlyphPx } from '../../PaneComposerToolbarLeft';
import { useComposerAttachments } from '../../useComposerAttachments';
import { isFileDrag, useFileDropZone } from '../../useFileDropZone';
import { BotFace } from './BotFace';
import { BOT_DRAFT } from './taskTalk';
import './botComposer.css';

export interface BotMessage { text: string; attachments: AttachmentRef[] }

export interface BotComposerProps extends Pick<ComposerShellProps, 'position' | 'contentMaxWidth' | 'recededSurface' | 'onKeyboardLift'> {
  /** Also names the composer: "Message Travel". */
  placeholder: string;
  /** The last message is on its way: typing goes on, sending waits. */
  busy?: boolean;
  /** False, or a rejection, puts the message back in the field. */
  onSend: (message: BotMessage) => void | boolean | Promise<void | boolean>;
  /** Where dropped and pasted files are kept. Without one it takes none. */
  workspace?: { id: string; cwd?: string; backendConnectionId?: string } | null;
  /** The conversation the unsent words and files stay with when this closes. */
  nodeId?: string;
  /** Who is spoken to, when there is more than one to choose. */
  to?: { bots: readonly BotProfile[]; value: string; onPick: (botId: string) => void };
  /** In a pane, which measures the composer through it (paneComposer.ts). */
  shellRef?: Ref<ComposerShellHandle>;
  /** Floats above the composer. */
  over?: ReactNode;
  /** Send is Stop while this is given and nothing is typed. */
  onStop?: () => void;
  /** Files dropped on the pane around it come here. */
  dropRef?: RefObject<((files: File[]) => void) | null>;
}

/** In a composer's place while the Bot's machine is offline. What was typed waits in the one it stands for. */
export function OfflineComposer({ machine: { name, connecting, reconnect }, shell }: {
  machine: BotMachine;
  shell?: Parameters<typeof BotComposerFrame>[0]['shell'];
}) {
  const label = `${name} is offline`;
  return (
    <BotComposerFrame label={label} shell={shell ?? { position: 'static' }} offline
      field={<p className="bot-composer__offline" role="status"><BaselineCloud /><span>{label}</span></p>}
      actions={<Button size="sm" variant="ghost" busy={connecting} busyLabel="Connecting…" onClick={reconnect}>Reconnect</Button>} />
  );
}

interface Draft { value: string; mentions: MentionRecord[] }
const EMPTY: Draft = { value: '', mentions: [] };
const NO_ARTIFACTS: never[] = [];

/**
 * How a Bot's composer is laid out: one line, words and send. What it holds
 * is its owner's: BotComposer's here, the pane's in a conversation (TPane
 * `composer`).
 */
export function BotComposerFrame({ label, shell, field, actions, faces, over, offline, onAttach }: {
  label: string;
  shell: Omit<ComposerShellProps, 'input' | 'toolbarLeft' | 'toolbarRight'> & RefAttributes<ComposerShellHandle>;
  field: ReactNode;
  actions: ReactNode;
  faces?: ReactNode;
  /** Floats above it: laid out from the shell's edge, so it follows the composer as it grows or a keyboard lifts it. */
  over?: ReactNode;
  /** Nothing can be typed: no prompt. */
  offline?: boolean;
  /** Where files are taken; only a phone, which can neither drop nor paste one, has a button for it. */
  onAttach?: () => void;
}) {
  const phone = usePhoneLayout();
  const attach = phone && !!onAttach;
  return (
    <div className="bot-composer" role="group" aria-label={label} data-attach={attach || undefined} data-offline={offline || undefined}>
      <ComposerShell
        {...shell}
        preBlocks={<>{phone && faces}{shell.preBlocks}</>}
        input={(
          <>
            {attach && (
              <button type="button" className="t-toolbar-chip composer-attach bot-composer__attach" aria-label="Attach file" onClick={onAttach}>
                <PlusIcon size={composerGlyphPx('attach', phone)} />
              </button>
            )}
            {field}
          </>
        )}
        toolbarRight={<>{over}{!phone && faces}{actions}</>}
      />
    </div>
  );
}

/**
 * The one line under a Bot's conversation or a task: words and send. It has no
 * model, permissions or toolbar (they are the Bot's own settings); files are
 * dropped or pasted, and only a phone, which can do neither, has a + for them.
 */
export function BotComposer({ placeholder, busy = false, onSend, workspace, nodeId, to, shellRef, over, onStop, dropRef, ...shellProps }: BotComposerProps) {
  const phone = usePhoneLayout();
  const shell = useRef<ComposerShellHandle>(null);
  const setShell = useCallback((handle: ComposerShellHandle | null) => {
    shell.current = handle;
    if (typeof shellRef === 'function') shellRef(handle);
    else if (shellRef) shellRef.current = handle;
  }, [shellRef]);
  const editor = useRef<MentionEditorHandle>(null);
  const [draft, setDraft] = useUnsent<Draft>(nodeId, BOT_DRAFT, () => EMPTY);
  const files = useComposerAttachments(workspace, { restricted: !workspace, nodeId });
  const drop = useFileDropZone({ enabled: !!workspace, stopPropagation: true });
  const empty = !draft.value.trim() && files.pending.length === 0;
  const held = busy || empty || !!files.uploadProgress;
  const stops = !!onStop && empty;

  const { attachFiles } = files;
  useLayoutEffect(() => {
    if (!dropRef) return;
    dropRef.current = (dropped) => { void attachFiles(dropped); };
    return () => { dropRef.current = null; };
  }, [dropRef, attachFiles]);

  const send = async () => {
    if (held) return;
    const sent = { draft, files: files.pending };
    shell.current?.settle();
    setDraft(EMPTY);
    files.setPending([]);
    if (!phone) editor.current?.focus();
    const taken = await Promise.resolve()
      .then(() => onSend({
        text: expandMentions(draft.value, draft.mentions).trim(),
        attachments: sent.files.map(({ name, absPath, relPath }) => ({ name, absPath, relPath })),
      }))
      .catch(() => false);
    if (taken !== false) return;
    // Words typed meanwhile stay, under the message that did not go.
    setDraft((now) => (now.value ? {
      value: `${sent.draft.value}\n${now.value}`,
      mentions: [...sent.draft.mentions, ...now.mentions.map((mention) => ({
        ...mention, start: mention.start + sent.draft.value.length + 1, end: mention.end + sent.draft.value.length + 1,
      }))],
    } : sent.draft));
    files.setPending((now) => [...sent.files, ...now]);
  };

  const onDrop = (event: DragEvent) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    drop.endDrag();
    void files.attachFiles(Array.from(event.dataTransfer.files));
  };

  const faces = to && to.bots.length > 1 && (
    <div role="group" aria-label="Speak to" className="bot-composer__to">
      {to.bots.map((bot) => (
        <HoverTip key={bot.id} label={bot.name}>
          <button type="button" aria-label={bot.name} aria-pressed={bot.id === to.value} onClick={() => to.onPick(bot.id)}>
            <span className="bot-composer__face"><BotFace seed={bot.seed} hue={bot.hue} builtin={bot.builtin} size={22} /></span>
          </button>
        </HoverTip>
      ))}
    </div>
  );

  return (
    <BotComposerFrame
      label={placeholder}
      faces={faces}
      over={over}
      onAttach={workspace ? () => void files.pickFiles() : undefined}
      shell={{
        position: 'static',
        ...shellProps,
        ref: setShell,
        dragHover: drop.visible,
        onDragEnter: drop.onDragEnter,
        onDragOver: drop.onDragOver,
        onDragLeave: drop.onDragLeave,
        onDrop,
        preBlocks: (
          <>
            <UploadProgressBar progress={files.uploadProgress} />
            <PendingAttachmentRow items={files.pending} workspaceId={workspace?.id} onRemove={files.removePending} />
          </>
        ),
      }}
      field={(
        <LazyMentionEditor
          ref={editor}
          value={draft.value}
          mentions={draft.mentions}
          onChange={setDraft}
          className="hide-sb"
          // Words put back from outside do not tell the editor it has any.
          placeholder={draft.value ? undefined : placeholder}
          artifacts={NO_ARTIFACTS}
          currentNodeId={nodeId ?? '__bot__'}
          enableSlash={false}
          onSubmit={() => void send()}
          onPaste={(event) => { void files.handlePaste(event as unknown as React.ClipboardEvent); }}
        />
      )}
      actions={(
        <PaneComposerActions draftHasText={false} sendMode={stops ? 'stop' : 'send'} streaming={stops} sendDisabled={held}
          onBranch={() => {}} onStop={() => onStop?.()} onSend={() => void send()} />
      )}
    />
  );
}
