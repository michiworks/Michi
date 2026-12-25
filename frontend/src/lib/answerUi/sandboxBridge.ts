import { parseAnswerUiFrameMessage, type AnswerUiHostMessage, type AnswerUiNode, type AnswerUiValue } from 'michi-shared';
import { backendApiBase } from '../../config/backendConnections';
import { sandboxUrl } from '../sandboxUrl';

export interface AnswerUiProgramSnapshot {
  status: 'idle' | 'running' | 'ready' | 'error';
  nodes: AnswerUiNode[] | null;
  rev: number;
  /** The tree answers everything the reader did; false while an answer is on its way. */
  settled: boolean;
  error?: string;
}

export interface AnswerUiProgram {
  /** When each part of its interface came in, by its place (arrivals.ts). */
  readonly arrivals: Map<string, number>;
  /** What it draws now comes from the answer being written, not from the reader's move. */
  readonly arriving: boolean;
  run(code: string, streaming?: boolean): void;
  event(handler: number, args: AnswerUiValue[]): void;
  snapshot(): AnswerUiProgramSnapshot;
  subscribe(listener: () => void): () => void;
  release(): void;
}

const programs = new Map<string, Program>();
const byId = new Map<string, Program>();
let sequence = 0;
let iframe: HTMLIFrameElement | null = null;
let ready = false;
let channel = '';
let startupFailure: string | null = null;
let startupTimer: ReturnType<typeof setTimeout> | undefined;
let pending: AnswerUiHostMessage[] = [];

function failFrame(message: string): void {
  startupFailure = message;
  ready = false;
  clearTimeout(startupTimer);
  pending = [];
  iframe?.remove();
  iframe = null;
  window.removeEventListener('message', receive);
  for (const program of programs.values()) program.fail(message);
}

function receive(event: MessageEvent): void {
  if (!iframe || event.source !== iframe.contentWindow) return;
  const message = parseAnswerUiFrameMessage(event.data);
  if (!message) return;
  if (message.type === 'answer-ui:ready') {
    if (ready || message.channel !== '') return;
    ready = true;
    clearTimeout(startupTimer);
    const queued = pending;
    pending = [];
    for (const item of queued) post(item);
    return;
  }
  if (!ready || message.channel !== channel) return;
  const program = byId.get(message.program);
  if (!program || message.rev !== program.snapshot().rev) return;
  const settled = program.answers(message.seq);
  if (message.type === 'answer-ui:tree') program.update({ status: 'ready', rev: message.rev, nodes: message.nodes, settled });
  else program.fail(message.message, settled);
}

function ensureFrame(): void {
  if (iframe || startupFailure) return;
  // Unlike randomUUID, getRandomValues is available on HTTP phone origins too.
  channel = Array.from(crypto.getRandomValues(new Uint8Array(24)), byte => byte.toString(16).padStart(2, '0')).join('');
  const frame = document.createElement('iframe');
  iframe = frame;
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.title = 'Answer UI sandbox';
  frame.width = '0';
  frame.height = '0';
  frame.style.cssText = 'position:absolute;width:0;height:0;border:0;visibility:hidden';
  frame.referrerPolicy = 'no-referrer';
  frame.src = sandboxUrl(backendApiBase(), window.location.href, 'answer-ui-sandbox-wrapper');
  let loads = 0;
  frame.addEventListener('load', () => {
    if (++loads > 1) failFrame('The answer sandbox document changed');
  });
  frame.addEventListener('error', () => failFrame('Couldn’t start the answer sandbox'));
  window.addEventListener('message', receive);
  startupTimer = setTimeout(() => failFrame('Couldn’t start the answer sandbox'), 5_000);
  document.body.appendChild(frame);
}

function post(message: AnswerUiHostMessage): void {
  if (startupFailure) return;
  if (!ready) {
    if (message.type === 'answer-ui:drop') {
      pending = pending.filter(item => item.program !== message.program);
      return;
    }
    if (message.type === 'answer-ui:run') {
      if (pending.some(item => item.type === 'answer-ui:run' && item.program === message.program && item.rev > message.rev)) return;
      pending = pending.filter(item => item.program !== message.program || item.type !== 'answer-ui:run');
    }
    pending.push(message);
    return;
  }
  try { iframe?.contentWindow?.postMessage(message, '*'); }
  catch { byId.get(message.program)?.fail('Couldn’t send the program to the answer sandbox'); }
}

class Program implements AnswerUiProgram {
  readonly id = `answer-${++sequence}`;
  private state: AnswerUiProgramSnapshot = { status: 'idle', nodes: null, rev: 0, settled: true };
  private code: string | undefined;
  private sent = 0;
  private listeners = new Set<() => void>();
  private releaseTimer: ReturnType<typeof setTimeout> | undefined;
  private dropped = false;
  readonly arrivals = new Map<string, number>();
  arriving = false;

  constructor(readonly key: string) {}

  snapshot = (): AnswerUiProgramSnapshot => this.state;
  update(state: AnswerUiProgramSnapshot): void {
    this.state = state;
    for (const listener of this.listeners) listener();
  }
  fail(message: string, settled = true): void { this.update({ ...this.state, status: 'error', error: message, settled }); }
  /** Whether a tree that answers event seq answers the reader's last one. */
  answers(seq: number): boolean { return seq >= this.sent; }
  retain(): void { clearTimeout(this.releaseTimer); this.releaseTimer = undefined; }
  run = (code: string, streaming = false): void => {
    if (streaming) this.arriving = true;
    if (this.dropped || this.code === code) return;
    this.code = code;
    ensureFrame();
    const rev = this.state.rev + 1;
    this.update({ status: 'running', nodes: this.state.nodes, rev, settled: this.state.settled });
    if (startupFailure) { this.fail(startupFailure); return; }
    post({ type: 'answer-ui:run', channel, program: this.id, rev, code });
  };
  event = (handler: number, args: AnswerUiValue[]): void => {
    if (this.dropped || !this.state.nodes || !Number.isSafeInteger(handler) || handler < 0) return;
    this.arriving = false;
    this.update({ ...this.state, settled: false });
    post({ type: 'answer-ui:event', channel, program: this.id, seq: ++this.sent, handler, args });
  };
  subscribe = (listener: () => void): (() => void) => {
    this.retain();
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); this.release(); };
  };
  release = (): void => {
    if (this.dropped || this.listeners.size || this.releaseTimer !== undefined) return;
    this.releaseTimer = setTimeout(() => this.drop(), 30_000);
  };
  drop(): void {
    if (this.dropped) return;
    this.dropped = true;
    clearTimeout(this.releaseTimer);
    post({ type: 'answer-ui:drop', channel, program: this.id });
    programs.delete(this.key);
    byId.delete(this.id);
    if (this.listeners.size) this.fail('The answer program was released');
  }
  get subscribed(): boolean { return this.listeners.size > 0; }
}

/** Keys include the owning conversation/fence identity; remounts retain its worker state. */
export function answerUiProgram(key: string): AnswerUiProgram {
  let program = programs.get(key);
  if (program) {
    programs.delete(key);
    programs.set(key, program);
    program.retain();
    return program;
  }
  if (programs.size >= 100) {
    const oldest = [...programs.values()];
    (oldest.find(item => !item.subscribed) ?? oldest[0]).drop();
  }
  program = new Program(key);
  programs.set(key, program);
  byId.set(program.id, program);
  if (startupFailure) program.fail(startupFailure);
  return program;
}
