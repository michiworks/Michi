import React from 'react';
import { AnimatePresence } from 'motion/react';
import { MEMORY_BODY_MAX_CHARS, plural, type BotMemory, type BotMemoryLine, type BotProfile } from 'michi-shared';
import { usePhoneLayout } from '../../../../hooks/usePhoneLayout';
import { isImeComposing } from '../../../../lib/ime';
import { isMemoryNotFound, isMemoryVersionConflict, updateMemory } from '../../../../services/api/memories';
import { forgetLine, markMemorySeen, memorySeenAt, useBotMemory } from '../../../../state/bots/botMemory';
import { runSelfMutation } from '../../../../state/memory/memoryNotifications';
import { ActionMenu, type ActionMenuEntry } from '../../../ui/ActionMenu';
import { BottomSheet } from '../../../ui/BottomSheet';
import { Button } from '../../../ui/controls';
import { SkeletonList } from '../../../ui/Loading';
import { HoverTip } from '../../../ui/Popover';
import { ChatIcon, ChevronLeftIcon, ChevronRightIcon, CloseIcon, EditIcon, TrashIcon } from '../../icons';
import { BotFace } from './BotFace';
import { reasonOf } from './botWords';
import './botSurface.css';
import './botMemory.css';

/** A note being corrected. It keeps its place, and its words, when a read no longer brings it. */
interface Edit {
  line: BotMemoryLine;
  topic: string;
  draft: string;
  /** What Save replaces. */
  version: number;
  busy: boolean;
  problem: string | null;
}
type Edits = Readonly<Record<string, Edit>>;

export interface BotMemoryViewProps {
  bot: BotProfile;
  onOpenConversation: (nodeId: string) => void;
  onBack: () => void;
  onClose: () => void;
}

/** What a Bot remembers, on one page that reads as text. A sentence is a button: where it comes from, correct it, forget it. */
export function BotMemoryView({ bot, onOpenConversation, onBack, onClose }: BotMemoryViewProps) {
  const phone = usePhoneLayout();
  const { memory, failed, reload, corrected } = useBotMemory(bot.id);
  // As it was when the page opened; on the first look nothing is new.
  const [seenAt] = React.useState(() => memorySeenAt(bot.id) ?? Date.now());
  const [picked, setPicked] = React.useState<{ line: BotMemoryLine; topic: string; anchor: HTMLElement } | null>(null);
  const [edits, setEdits] = React.useState<Edits>({});
  const root = React.useRef<HTMLDivElement>(null);
  const heading = React.useRef<HTMLHeadingElement>(null);
  /** The note whose control just went away with the focus in it. */
  const left = React.useRef<string | null>(null);

  React.useEffect(() => { if (memory) markMemorySeen(bot.id); }, [bot.id, memory]);
  React.useEffect(() => {
    if (left.current === null) return;
    const id = left.current;
    left.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    const sentence = [...root.current?.querySelectorAll<HTMLElement>('[data-memory]') ?? []].find((el) => el.dataset.memory === id);
    (sentence ?? heading.current)?.focus({ preventScroll: true });
  });

  const patchEdit = (id: string, patch: Partial<Edit>) => setEdits((now) => (now[id] ? { ...now, [id]: { ...now[id], ...patch } } : now));
  const closeEdit = (id: string) => {
    left.current = id;
    setEdits(({ [id]: _closed, ...rest }) => rest);
  };
  const save = async ({ line, draft, version, busy }: Edit) => {
    const body = draft.trim();
    if (busy) return;
    if (!body) { patchEdit(line.id, { problem: 'It can’t be empty.' }); return; }
    if (body === line.text) { closeEdit(line.id); return; }
    patchEdit(line.id, { busy: true, problem: null });
    try {
      corrected(await runSelfMutation(line.id, () => updateMemory(line.id, { body, expectedVersion: version })));
      closeEdit(line.id);
    } catch (error) {
      if (isMemoryVersionConflict(error)) {
        const now = (await reload())?.topics.flatMap((topic) => topic.lines).find((entry) => entry.id === line.id);
        patchEdit(line.id, {
          busy: false, version: now?.version ?? error.currentVersion ?? version,
          problem: `It changed meanwhile${now ? `: “${now.text}”` : '.'} Save again to keep yours.`,
        });
      } else {
        patchEdit(line.id, { busy: false, problem: isMemoryNotFound(error) ? 'It was forgotten meanwhile.' : reasonOf(error, 'Couldn’t save.') });
      }
    }
  };

  const items: ActionMenuEntry[] = picked ? [
    ...(picked.line.nodeId ? [{ id: 'open', label: 'Open conversation', icon: <ChatIcon />, onSelect: () => onOpenConversation(picked.line.nodeId!) }] : []),
    {
      id: 'correct', label: 'Correct', icon: <EditIcon />,
      onSelect: () => setEdits((now) => ({
        ...now, [picked.line.id]: { line: picked.line, topic: picked.topic, draft: picked.line.text, version: picked.line.version, busy: false, problem: null },
      })),
    },
    { id: 'forget', label: 'Forget', icon: <TrashIcon />, danger: true, onSelect: () => { left.current = picked.line.id; forgetLine(picked.line); } },
  ] : [];
  const unpick = () => setPicked(null);

  return (
    <>
      {/* A phone page's Back is the shell's, and the title below says the rest. */}
      {!phone && (
        <header className="bot-mode__caption">
          <HoverTip label="Back"><button type="button" className="t-icon-btn" aria-label="Back" onClick={onBack}><ChevronLeftIcon size="lg" /></button></HoverTip>
          <span className="bot-memory__from" aria-hidden="true">Settings<ChevronRightIcon size="sm" /></span>
          <span className="bot-mode__name">Memory</span>
          <HoverTip label="Close"><button type="button" className="t-icon-btn" aria-label="Close" onClick={onClose}><CloseIcon size="lg" /></button></HoverTip>
        </header>
      )}
      <div className="bot-surface">
        <div className="bot-surface__scroll term-scrollbar">
          <div ref={root} className="bot-surface__body bot-memory">
            <div className="bot-memory__who">
              <BotFace seed={bot.seed} hue={bot.hue} builtin={bot.builtin} size={28} />
              <h1 ref={heading} tabIndex={-1} className="bot-memory__title">What {bot.name} remembers</h1>
            </div>
            {!memory && !failed && <SkeletonList label="Loading…" onRetry={() => { void reload(); }} />}
            {topicsWith(memory, edits).map((topic) => (
              <section key={topic.name} className="bot-memory__topic" aria-label={topic.name}>
                <h2 className="t-small-heading">{topic.name}</h2>
                <div className="bot-memory__lines">
                  {topic.lines.map((line) => (edits[line.id] ? (
                    <LineEditor key={line.id} edit={edits[line.id]} onDraft={(draft) => patchEdit(line.id, { draft })}
                      onSave={() => { void save(edits[line.id]); }} onCancel={() => closeEdit(line.id)} />
                  ) : (
                    <Sentence key={line.id} line={line} fresh={!line.said && line.at > seenAt} open={picked?.line.id === line.id} popup={phone ? 'dialog' : 'menu'}
                      onPick={(anchor) => setPicked((now) => (now?.line.id === line.id ? null : { line, topic: topic.name, anchor }))} />
                  )))}
                </div>
              </section>
            ))}
            {memory && <p className="bot-memory__foot">{footOf(memory)}</p>}
            {failed && (
              <div className="bot-memory__failed" role="status">
                <span>Couldn’t load {memory ? 'the latest' : 'it'}.</span>
                <Button size="sm" variant="ghost" onClick={() => { void reload(); }}>Retry</Button>
              </div>
            )}
          </div>
        </div>
      </div>
      {phone ? (
        <BottomSheet open={!!picked} onClose={unpick} aria-label={picked?.line.text}>
          {picked && <>
            <div className="ui-sheet__section"><p className="ui-sheet__body">{picked.line.text}</p></div>
            <div className="ui-sheet__group">
              {items.map((item) => (
                <button key={item.id} type="button" className="ui-sheet__action" data-danger={item.danger || undefined} onClick={() => { unpick(); item.onSelect(); }}>
                  {item.icon}{item.label}
                </button>
              ))}
            </div>
          </>}
        </BottomSheet>
      ) : (
        <AnimatePresence>
          {picked && <ActionMenu key={picked.line.id} anchor={picked.anchor} label={picked.line.text} items={items} onClose={unpick} />}
        </AnimatePresence>
      )}
    </>
  );
}

/** The topics as read, and in them each note being corrected that the read no longer brings. */
function topicsWith(memory: BotMemory | null, edits: Edits): BotMemory['topics'] {
  const topics = (memory?.topics ?? []).map((topic) => ({ ...topic, lines: [...topic.lines] }));
  const shown = new Set(topics.flatMap((topic) => topic.lines.map((line) => line.id)));
  for (const { line, topic: name } of Object.values(edits)) {
    if (shown.has(line.id)) continue;
    const topic = topics.find((entry) => entry.name === name);
    if (topic) topic.lines.push(line); else topics.push({ name, lines: [line] });
  }
  return topics;
}

const ALSO_NAMED = 8;

/** The page does not grow with the notes, so neither does this line. */
function footOf({ also, notes }: BotMemory): string {
  if (!notes) return 'Nothing yet.';
  const rest = also.length - ALSO_NAMED;
  const names = also.slice(0, ALSO_NAMED).join(', ') + (rest > 0 ? ` and ${rest} more` : '');
  return `${names ? `Also ${names}. ` : ''}From ${plural(notes, 'note')}.`;
}

/** Notes stand one after another here, so one saved without a full stop gets one. */
function asSentence(text: string): string {
  const said = text.trim();
  if (/[\p{P}]$/u.test(said)) return said;
  return said + (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u.test(said) ? '。' : '.');
}

/** A span, as a <button> cannot break across lines and the sentences would no longer run on. */
function Sentence({ line, fresh, open, popup, onPick }: {
  line: BotMemoryLine;
  /** Learned since the last look. */
  fresh: boolean;
  open: boolean;
  popup: 'menu' | 'dialog';
  onPick: (anchor: HTMLElement) => void;
}) {
  return <>
    <span role="button" tabIndex={0} className="bot-memory__line" data-memory={line.id} data-said={line.said || undefined} data-new={fresh || undefined}
      aria-haspopup={popup} aria-expanded={open}
      onClick={(event) => onPick(event.currentTarget)}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        onPick(event.currentTarget);
      }}>{asSentence(line.text)}</span>{' '}
  </>;
}

function LineEditor({ edit, onDraft, onSave, onCancel }: { edit: Edit; onDraft: (draft: string) => void; onSave: () => void; onCancel: () => void }) {
  const id = React.useId();
  const field = React.useRef<HTMLTextAreaElement>(null);
  React.useEffect(() => {
    const el = field.current;
    el?.focus();
    el?.setSelectionRange(el.value.length, el.value.length);
  }, []);
  return (
    <div className="bot-memory__edit">
      <textarea ref={field} rows={1} className="bot-field" aria-label="Correct it" value={edit.draft} maxLength={MEMORY_BODY_MAX_CHARS} readOnly={edit.busy}
        {...(edit.problem && { 'aria-invalid': true, 'aria-describedby': id })}
        onChange={(event) => onDraft(event.target.value)}
        onKeyDown={(event) => {
          if (isImeComposing(event)) return;
          if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); onSave(); }
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onCancel(); }
        }} />
      {edit.problem && <p id={id} className="bot-surface__error" role="alert">{edit.problem}</p>}
      <div className="bot-memory__buttons">
        <Button size="sm" variant="primary" busy={edit.busy} busyLabel="Saving…" onClick={onSave}>Save</Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}
