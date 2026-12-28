/**
 * Answer UI: a ```ui fence in an answer holds a small JSX program the model
 * writes. The renderer compiles it, runs it in an opaque-origin sandbox with
 * no network, and draws the tree the program returns with Michi's own
 * components, so the interface reads as part of the answer.
 *
 * The catalog below is the one list of components: the sandbox refuses any
 * other name, the renderer draws each by its descriptor, and the agent
 * guidance is written from it.
 */

/** A value a tree may carry: JSON only. */
export type AnswerUiValue =
  | null
  | boolean
  | number
  | string
  | readonly AnswerUiValue[]
  | { readonly [key: string]: AnswerUiValue };

/** A function prop: the sandbox keeps the function and gives the host its number. */
export interface AnswerUiHandlerRef { readonly $fn: number }

export type AnswerUiProp = AnswerUiValue | AnswerUiHandlerRef;

export interface AnswerUiElement {
  /** A component name from ANSWER_UI_COMPONENTS. */
  readonly t: AnswerUiComponentName;
  readonly p: Readonly<Record<string, AnswerUiProp>>;
  readonly c: readonly AnswerUiNode[];
}

export type AnswerUiNode = string | AnswerUiElement;

export const ANSWER_UI_LIMITS = {
  /** Characters of one fence the renderer compiles. */
  sourceChars: 24_000,
  /** Bytes of one serialized tree. */
  treeBytes: 96_000,
  nodes: 3_000,
  depth: 24,
  /** One run of the program, or one handler call with its re-render. */
  runMs: 1_500,
  /** Re-renders one run may trigger by setting state while it renders. */
  rerenders: 25,
  /** Trees whose handlers can still be called: the reader may act on one while newer ones are on their way. */
  liveTrees: 128,
  stringChars: 4_000,
} as const;

export const ANSWER_UI_FENCE_LANGUAGE = 'ui';

/** Sizes, tones and other closed vocabularies a component prop may take. */
export const ANSWER_UI_GAPS = ['none', 'xs', 'sm', 'md', 'lg'] as const;
export const ANSWER_UI_TONES = ['default', 'muted', 'accent', 'ok', 'warn', 'danger'] as const;
export const ANSWER_UI_TEXT_SIZES = ['sm', 'md', 'lg', 'xl'] as const;

export type AnswerUiPropKind =
  | 'string'
  | 'number'
  | 'boolean'
  | 'handler'
  | 'list'
  | 'table-rows'
  | 'chart-data'
  | 'options'
  | readonly string[];

export interface AnswerUiComponentSpec {
  /** One line for the agent: what it is for. */
  readonly use: string;
  readonly props: Readonly<Record<string, AnswerUiPropKind>>;
  /** text: its children are read as text; nodes: any components; svg: only the diagram shapes; none: no children. */
  readonly children: 'text' | 'nodes' | 'svg' | 'none';
}

const gap = ANSWER_UI_GAPS;
const tone = ANSWER_UI_TONES;

export const ANSWER_UI_COMPONENTS = {
  Stack: { use: 'vertical layout', props: { gap }, children: 'nodes' },
  Row: { use: 'horizontal layout that wraps on a narrow pane', props: { gap, align: ['start', 'center', 'end', 'baseline'], justify: ['start', 'between', 'end'] }, children: 'nodes' },
  Grid: { use: 'equal columns that collapse on a narrow pane', props: { columns: 'number', gap }, children: 'nodes' },
  Card: { use: 'a bordered surface; use for side-by-side comparisons', props: { title: 'string' }, children: 'nodes' },
  Divider: { use: 'a rule between sections', props: {}, children: 'none' },
  Text: { use: 'text', props: { size: ANSWER_UI_TEXT_SIZES, tone, weight: ['normal', 'medium', 'bold'], mono: 'boolean' }, children: 'text' },
  Badge: { use: 'a short status label', props: { tone }, children: 'text' },
  Stat: { use: 'one number with its label', props: { label: 'string', value: 'string', delta: 'string', tone }, children: 'none' },
  Table: { use: 'rows and columns', props: { columns: 'list', rows: 'table-rows' }, children: 'none' },
  Progress: { use: 'a bar for a part of a whole', props: { value: 'number', max: 'number', label: 'string', tone }, children: 'none' },
  Chart: { use: 'a bar or line chart of labelled values', props: { title: 'string', kind: ['bar', 'line'], data: 'chart-data', unit: 'string' }, children: 'none' },
  Button: { use: 'an action inside the answer', props: { onClick: 'handler', variant: ['primary', 'secondary'] }, children: 'text' },
  Slider: { use: 'a number the reader adjusts', props: { label: 'string', value: 'number', min: 'number', max: 'number', step: 'number', unit: 'string', display: 'string', onChange: 'handler' }, children: 'none' },
  Toggle: { use: 'an on/off switch', props: { label: 'string', checked: 'boolean', onChange: 'handler' }, children: 'none' },
  Segmented: { use: 'one choice among a few', props: { label: 'string', options: 'options', value: 'string', onChange: 'handler' }, children: 'none' },
  Input: { use: 'a short text field', props: { label: 'string', value: 'string', placeholder: 'string', onChange: 'handler' }, children: 'none' },
  Svg: { use: 'a diagram drawn in its own coordinates (viewBox 0 0 width height)', props: { width: 'number', height: 'number' }, children: 'svg' },
  Line: { use: 'diagram line', props: { x1: 'number', y1: 'number', x2: 'number', y2: 'number', tone, dashed: 'boolean' }, children: 'none' },
  Circle: { use: 'diagram circle', props: { cx: 'number', cy: 'number', r: 'number', tone, filled: 'boolean' }, children: 'none' },
  Rect: { use: 'diagram rectangle', props: { x: 'number', y: 'number', width: 'number', height: 'number', tone, filled: 'boolean' }, children: 'none' },
  Path: { use: 'diagram path (SVG d)', props: { d: 'string', tone, filled: 'boolean', dashed: 'boolean' }, children: 'none' },
  Label: { use: 'diagram text', props: { x: 'number', y: 'number', anchor: ['start', 'middle', 'end'], size: ANSWER_UI_TEXT_SIZES, tone }, children: 'text' },
} as const satisfies Record<string, AnswerUiComponentSpec>;

export type AnswerUiComponentName = keyof typeof ANSWER_UI_COMPONENTS;

export const ANSWER_UI_COMPONENT_NAMES = Object.keys(ANSWER_UI_COMPONENTS) as AnswerUiComponentName[];

export function isAnswerUiComponentName(value: unknown): value is AnswerUiComponentName {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(ANSWER_UI_COMPONENTS, value);
}

export function isAnswerUiHandlerRef(value: unknown): value is AnswerUiHandlerRef {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === 1 && Number.isSafeInteger((value as { $fn?: unknown }).$fn);
}

/** Host → frame. `program` names one fence; its state lives in the frame under that name. */
export type AnswerUiHostMessage =
  /** Run (or re-run) the compiled program. rev grows with each newer code for the same program. */
  | { type: 'answer-ui:run'; channel: string; program: string; rev: number; code: string }
  /** The reader used a control: call the handler of the tree they saw, then re-render. seq grows with each event of a program. */
  | { type: 'answer-ui:event'; channel: string; program: string; seq: number; handler: number; args: AnswerUiValue[] }
  /** The program is gone: drop its worker and state. */
  | { type: 'answer-ui:drop'; channel: string; program: string };

/** Frame → host. */
export type AnswerUiFrameMessage =
  | { type: 'answer-ui:ready'; channel: string }
  /** The tree after a run or an event; rev is the code it ran, seq the last event it answers (0: none yet). */
  | { type: 'answer-ui:tree'; channel: string; program: string; rev: number; seq: number; nodes: AnswerUiNode[] }
  | { type: 'answer-ui:error'; channel: string; program: string; rev: number; seq: number; message: string };

/** Validate every frame payload before it reaches native components. */
export function parseAnswerUiFrameMessage(value: unknown): AnswerUiFrameMessage | null {
  const record = (v: unknown): v is Record<string, unknown> => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
    const proto = Object.getPrototypeOf(v);
    return (proto === null || proto === Object.prototype)
      && Reflect.ownKeys(v).every(key => {
        const descriptor = Object.getOwnPropertyDescriptor(v, key);
        return typeof key === 'string' && !!descriptor?.enumerable && 'value' in descriptor;
      });
  };
  const exact = (v: Record<string, unknown>, keys: string[]) =>
    Object.keys(v).length === keys.length && keys.every(key => Object.prototype.hasOwnProperty.call(v, key));
  const integer = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;
  let visited = 0;
  const json = (v: unknown, depth: number): boolean => {
    if (++visited > ANSWER_UI_LIMITS.treeBytes || depth > ANSWER_UI_LIMITS.depth) return false;
    if (v === null || typeof v === 'boolean') return true;
    if (typeof v === 'number') return Number.isFinite(v);
    if (typeof v === 'string') return v.length <= ANSWER_UI_LIMITS.stringChars;
    if (Array.isArray(v)) return v.length <= ANSWER_UI_LIMITS.treeBytes
      && Array.from(v).every(item => json(item, depth + 1));
    return record(v) && Object.entries(v).every(([key, item]) =>
      key.length <= ANSWER_UI_LIMITS.stringChars && json(item, depth + 1));
  };
  let nodes = 0;
  const node = (v: unknown, depth: number): boolean => {
    if (++nodes > ANSWER_UI_LIMITS.nodes || depth > ANSWER_UI_LIMITS.depth) return false;
    if (typeof v === 'string') return v.length <= ANSWER_UI_LIMITS.stringChars;
    if (!record(v) || !exact(v, ['t', 'p', 'c']) || !isAnswerUiComponentName(v.t)
      || !record(v.p) || !Array.isArray(v.c) || v.c.length > ANSWER_UI_LIMITS.nodes) return false;
    return Object.entries(v.p).every(([key, prop]) => /^[A-Za-z][A-Za-z0-9]{0,40}$/.test(key)
      && (record(prop) && exact(prop, ['$fn']) ? integer(prop.$fn) : json(prop, 0)))
      && Array.from(v.c).every(child => node(child, depth + 1));
  };
  try {
    if (!record(value) || typeof value.channel !== 'string' || value.channel.length > 128) return null;
    // The frame announces readiness before the first host message binds its channel.
    if (value.type === 'answer-ui:ready') {
      return exact(value, ['type', 'channel']) ? value as unknown as AnswerUiFrameMessage : null;
    }
    if (!value.channel || typeof value.program !== 'string' || !value.program || value.program.length > 512 || !integer(value.rev) || !integer(value.seq)) return null;
    if (value.type === 'answer-ui:error') {
      return exact(value, ['type', 'channel', 'program', 'rev', 'seq', 'message'])
        && typeof value.message === 'string' && value.message.length <= ANSWER_UI_LIMITS.stringChars
        ? value as unknown as AnswerUiFrameMessage : null;
    }
    if (value.type !== 'answer-ui:tree' || !exact(value, ['type', 'channel', 'program', 'rev', 'seq', 'nodes'])
      || !Array.isArray(value.nodes) || value.nodes.length > ANSWER_UI_LIMITS.nodes
      || !Array.from(value.nodes).every(child => node(child, 0))) return null;
    return new TextEncoder().encode(JSON.stringify(value.nodes)).length <= ANSWER_UI_LIMITS.treeBytes
      ? value as unknown as AnswerUiFrameMessage : null;
  } catch {
    return null;
  }
}
