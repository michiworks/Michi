import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import vm from 'node:vm';
import { Worker as NodeWorker } from 'node:worker_threads';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { ANSWER_UI_LIMITS, parseAnswerUiFrameMessage } from 'michi-shared';
import { setupAnswerUiSandboxRoutes } from '../src/routes/answerUiSandbox';
import { ANSWER_UI_SANDBOX_HTML } from '../src/services/answerUi/sandboxDocument';
import { COMPONENT_SANDBOX_CSP, COMPONENT_SANDBOX_HEADERS } from '../src/services/pages/sandboxDocument';

test('sandbox routes share Pages headers and serve only the fixed offline document', async t => {
  const app = express();
  app.use('/api', setupAnswerUiSandboxRoutes());
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  await new Promise<void>(resolve => server.once('listening', resolve));
  for (const pathname of ['answer-ui-sandbox', 'answer-ui-sandbox-wrapper']) {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/${pathname}`);
    assert.equal(response.status, 200);
    for (const [name, value] of Object.entries(COMPONENT_SANDBOX_HEADERS)) assert.equal(response.headers.get(name), value);
    assert.equal(response.headers.get('Content-Security-Policy'), COMPONENT_SANDBOX_CSP);
    const body = await response.text();
    assert.equal(body, ANSWER_UI_SANDBOX_HTML);
    assert.doesNotMatch(body, /https?:\/\/|<iframe|<link|<img/);
  }
});

/** Pages' VM-document harness, with actual threads so an infinite loop really needs termination. */
function frame(t: TestContext) {
  const messages: any[] = [];
  const workers: NodeWorker[] = [];
  let listen: (event: { source: unknown; data: unknown }) => void = () => {};
  const parent = { postMessage: (message: unknown) => messages.push(JSON.parse(JSON.stringify(message))) };
  class Blob {
    constructor(readonly parts: string[]) {}
  }
  class Worker {
    onmessage?: (event: { data: unknown }) => void;
    onerror?: (event: { preventDefault(): void }) => void;
    private thread: NodeWorker;
    constructor(blob: Blob) {
      this.thread = new NodeWorker(`
        const { parentPort } = require('node:worker_threads');
        const workerGlobal = globalThis;
        workerGlobal.postMessage = value => parentPort.postMessage(value);
        parentPort.on('message', data => workerGlobal.onmessage({ data }));
        ${blob.parts.join('')}
      `, { eval: true });
      workers.push(this.thread);
      this.thread.on('message', data => this.onmessage?.({ data }));
      this.thread.on('error', () => this.onerror?.({ preventDefault() {} }));
    }
    postMessage(message: unknown) { this.thread.postMessage(message); }
    terminate() { void this.thread.terminate(); }
  }
  const script = ANSWER_UI_SANDBOX_HTML.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script);
  const timers = new Set<ReturnType<typeof setTimeout>>();
  vm.runInNewContext(script, {
    parent, Blob, Worker, TextEncoder,
    URL: { createObjectURL: (blob: Blob) => blob, revokeObjectURL() {} },
    setTimeout: (fn: () => void, delay: number) => { const timer = setTimeout(fn, delay); timers.add(timer); return timer; },
    clearTimeout,
    addEventListener: (_: string, listener: typeof listen) => { listen = listener; },
  });
  t.after(async () => {
    timers.forEach(clearTimeout);
    await Promise.all(workers.map(worker => worker.terminate()));
  });
  let seq = 0;
  const send = (message: Record<string, unknown>, source: unknown = parent) =>
    listen({ source, data: { channel: 'test-channel', program: 'one', ...(message.type === 'answer-ui:event' && { seq: ++seq }), ...message } });
  const wait = async (predicate: (message: any) => boolean, from = messages.length): Promise<any> => {
    const deadline = Date.now() + 4_000;
    while (Date.now() < deadline) {
      const found = messages.slice(from).find(predicate);
      if (found) {
        assert.ok(parseAnswerUiFrameMessage(found), JSON.stringify(found));
        return found;
      }
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.fail(`No matching frame message: ${JSON.stringify(messages.slice(from))}`);
  };
  const run = (code: string, rev = 1, program = 'one') => {
    const from = messages.length;
    send({ type: 'answer-ui:run', code, rev, program });
    return wait(message => message.program === program, from);
  };
  return { messages, send, wait, run, workers };
}

const slider = `const [value, setValue] = useState(() => 5);
return [h('Slider', { value, onChange: setValue })];`;

test('slots survive a longer streamed program and events re-render', async t => {
  const f = frame(t);
  assert.deepEqual(f.messages[0], { type: 'answer-ui:ready', channel: '' });
  const first = await f.run(slider);
  const oldHandler = first.nodes[0].p.onChange.$fn;
  const from = f.messages.length;
  f.send({ type: 'answer-ui:event', handler: oldHandler, args: [9] });
  const changed = await f.wait(message => message.type === 'answer-ui:tree', from);
  assert.equal(changed.nodes[0].p.value, 9);
  const longer = await f.run(slider.replace('return [', `const [label] = useState('longer'); return [h('Text', {}, label), `), 2);
  assert.equal(longer.nodes[1].p.value, 9);
  assert.equal(longer.nodes[0].c[0], 'longer');
});

test('a control calls the closure of the tree it was drawn in until a newer tree is used, and lower revisions cannot replace code', async t => {
  const f = frame(t);
  const first = await f.run(slider);
  const oldHandler = first.nodes[0].p.onChange.$fn;
  const second = await f.run(slider.replace('onChange: setValue', 'onChange: v => setValue(v * 1000)'), 2);
  assert.notEqual(second.nodes[0].p.onChange.$fn, oldHandler);
  // The code grew while this move was on its way: it still counts, through the closure the reader saw.
  let from = f.messages.length;
  f.send({ type: 'answer-ui:event', handler: oldHandler, args: [7] });
  assert.equal((await f.wait(message => message.type === 'answer-ui:tree', from)).nodes[0].p.value, 7);
  from = f.messages.length;
  f.send({ type: 'answer-ui:event', handler: second.nodes[0].p.onChange.$fn, args: [8] });
  assert.equal((await f.wait(message => message.type === 'answer-ui:tree', from)).nodes[0].p.value, 8000);
  // The host has drawn a newer tree since, so the first one's control is gone: answered, but nothing changes.
  from = f.messages.length;
  f.send({ type: 'answer-ui:event', handler: oldHandler, args: [9] });
  const ignored = await f.wait(message => message.type === 'answer-ui:tree', from);
  assert.deepEqual([ignored.seq, ignored.nodes[0].p.value], [3, 8000]);
  const longer = await f.run(slider + '\n// longer still', 3);
  f.send({ type: 'answer-ui:run', rev: 1, code: 'while (true) {}' });
  const next = f.messages.length;
  f.send({ type: 'answer-ui:event', handler: longer.nodes[0].p.onChange.$fn, args: [12] });
  const latest = await f.wait(message => message.type === 'answer-ui:tree', next);
  assert.equal(latest.rev, 3);
  assert.equal(latest.nodes[0].p.value, 12);
});

test('a burst from one tree ends on the last move, and every click counts', async t => {
  const f = frame(t);
  const first = await f.run(`const [value, setValue] = useState(0); const [clicks, setClicks] = useState(0);
    for (const end = Date.now() + 20; Date.now() < end;);
    return [h('Slider', { value, onChange: setValue }), h('Button', { onClick: () => setClicks(n => n + 1) }, clicks)];`);
  const from = f.messages.length;
  for (let value = 1; value <= 20; value++) f.send({ type: 'answer-ui:event', handler: first.nodes[0].p.onChange.$fn, args: [value] });
  for (let click = 0; click < 3; click++) f.send({ type: 'answer-ui:event', handler: first.nodes[1].p.onClick.$fn, args: [] });
  const last = await f.wait(message => message.seq === 23, from);
  assert.equal(last.nodes[0].p.value, 20);
  assert.deepEqual(last.nodes[1].c, ['3']);
  // Moves still waiting are replaced, not queued behind a slow program: the first, the newest, three clicks.
  assert.equal(f.messages.slice(from).filter(message => message.type === 'answer-ui:tree').length, 5);
});

test('a control still answers after code that does not compile', async t => {
  const f = frame(t);
  const first = await f.run(slider);
  assert.equal((await f.run('return (;', 2)).type, 'answer-ui:error');
  const from = f.messages.length;
  f.send({ type: 'answer-ui:event', handler: first.nodes[0].p.onChange.$fn, args: [6] });
  const answer = await f.wait(message => message.program === 'one', from);
  assert.deepEqual([answer.type, answer.nodes?.[0].p.value], ['answer-ui:tree', 6]);
});

test('runtime/compile/unknown-component errors retain state and the next run recovers', async t => {
  const f = frame(t);
  const first = await f.run(slider);
  f.send({ type: 'answer-ui:event', handler: first.nodes[0].p.onChange.$fn, args: [17] });
  await f.wait(message => message.nodes?.[0].p.value === 17);
  for (const [index, code] of ["return [h('Alien', {})];", 'return (;', 'throw new Error("broken");'].entries()) {
    const failure = await f.run(code, index + 2);
    assert.equal(failure.type, 'answer-ui:error');
  }
  const recovered = await f.run(slider, 5);
  assert.equal(recovered.nodes[0].p.value, 17);
});

test('isolates a runaway program, times it out, and starts its next run with fresh state', async t => {
  const f = frame(t);
  const started = Date.now();
  const from = f.messages.length;
  f.send({ type: 'answer-ui:run', rev: 1, code: 'while (true) {}' });
  const other = await f.run(`return [h('Text', {}, 'alive')];`, 1, 'two');
  assert.equal(other.nodes[0].c[0], 'alive');
  const failure = await f.wait(message => message.program === 'one' && message.type === 'answer-ui:error', from);
  assert.equal(failure.message, 'The program took too long');
  assert.ok(Date.now() - started < ANSWER_UI_LIMITS.runMs + 1_000);
  const recovered = await f.run(slider, 2);
  assert.equal(recovered.nodes[0].p.value, 5);
  const button = await f.run(`return [h('Button', { onClick() { while (true) {} } }, 'Hang')];`, 3);
  const again = f.messages.length;
  f.send({ type: 'answer-ui:event', handler: button.nodes[0].p.onClick.$fn, args: [] });
  const eventError = await f.wait(message => message.type === 'answer-ui:error', again);
  assert.equal(eventError.message, 'The program took too long');
  assert.equal((await f.run(slider, 4)).nodes[0].p.value, 5);
});

test('state updater calls coalesce into one event render', async t => {
  const f = frame(t);
  const first = await f.run(`const [value, set] = useState(0);
    return [h('Button', { onClick() { set(v => v + 1); set(v => v + 1); } }, value)];`);
  const from = f.messages.length;
  f.send({ type: 'answer-ui:event', handler: first.nodes[0].p.onClick.$fn, args: [] });
  const changed = await f.wait(message => message.type === 'answer-ui:tree', from);
  assert.deepEqual(changed.nodes[0].c, ['2']);
  assert.equal(f.messages.slice(from).filter(message => message.type === 'answer-ui:tree').length, 1);
});

test('bounds renders and trees, normalizes children, and shadows worker capabilities', async t => {
  const f = frame(t);
  for (const [index, code] of [
    `const [v, set] = useState(0); set(v + 1); return [];`,
    `return Array(${ANSWER_UI_LIMITS.nodes + 1}).fill('x');`,
    `let child = 'x'; for (let i = 0; i < 30; i++) child = h('Stack', {}, child); return [child];`,
    `return Array(30).fill('界'.repeat(4000));`,
  ].entries()) assert.equal((await f.run(code, index + 1)).type, 'answer-ui:error');
  const normalized = await f.run(`return [h(Fragment, {}, [null, true, false, undefined, 12, h('Text', { key: 1, value: Infinity, onClick() {} }, 'x'.repeat(5000))])];`, 5);
  assert.equal(normalized.nodes[0], '12');
  assert.equal(normalized.nodes[1].c[0].length, ANSWER_UI_LIMITS.stringChars);
  assert.equal(normalized.nodes[1].p.key, undefined);
  assert.equal(normalized.nodes[1].p.value, undefined);
  const capabilities = await f.run(`return [h('Text', {}, [typeof fetch, typeof XMLHttpRequest, typeof Worker, typeof self, typeof globalThis, typeof setTimeout, typeof Function, typeof eval].join(','))];`, 6);
  assert.equal(capabilities.nodes[0].c[0], Array(8).fill('undefined').join(','));
});

test('filters parent/channel messages and dropping a program forgets its state', async t => {
  const f = frame(t);
  f.send({ type: 'answer-ui:run', rev: 1, code: slider }, {});
  assert.equal(f.workers.length, 0);
  const first = await f.run(slider);
  f.send({ type: 'answer-ui:run', rev: 2, code: 'while(true){}', channel: 'wrong' });
  f.send({ type: 'answer-ui:drop' });
  const fresh = await f.run(slider, 1);
  assert.equal(fresh.nodes[0].p.value, first.nodes[0].p.value);
  assert.equal(f.workers.length, 2);
});
