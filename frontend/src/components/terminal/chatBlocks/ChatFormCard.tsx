import { useId, useState } from 'react';
import { formFieldInitialValue } from 'michi-shared';
import type { PageBlock } from '../content/page/vendor-blocks/shared/desk-blocks';
import { blankValue, type FieldRaw } from '../content/page/vendor-blocks/src/desk/blocks/catalog/interactive/fieldValues';
import { CHAT_BLOCK_STRINGS as s } from './chatBlockLocale';
import { AnswerList, CardHead, CardRoot, QuietCard, SendFailedFoot, SubmittedMeta, WaitingFoot } from './ChatBlockCard';
import { ChatField, chatAnswerOf, fieldProblem, fieldValueText, isWideField, settledRaw, type OwnAnswer } from './ChatFields';
import { tileStyle } from './cardTiles';
import { useChatBlockAnswer, type ChatCardHost } from './useChatBlockAnswer';

/** A form block as the display catalog reads it (asRichBlock), with the id Michi gave it. */
export type ChatForm = Extract<PageBlock, { type: 'form' }>;

/**
 * A form in a chat reply: its fields under one title, and a footer that
 * sends `prompt` with the answers in the person's name; a pick may be
 * answered in the person's own words (OwnAnswer). Nothing is required
 * in a reply (the owner's decision, 2026-11-16): an empty field goes as
 * empty. A value that cannot be read is turned back beside its field, and
 * focus goes to the first. Answered, it is the answers as text.
 */
export function ChatFormCard({ form, host }: { form: ChatForm; host: ChatCardHost }) {
  const answer = useChatBlockAnswer({ block: form, ...host });
  const { fields, title } = form;
  const [raw, setRaw] = useState<FieldRaw[]>(() => fields.map(blankValue));
  const [own, setOwn] = useState<OwnAnswer[]>(() => fields.map(() => null));
  const [errors, setErrors] = useState<ReadonlyMap<number, string>>(() => new Map());
  const id = useId();
  const titleId = `${id}-title`;
  const metaId = `${id}-meta`;
  const fieldId = (i: number) => `${id}-f${i}`;

  const set = (i: number, value: FieldRaw) => {
    setRaw((was) => was.map((old, j) => (j === i ? value : old)));
    if (errors.has(i)) setErrors((was) => { const next = new Map(was); next.delete(i); return next; });
  };
  const submit = () => {
    if (answer.busy) return;
    const settled = fields.map((field, i) => settledRaw(field, raw[i]));
    const problems = new Map(fields.flatMap((field, i) => {
      const problem = fieldProblem(field, settled[i], s);
      return problem ? [[i, problem] as const] : [];
    }));
    setRaw(settled);
    setErrors(problems);
    const first = [...problems.keys()][0];
    if (first !== undefined) { document.getElementById(fieldId(first))?.focus(); return; }
    // Keys are the model's words: built by entries, so a key like __proto__ is a key and nothing more.
    const values = Object.fromEntries(fields.map((field, i) => [field.key, chatAnswerOf(field, settled[i], own[i])]));
    answer.submit(values, `${form.prompt}\n\n${JSON.stringify(values)}`, title);
  };
  const answers = (value: unknown) => {
    const byKey = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
    return fields.map((field) => ({
      label: field.label, value: fieldValueText(field, Object.hasOwn(byKey, field.key) ? byKey[field.key] : null, s), wide: isWideField(field),
    }));
  };

  switch (answer.phase) {
    case 'skipped':
    case 'answered-in-chat':
    case 'pending':
      return <QuietCard answer={answer} title={title} s={s} />;
    case 'submitted':
      return (
        <CardRoot answer={answer} labelledBy={titleId} describedBy={metaId}>
          <CardHead mark="done" title={title} titleId={titleId} meta={answer.answer && <SubmittedMeta at={answer.answer.at} s={s} />} metaId={metaId} />
          <AnswerList rows={answers(answer.answer?.value)} />
        </CardRoot>
      );
    case 'send-failed':
      return (
        <CardRoot answer={answer} labelledBy={titleId}>
          <CardHead mark="waiting" title={title} titleId={titleId} />
          <AnswerList rows={answers(answer.answer?.value)} />
          <SendFailedFoot answer={answer} s={s} title={title} />
        </CardRoot>
      );
    case 'preview':
      // A thread that cannot answer: what the form asks, as text, each field at its starting value.
      return (
        <CardRoot answer={answer} labelledBy={titleId}>
          <CardHead mark={null} title={title} titleId={titleId} />
          <AnswerList rows={fields.map((field) => ({ label: field.label, value: fieldValueText(field, formFieldInitialValue(field), s), wide: isWideField(field) }))} />
        </CardRoot>
      );
    default:
      return (
        <CardRoot answer={answer} labelledBy={titleId}>
          <CardHead mark="waiting" title={title} titleId={titleId} />
          <div className="t-cb-body t-cb-tiles" style={tileStyle(fields.filter((field) => !isWideField(field)).length)}>
            {fields.map((field, i) => (
              <ChatField key={i} id={fieldId(i)} field={field} value={raw[i]} onChange={(value) => set(i, value)}
                own={own[i]} onOwn={(next) => setOwn((was) => was.map((old, j) => (j === i ? next : old)))} error={errors.get(i)}
                busy={!!answer.busy} onEnter={submit} s={s} />
            ))}
          </div>
          <WaitingFoot answer={answer} s={s} sends={form.prompt} sendsId={`${id}-sends`}
            primary={{ label: form.submitLabel?.trim() || s.submit, onPress: submit }} onSkip={answer.skip} />
        </CardRoot>
      );
  }
}
