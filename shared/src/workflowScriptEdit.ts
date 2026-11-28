/**
 * Edits of a workflow script's `export const meta = {...}` literal that
 * Michi makes itself before Start (design §10.1, U15): a role's model
 * swapped on the plan card. Only the role's own entries change, in place,
 * so View script marks the one line that changed; the rest of the script
 * keeps its bytes. The backend checks the edited script as it checks any
 * (POST /workflow-scripts/:runId/edit).
 */

/** The runtime and model a role runs on from now on (the plan card's model picker). */
export interface WorkflowRolePick {
  runtimeId: string;
  providerId?: string | null;
  modelId?: string | null;
  /** The role's `effort`, when the picker chose one. */
  reasoning?: string | null;
}

interface Span {
  start: number;
  /** Just past the value. */
  end: number;
}

interface Prop {
  key: string;
  keyStart: number;
  value: Span;
  object?: ObjectLiteral;
  /** The string's quote, for a string value. */
  quote?: string;
}

interface ObjectLiteral extends Span {
  props: Prop[];
}

class Unreadable extends Error {}

const META_EXPORT = /^export\s+const\s+meta\s*=\s*/m;
const WORD = /[A-Za-z_$][\w$]*/y;
const NUMBER_KEY = /\d+/y;
const BARE_VALUE = /[^\s,}\]/]+/y;

/** Reads the plain literal meta must be (scriptMeta.ts checks it is), keeping where each entry is. */
class LiteralSpans {
  private i: number;
  constructor(private readonly src: string, start: number) { this.i = start; }

  private skip(): void {
    for (;;) {
      const c = this.src[this.i];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { this.i += 1; continue; }
      if (c === '/' && this.src[this.i + 1] === '/') {
        const end = this.src.indexOf('\n', this.i);
        this.i = end < 0 ? this.src.length : end;
        continue;
      }
      if (c === '/' && this.src[this.i + 1] === '*') {
        const end = this.src.indexOf('*/', this.i + 2);
        if (end < 0) throw new Unreadable();
        this.i = end + 2;
        continue;
      }
      return;
    }
  }

  private string(quote: string): void {
    this.i += 1;
    for (;;) {
      const c = this.src[this.i];
      if (c === undefined || (c === '\n' && quote !== '`')) throw new Unreadable();
      this.i += 1;
      if (c === '\\') { this.i += 1; continue; }
      if (c === quote) return;
    }
  }

  private match(pattern: RegExp): string | null {
    pattern.lastIndex = this.i;
    const found = pattern.exec(this.src)?.[0] ?? null;
    if (found) this.i += found.length;
    return found;
  }

  value(depth = 0): { span: Span; object?: ObjectLiteral; quote?: string } {
    if (depth > 12) throw new Unreadable();
    this.skip();
    const start = this.i;
    const c = this.src[this.i];
    if (c === '{') {
      const object = this.object(depth);
      return { span: { start, end: object.end }, object };
    }
    if (c === '[') {
      this.i += 1;
      for (;;) {
        this.skip();
        if (this.src[this.i] === ']') { this.i += 1; break; }
        this.value(depth + 1);
        this.skip();
        if (this.src[this.i] === ',') { this.i += 1; continue; }
        if (this.src[this.i] !== ']') throw new Unreadable();
      }
      return { span: { start, end: this.i } };
    }
    if (c === '"' || c === "'" || c === '`') {
      this.string(c);
      return { span: { start, end: this.i }, quote: c };
    }
    if (!this.match(BARE_VALUE)) throw new Unreadable();
    return { span: { start, end: this.i } };
  }

  object(depth: number): ObjectLiteral {
    const start = this.i;
    if (this.src[this.i] !== '{') throw new Unreadable();
    this.i += 1;
    const props: Prop[] = [];
    for (;;) {
      this.skip();
      if (this.src[this.i] === '}') { this.i += 1; return { start, end: this.i, props }; }
      const keyStart = this.i;
      let key: string | null;
      const c = this.src[this.i];
      if (c === '"' || c === "'") {
        this.string(c);
        key = this.src.slice(keyStart + 1, this.i - 1);
      } else {
        key = this.match(WORD) ?? this.match(NUMBER_KEY);
      }
      if (key === null) throw new Unreadable();
      this.skip();
      if (this.src[this.i] !== ':') throw new Unreadable();
      this.i += 1;
      const { span, object, quote } = this.value(depth + 1);
      props.push({ key, keyStart, value: span, ...(object ? { object } : {}), ...(quote ? { quote } : {}) });
      this.skip();
      if (this.src[this.i] === ',') { this.i += 1; continue; }
      if (this.src[this.i] !== '}') throw new Unreadable();
    }
  }
}

function quoted(value: string, quote: string): string {
  const q = quote === '"' ? '"' : "'";
  return `${q}${value.replace(/\\/g, '\\\\').replace(new RegExp(q, 'g'), `\\${q}`)}${q}`;
}

interface Edit { start: number; end: number; text: string }

/**
 * Removes the entries at `removed` with the commas between them: one before
 * a kept entry goes up to that entry's key, the ones after the last kept
 * entry go from its end, so no two removals overlap.
 */
function removals(props: readonly Prop[], removed: ReadonlySet<number>): Edit[] {
  let lastKept = -1;
  props.forEach((_, at) => { if (!removed.has(at)) lastKept = at; });
  const edits: Edit[] = [];
  let trailing = -1;
  for (const at of removed) {
    if (at < lastKept) edits.push({ start: props[at].keyStart, end: props[at + 1].keyStart, text: '' });
    else trailing = Math.max(trailing, at);
  }
  if (trailing >= 0) {
    const start = lastKept >= 0 ? props[lastKept].value.end : props[0].keyStart;
    edits.push({ start, end: props[trailing].value.end, text: '' });
  }
  return edits;
}

/**
 * `script` with `meta.agents[role]` running on `pick`: its runtime, model
 * and provider set to the pick (an entry the pick has none for removed),
 * the policy target (taskClass, profile) it named before dropped, and its
 * effort and tier dropped when the runtime changes (they belong to the old
 * one) unless the pick names an effort. Access, executor and the rest stay.
 * Null when the script has no plain meta literal with that role.
 */
export function replaceWorkflowRole(script: string, role: string, pick: WorkflowRolePick): string | null {
  const head = META_EXPORT.exec(script);
  if (!head) return null;
  let meta: ObjectLiteral;
  try {
    meta = new LiteralSpans(script, head.index + head[0].length).object(0);
  } catch (error) {
    if (error instanceof Unreadable) return null;
    throw error;
  }
  const agents = meta.props.find((prop) => prop.key === 'agents')?.object;
  const target = agents?.props.find((prop) => prop.key === role)?.object;
  if (!target) return null;
  const props = target.props;
  const index = (key: string) => props.findIndex((prop) => prop.key === key);
  const text = (prop: Prop) => script.slice(prop.value.start, prop.value.end);
  const quote = props.find((prop) => prop.quote === '"' || prop.quote === "'")?.quote ?? "'";
  const runtimeAt = index('runtime');
  const oldRuntime = runtimeAt >= 0 && props[runtimeAt].quote ? text(props[runtimeAt]).slice(1, -1) : null;
  const runtimeChanged = oldRuntime !== pick.runtimeId;

  const wanted: Array<[string, string | null | undefined]> = [
    ['provider', pick.providerId],
    ['model', pick.modelId],
    ...(pick.reasoning ? [['effort', pick.reasoning] as [string, string]] : runtimeChanged ? [['effort', null] as [string, null]] : []),
    ...(runtimeChanged ? [['tier', null] as [string, null]] : []),
  ];
  const edits: Edit[] = [];
  const removed = new Set<number>();
  const remove = (at: number) => { if (at >= 0) removed.add(at); };
  const added: string[] = [];
  // The runtime: replaced where it is, else written where the policy target was, else first.
  const runtimeValue = quoted(pick.runtimeId, quote);
  let anchor: number;
  if (runtimeAt >= 0) {
    edits.push({ start: props[runtimeAt].value.start, end: props[runtimeAt].value.end, text: runtimeValue });
    anchor = props[runtimeAt].value.end;
    remove(index('taskClass'));
    remove(index('profile'));
  } else {
    const policyAt = [index('taskClass'), index('profile')].filter((at) => at >= 0).sort((a, b) => a - b);
    if (policyAt.length > 0) {
      const first = props[policyAt[0]];
      edits.push({ start: first.keyStart, end: first.value.end, text: `runtime: ${runtimeValue}` });
      anchor = first.value.end;
      for (const at of policyAt.slice(1)) remove(at);
    } else if (props.length > 0) {
      edits.push({ start: props[0].keyStart, end: props[0].keyStart, text: `runtime: ${runtimeValue}, ` });
      anchor = -1;
    } else {
      edits.push({ start: target.start + 1, end: target.end - 1, text: ` runtime: ${runtimeValue} ` });
      anchor = -1;
    }
  }
  for (const [key, value] of wanted) {
    const at = index(key);
    if (value === null || value === undefined || value === '') { remove(at); continue; }
    if (at >= 0) edits.push({ start: props[at].value.start, end: props[at].value.end, text: quoted(value, props[at].quote ?? quote) });
    else added.push(`${key}: ${quoted(value, quote)}`);
  }
  if (added.length > 0) {
    if (anchor >= 0) edits.push({ start: anchor, end: anchor, text: `, ${added.join(', ')}` });
    else {
      // The runtime went first: what it lacks follows it.
      const first = edits.find((edit) => edit.text.includes(`runtime: ${runtimeValue}`))!;
      first.text = first.text.replace(`runtime: ${runtimeValue}`, `runtime: ${runtimeValue}, ${added.join(', ')}`);
    }
  }
  edits.push(...removals(props, removed));
  // Last first; at one place a removal before an insertion, so the insertion is not removed with it.
  edits.sort((a, b) => b.start - a.start || b.end - a.end);
  let out = script;
  for (const edit of edits) out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  return out;
}

/**
 * `script` with the meta entry at `path` (such as ['agents', 'reviewer',
 * 'access'] or ['limits', 'tokens']) set to `value`: replaced where it is,
 * else added at the end of its object, with the objects on the way that
 * meta lacks. run_workflow writes a run's own access and limits this way,
 * as the plan card writes a role's model. Null when the script has no plain
 * meta literal, or a step of the path is there but not an object.
 */
export function setWorkflowMetaValue(script: string, path: readonly string[], value: string | number): string | null {
  const head = META_EXPORT.exec(script);
  if (!head || path.length === 0) return null;
  let object: ObjectLiteral;
  try {
    object = new LiteralSpans(script, head.index + head[0].length).object(0);
  } catch (error) {
    if (error instanceof Unreadable) return null;
    throw error;
  }
  const quote = object.props.find((prop) => prop.quote)?.quote ?? "'";
  const key = (name: string) => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : quoted(name, quote));
  let text = typeof value === 'number' ? String(value) : quoted(value, quote);
  for (let depth = 0; depth < path.length; depth += 1) {
    const prop = object.props.find((candidate) => candidate.key === path[depth]);
    const last = depth === path.length - 1;
    if (prop && last) {
      if (prop.object) return null;
      return script.slice(0, prop.value.start) + text + script.slice(prop.value.end);
    }
    if (prop) {
      if (!prop.object) return null;
      object = prop.object;
      continue;
    }
    // Missing from here on: one entry holds the rest of the path.
    for (let at = path.length - 1; at > depth; at -= 1) text = `{ ${key(path[at])}: ${text} }`;
    const entry = `${key(path[depth])}: ${text}`;
    const end = object.props[object.props.length - 1]?.value.end;
    return end === undefined
      ? script.slice(0, object.start + 1) + ` ${entry} ` + script.slice(object.end - 1)
      : script.slice(0, end) + `, ${entry}` + script.slice(end);
  }
  return null;
}
