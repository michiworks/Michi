/**
 * Rich blocks an agent shows inside a chat reply (the show_blocks tool):
 * Pages' own block contracts, checked with the same schemas and the same
 * field-naming messages a page write gets, and read back as plain text for
 * the windows, searches and exports that do not draw them. A reply asks for
 * less than a page may: one answer at a time, and a short form.
 */
import { isRecord } from '../guards';
import { joinAnd } from '../text';
import { PAGE_BLOCK_CATALOG, pageBlockProblem, pageBlockText, type PageBlockType } from './blockCatalog';
import { parsePageBlockInput, type PageBlockInput } from './blocks';
import { RICH_BLOCK_RULES, RICH_BLOCK_SCHEMAS, briefJsonSchema, richBlockJsonSchema, sentValue, type RichBlockType } from './richBlocks';

/** formFields: the most fields a form in a reply has; a page's form may have more. */
export const CHAT_BLOCK_LIMITS = { min: 1, max: 12, title: 200, formFields: 6 } as const;

/** The blocks the user answers, the answer coming back as their next message; a reply shows at most one of them. */
export const CHAT_INTERACTIVE_BLOCK_TYPES: readonly PageBlockType[] = ['form', 'poll', 'choice', 'actions'];
const INTERACTIVE: ReadonlySet<string> = new Set(CHAT_INTERACTIVE_BLOCK_TYPES);

/** Whether a block of this type asks the user for an answer (CHAT_INTERACTIVE_BLOCK_TYPES); takes any value, a stored block's type too. */
export function isChatInteractiveBlockType(type: unknown): boolean {
  return typeof type === 'string' && INTERACTIVE.has(type);
}

/**
 * The keys of a user message's metadata (DurableMessageMetadata) that say
 * Michi sent it, not the person: an automatic continuation, a Companion
 * follow-up, a message or a reply from another thread (a multi-model plan's
 * steps among them), a scheduled run's input, an Agent Run's wake. A reply's
 * unanswered card is answered in the chat only by a message the person wrote
 * (the owner's rule of 2026-11-16: "you sent another message"). The backend's Waiting on you
 * (pages/chatBlockWait.ts) and a window's card (chatBlockFollowUps.ts) both
 * read this list.
 */
export const CHAT_SENT_BY_MICHI_KEYS = ['autoContinue', 'companionSend', 'threadMessage', 'scheduledJobId', 'agentRunWake'] as const;

/** Whether a user message is one the person wrote: its metadata, as stored or as a window maps it, sets none of CHAT_SENT_BY_MICHI_KEYS. */
export function isPersonChatMessage(metadata: Partial<Record<(typeof CHAT_SENT_BY_MICHI_KEYS)[number], unknown>> | null | undefined): boolean {
  return !metadata || CHAT_SENT_BY_MICHI_KEYS.every((key) => metadata[key] === undefined || metadata[key] === null);
}

/** The rule a call that asks for a second answer breaks, as its refusal states it. */
const ONE_ANSWER = 'a reply asks for one answer at a time';

/**
 * Not shown in a reply: toc lists a page's headings, and the players
 * (video, audio) load from the internet without asking, which on a page
 * only a block the page holds back may do.
 */
const LEFT_OUT: ReadonlySet<string> = new Set(['toc', 'video', 'audio']);

/** The block types a reply may show: the rich blocks and charts. */
export const CHAT_BLOCK_TYPES: readonly PageBlockType[] = [
  ...(Object.keys(RICH_BLOCK_SCHEMAS) as RichBlockType[]).filter((type) => !LEFT_OUT.has(type)),
  'chart',
];
const ALLOWED: ReadonlySet<string> = new Set(CHAT_BLOCK_TYPES);

/** Page-only fields: a reply has no named views, and Michi gives each block its id. */
const PAGE_ONLY_FIELDS = ['id', 'interaction', 'visibility'] as const;

/** Issues listed in one refusal; the rest are counted. */
const SHOWN_ISSUES = 12;

type Json = Record<string, unknown>;

/**
 * A form's fields in brief as a reply takes them, from the schema a page's
 * form is checked against: at most CHAT_BLOCK_LIMITS.formFields fields, and
 * no required, which a reply's form does not enforce.
 */
function chatFormFields(): string {
  const schema = richBlockJsonSchema(RICH_BLOCK_SCHEMAS.form);
  const properties = schema.properties as Record<string, Json>;
  const item = properties.fields.items as Json;
  const { required: _required, ...field } = item.properties as Json;
  const fields = { ...properties.fields, maxItems: CHAT_BLOCK_LIMITS.formFields, items: { ...item, properties: field } };
  return `${briefJsonSchema({ ...schema, properties: { ...properties, fields } })}; ${RICH_BLOCK_RULES.form}`;
}
const CHAT_FORM_FIELDS = chatFormFields();

/** Each allowed type's fields in brief, for the tool description: `poll {question, options: …}; …`. */
export function chatBlockFieldsDoc(): string {
  return CHAT_BLOCK_TYPES.map((type) => `${type} ${type === 'form' ? CHAT_FORM_FIELDS : PAGE_BLOCK_CATALOG[type].fields}`).join('; ');
}

export type ChatBlocksCheck =
  | { ok: true; blocks: PageBlockInput[]; title?: string }
  | { ok: false; problem: string };

/**
 * The blocks and title a show_blocks call asks for, or why not, naming each
 * field that is wrong (`blocks[1]: This poll block is not valid: options
 * needs at least 2 items. Its fields: …`) and each rule of a reply a call
 * breaks: one block to answer, in the call and, with `replyAsks` (an earlier
 * call showed one in this reply), in the reply; a form of at most
 * CHAT_BLOCK_LIMITS.formFields fields.
 */
export function checkChatBlocks(input: { blocks?: unknown; title?: unknown }, options: { replyAsks?: boolean } = {}): ChatBlocksCheck {
  const { blocks, title } = input;
  const range = `${CHAT_BLOCK_LIMITS.min}-${CHAT_BLOCK_LIMITS.max} blocks`;
  if (!Array.isArray(blocks)) return { ok: false, problem: `blocks must be a list of ${range}` };
  if (blocks.length < CHAT_BLOCK_LIMITS.min || blocks.length > CHAT_BLOCK_LIMITS.max) {
    return { ok: false, problem: `blocks has ${blocks.length} item${blocks.length === 1 ? '' : 's'}; show ${range}` };
  }
  const issues: string[] = [];
  if (title !== undefined && typeof title !== 'string') issues.push(`title must be text${sentValue(title)}`);
  else if (typeof title === 'string' && title.length > CHAT_BLOCK_LIMITS.title) issues.push(`title is longer than ${CHAT_BLOCK_LIMITS.title} characters`);
  const asking = blocks.flatMap((value, index) => (isRecord(value) && isChatInteractiveBlockType(value.type) ? [`blocks[${index}]`] : []));
  if (asking.length && options.replyAsks) {
    issues.push(`${joinAnd(asking)} ${asking.length === 1 ? 'asks' : 'ask'} for an answer, but an earlier call already shows a block to answer in this reply; `
      + `${ONE_ANSWER}: end your turn, and ask the next after the user answers`);
  } else if (asking.length > 1) {
    issues.push(`${joinAnd(asking)} each ask for an answer; `
      + `${ONE_ANSWER}: show one form, poll, choice or actions block, end your turn, and ask the next after the user answers`);
  }
  const parsed: PageBlockInput[] = [];
  blocks.forEach((value, index) => {
    const at = `blocks[${index}]`;
    if (!isRecord(value)) { issues.push(`${at} must be a block object with a type`); return; }
    if (typeof value.type !== 'string' || !ALLOWED.has(value.type)) {
      issues.push(`${at}.type is not a block type a reply shows${sentValue(value.type)}; the types are ${CHAT_BLOCK_TYPES.join(', ')}`);
      return;
    }
    const pageOnly = PAGE_ONLY_FIELDS.filter((key) => value[key] !== undefined);
    if (pageOnly.length) { issues.push(...pageOnly.map((key) => `${at}.${key} is not a field`)); return; }
    const problem = pageBlockProblem(value);
    // A refused form lists the fields a reply's form takes, not a page's.
    if (problem) issues.push(`${at}: ${value.type === 'form' ? problem.replace(PAGE_BLOCK_CATALOG.form.fields, () => CHAT_FORM_FIELDS) : problem}`);
    const fieldCount = value.type === 'form' && Array.isArray(value.fields) ? value.fields.length : 0;
    if (fieldCount > CHAT_BLOCK_LIMITS.formFields) issues.push(`${at}.fields has ${fieldCount} items; a form in a reply has at most ${CHAT_BLOCK_LIMITS.formFields} fields`);
    const block = parsePageBlockInput(value);
    if (block) parsed.push(block);
  });
  if (issues.length) {
    const shown = issues.slice(0, SHOWN_ISSUES).join('; ') + (issues.length > SHOWN_ISSUES ? `; and ${issues.length - SHOWN_ISSUES} more` : '');
    return { ok: false, problem: shown };
  }
  const named = typeof title === 'string' && title.trim() ? title.trim() : undefined;
  return { ok: true, blocks: parsed, ...(named ? { title: named } : {}) };
}

const str = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const bullets = (items: unknown) => (Array.isArray(items) ? items.map(str).filter(Boolean).map((item) => `- ${item}`) : []);

/**
 * One block as the text a reader without the drawing needs: the question and
 * its options, a form's fields (none marked required: a reply's form takes
 * empty fields), the figures.
 */
function blockFallback(block: Record<string, unknown>): string {
  switch (block.type) {
    case 'poll':
    case 'choice':
      return [str(block.question), ...bullets(block.options)].filter(Boolean).join('\n');
    case 'form': {
      const fields = Array.isArray(block.fields) ? block.fields.filter(isRecord) : [];
      return [str(block.title), ...fields.map((field) => {
        const options = Array.isArray(field.options) ? `: ${field.options.map(str).filter(Boolean).join(' / ')}` : '';
        return `- ${str(field.label)}${options}`;
      })].filter(Boolean).join('\n');
    }
    case 'actions':
      return (Array.isArray(block.buttons) ? block.buttons.filter(isRecord) : []).map((button) => `[${str(button.label)}]`).join(' ');
    case 'stat':
      return `${str(block.label)}: ${str(block.value)}${str(block.delta) ? ` (${str(block.delta)})` : ''}`;
    case 'keyvalue':
      return [str(block.title), ...(Array.isArray(block.items) ? block.items.filter(isRecord) : []).map((item) => `- ${str(item.key)}: ${str(item.value)}`)]
        .filter(Boolean).join('\n');
    case 'divider':
      return '---';
    default:
      return pageBlockText(block as PageBlockInput).trim();
  }
}

/** The blocks as plain text, the title first; what older windows, searches and exports read in their place. */
export function chatBlocksFallbackText(blocks: readonly unknown[], title?: string): string {
  return [str(title), ...blocks.filter(isRecord).map(blockFallback)].filter(Boolean).join('\n\n');
}
