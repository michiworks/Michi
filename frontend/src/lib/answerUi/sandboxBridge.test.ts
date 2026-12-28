import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnswerUiProgram } from './sandboxBridge';

vi.mock('../../config/backendConnections', () => ({ backendApiBase: () => 'http://localhost:3000/api' }));

let answerUiProgram: (key: string) => AnswerUiProgram;

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  ({ answerUiProgram } = await import('./sandboxBridge'));
});

afterEach(() => {
  for (const frame of document.querySelectorAll('iframe')) frame.dispatchEvent(new Event('error'));
  document.body.innerHTML = '';
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function frame() {
  const iframe = document.querySelector('iframe')!;
  const post = vi.spyOn(iframe.contentWindow!, 'postMessage');
  const send = (data: unknown, source: MessageEventSource | null = iframe.contentWindow) =>
    window.dispatchEvent(new MessageEvent('message', { source, data }));
  const ready = () => {
    send({ type: 'answer-ui:ready', channel: '' });
    return post.mock.calls[0][0] as { program: string; channel: string; rev: number };
  };
  return { iframe, post, send, ready };
}

describe('Answer UI bridge', () => {
  it('creates one opaque hidden frame, queues streaming runs until ready, and uses the backend URL helper', () => {
    const program = answerUiProgram('one');
    expect(document.querySelector('iframe')).toBeNull();
    program.run('first');
    program.run('longer');
    const f = frame();
    expect(f.post).not.toHaveBeenCalled();
    expect(f.iframe.getAttribute('sandbox')).toBe('allow-scripts');
    expect(f.iframe.getAttribute('aria-hidden')).toBe('true');
    expect(f.iframe.tabIndex).toBe(-1);
    expect(f.iframe.width).toBe('0');
    expect(f.iframe.height).toBe('0');
    expect(f.iframe.src).toContain('/api/answer-ui-sandbox-wrapper');
    const sent = f.ready();
    expect(f.post).toHaveBeenCalledTimes(1);
    expect(f.post.mock.calls[0][0]).toMatchObject({ code: 'longer', rev: 2 });
    expect(sent.channel).toBeTruthy();
    program.run('longer');
    expect(f.post).toHaveBeenCalledTimes(1);
    answerUiProgram('two').run('another');
    expect(document.querySelectorAll('iframe')).toHaveLength(1);
    expect(answerUiProgram('one')).toBe(program);
  });

  it('filters source/channel/revision and drops invalid trees, preserving the last good tree on error', () => {
    const program = answerUiProgram('one');
    const notify = vi.fn();
    program.subscribe(notify);
    program.run('code');
    const f = frame();
    f.send({ type: 'answer-ui:ready', channel: '' }, window);
    f.send({ type: 'answer-ui:ready', channel: 'wrong' });
    expect(f.post).not.toHaveBeenCalled();
    const sent = f.ready();
    const tree = { type: 'answer-ui:tree', channel: sent.channel, program: sent.program, rev: sent.rev, seq: 0, nodes: [{ t: 'Text', p: {}, c: ['ok'] }] };
    const running = program.snapshot();
    f.send(tree, window);
    f.send({ ...tree, channel: 'wrong' });
    f.send({ ...tree, rev: 0 });
    f.send({ ...tree, nodes: [{ t: 'script', p: {}, c: [] }] });
    f.send({ ...tree, nodes: [{ t: 'Text', p: { 'bad-key': 1 }, c: [] }] });
    expect(program.snapshot()).toBe(running);
    f.send(tree);
    expect(program.snapshot().status).toBe('ready');
    const nodes = program.snapshot().nodes;
    program.event(7, [2]);
    expect(f.post.mock.calls.at(-1)?.[0]).toMatchObject({ type: 'answer-ui:event', handler: 7, args: [2] });
    program.run('broken code');
    f.send({ ...tree, type: 'answer-ui:error', nodes: undefined, rev: 2, message: 'bad' });
    expect(program.snapshot().status).toBe('running'); // extra property is invalid
    f.send({ type: 'answer-ui:error', program: sent.program, channel: sent.channel, rev: 2, seq: 1, message: 'bad' });
    expect(program.snapshot()).toEqual({ status: 'error', rev: 2, nodes, settled: true, error: 'bad' });
    expect(notify).toHaveBeenCalled();
  });

  it('is settled only when a tree or an error answers the last event it sent', () => {
    const program = answerUiProgram('one');
    program.run('code');
    const f = frame();
    const sent = f.ready();
    const tree = (seq: number) => f.send({ type: 'answer-ui:tree', channel: sent.channel, program: sent.program, rev: sent.rev, seq, nodes: [String(seq)] });
    tree(0);
    expect(program.snapshot().settled).toBe(true);
    program.event(1, [5]);
    program.event(1, [6]);
    expect(f.post.mock.calls.slice(-2).map(([message]) => message.seq)).toEqual([1, 2]);
    expect(program.snapshot().settled).toBe(false);
    tree(1);
    expect(program.snapshot()).toMatchObject({ settled: false, nodes: ['1'] });
    tree(2);
    expect(program.snapshot()).toMatchObject({ settled: true, nodes: ['2'] });
    program.event(1, [7]);
    f.send({ type: 'answer-ui:error', channel: sent.channel, program: sent.program, rev: sent.rev, seq: 3, message: 'bad' });
    expect(program.snapshot()).toMatchObject({ settled: true, status: 'error' });
  });

  it('retains state through a remount, then drops after the last subscription grace period', () => {
    const program = answerUiProgram('one');
    program.run('code');
    const f = frame();
    f.ready();
    const unsubscribe = program.subscribe(() => {});
    unsubscribe();
    program.release();
    vi.advanceTimersByTime(29_999);
    expect(f.post.mock.calls.some(([message]) => message.type === 'answer-ui:drop')).toBe(false);
    expect(answerUiProgram('one')).toBe(program);
    const unsubscribeAgain = program.subscribe(() => {});
    vi.advanceTimersByTime(60_000);
    expect(f.post.mock.calls.some(([message]) => message.type === 'answer-ui:drop')).toBe(false);
    unsubscribeAgain();
    vi.advanceTimersByTime(30_000);
    expect(f.post.mock.calls.at(-1)?.[0]).toMatchObject({ type: 'answer-ui:drop' });
    expect(answerUiProgram('one')).not.toBe(program);
  });

  it('bounds live programs with LRU eviction and removes unsent runs of dropped programs', () => {
    const entries = [answerUiProgram('0')];
    const first = entries[0];
    first.run('code');
    const f = frame();
    for (let index = 1; index < 100; index++) {
      entries.push(answerUiProgram(String(index)));
      entries[index].run('code');
    }
    expect(answerUiProgram('0')).toBe(first);
    answerUiProgram('100').run('code');
    expect(answerUiProgram('1')).not.toBe(entries[1]);
    f.ready();
    const sentRuns = f.post.mock.calls.map(([message]) => message).filter(message => message.type === 'answer-ui:run');
    expect(sentRuns.length).toBeLessThanOrEqual(100);
  });

  it('reports startup failure to all programs, including ones acquired later', () => {
    const first = answerUiProgram('one');
    const second = answerUiProgram('two');
    first.run('code');
    vi.advanceTimersByTime(5_000);
    expect(first.snapshot()).toMatchObject({ status: 'error', error: 'Couldn’t start the answer sandbox' });
    expect(second.snapshot().status).toBe('error');
    expect(answerUiProgram('three').snapshot().status).toBe('error');
    expect(document.querySelector('iframe')).toBeNull();
  });
});
