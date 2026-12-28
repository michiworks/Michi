/**
 * What a note on a page a Bot made adds to its row (docs/features/bots.md,
 * E2 and E3): whether the Bot has it, what it answered, and the places it
 * changed for it.
 */
import { useState } from 'react';
import type { PageBlock, WorkEdit, WorkState } from 'michi-shared';
import MarkdownContent from '../../MarkdownContent';
import { BotFace, type BotMood } from '../bots/work/BotFace';
import { WORK_STATE_WORDS, WorkGlyph } from '../bots/work/WorkGlyph';
import { ChatIcon } from '../icons';
import { TERM_PROSE_CLASS, UNTRUSTED_MARKDOWN } from '../../markdownProse';
import { isAgentNote, isDone, isMarkdownNote, noteText } from './noteModel';
import type { NoteStanding, PageBot } from './pageBot';
import type { EditVersions } from './useEditPreview';
import { VersionMark, VersionPicker, versionWords } from './VersionPicker';

type Held = WorkState | 'sent' | 'answered';
const MOODS: Partial<Record<Held, BotMood>> = { working: 'working', needs_you: 'needs', failed: 'failed', stopped: 'asleep' };

/** The Bot's face, with its task's own mark where that says more than that it has the note. */
export function BotHolds({ bot, state, size = 18 }: { bot: PageBot; state: Held; size?: number }) {
  return (
    <>
      <BotFace seed={bot.seed} hue={bot.hue} builtin={bot.builtin} size={size} mood={MOODS[state] ?? 'idle'} />
      {state in MOODS && <WorkGlyph state={state as WorkState} />}
      {state === 'answered' && <ChatIcon size="sm" />}
    </>
  );
}

export const heldWords = (bot: PageBot, state: Held): string => (state in MOODS ? `${bot.name}: ${WORK_STATE_WORDS[state as WorkState]}`
  : `${bot.name} ${state === 'answered' ? 'answered' : 'has it'}`);

/** The state of the last of these notes the Bot has. */
export function heldState(bot: PageBot | null, notes: readonly PageBlock[]): Held | null {
  let last: NoteStanding | undefined;
  for (const note of notes) { const at = bot?.standing.get(note.id); if (at && 'state' in at) last = at; }
  if (!last || !('state' in last)) return null;
  // What it said is its answer once it does no more about it.
  return last.reply && !(last.state in MOODS) ? 'answered' : last.state;
}

/** Under the person's own note: what the Bot answered; while it is open, that the Bot has it, or it can still be said to it. */
export function NoteStandingRow({ bot, note, readOnly }: { bot: PageBot; note: PageBlock; readOnly: boolean }) {
  const at = bot.standing.get(note.id);
  if (at && 'state' in at && at.reply) {
    return (
      <div className="pv-reply">
        <BotFace seed={bot.seed} hue={bot.hue} builtin={bot.builtin} size={16} />
        <span className="sr-only">{bot.name}</span>
        <MarkdownContent text={at.reply} className={`${TERM_PROSE_CLASS} pv-note__text`} features={UNTRUSTED_MARKDOWN} />
      </div>
    );
  }
  if (isDone(note) || isAgentNote(note) || !isMarkdownNote(note)) return null;
  if (at && 'state' in at) return <span className="pv-heard"><BotHolds bot={bot} state={at.state} size={16} /><span className="sr-only">{heldWords(bot, at.state)}</span></span>;
  if (readOnly) return null;
  return (
    <span className="pv-heard">
      {at && <span role="alert" className="pv-heard__failed">{at.failed}</span>}
      <button type="button" className="pv-repin" onClick={() => { void bot.comment(note.id); }}>{at ? 'Send again' : `Send to ${bot.name}`}</button>
    </span>
  );
}

/** In the Notes list: the mark of each place changed for a note, which opens its versions. */
export function NoteEdits({ note, edits, versions }: { note: PageBlock; edits: readonly WorkEdit[]; versions: EditVersions }) {
  const [open, setOpen] = useState<string | null>(null);
  const shown = edits.find((edit) => edit.id === open);
  return (
    <>
      <span className="pv-marks">
        {edits.map((edit) => (
          <button key={edit.id} type="button" className="pv-mark" aria-expanded={open === edit.id} aria-label={versionWords(edit)}
            onClick={() => setOpen(open === edit.id ? null : edit.id)}><VersionMark edit={edit} /></button>
        ))}
      </span>
      {shown && <VersionPicker key={shown.id} edit={shown} label={noteText(note)} versions={versions} />}
    </>
  );
}
