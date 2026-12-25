import { ANSWER_UI_COMPONENT_NAMES, ANSWER_UI_LIMITS } from 'michi-shared';
import { COMPONENT_SANDBOX_CSP } from '../pages/sandboxDocument';

// Kept as JavaScript source, like the Pages worker: no build-time closures enter the sandbox.
const workerSource = String.raw`
'use strict';
(() => {
const limits = ${JSON.stringify(ANSWER_UI_LIMITS)};
const components = new Set(${JSON.stringify(ANSWER_UI_COMPONENT_NAMES)});
const post = globalThis.postMessage.bind(globalThis);
let request = 0;
const send = message => post({ ...message, request });
const enqueue = globalThis.queueMicrotask.bind(globalThis);
const compile = Function;
const scope = globalThis;
const shadowed = ['fetch','XMLHttpRequest','WebSocket','EventSource','importScripts','postMessage','self','globalThis','setTimeout','setInterval','queueMicrotask','Function','eval','Worker'];
for (const name of [...shadowed, 'SharedWorker','BroadcastChannel','WebTransport','RTCPeerConnection','location','navigator','close']) {
  try { Object.defineProperty(scope, name, { value: undefined, writable: false, configurable: false }); } catch (_) {}
}
const Fragment = Symbol('Fragment');
const slots = [];
let cursor = 0, revision = -1, program = null, rendering = false, pending = false, queued = false;
// The handlers of each tree the reader may still be looking at, oldest first.
const trees = [];
let nextHandler = 0, collecting = new Map();
const invalid = Symbol('invalid');
const tooLarge = () => { throw new Error('The program render is too large'); };
const jsonValue = (value, depth = 0, seen = new Set()) => {
  if (depth > limits.depth) return invalid;
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'string') return value.length <= limits.stringChars ? value : invalid;
  if (typeof value === 'number') return Number.isFinite(value) ? value : invalid;
  if (!value || typeof value !== 'object' || seen.has(value)) return invalid;
  const proto = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) return invalid;
  seen.add(value);
  const result = Array.isArray(value) ? [] : Object.create(null);
  if (Reflect.ownKeys(value).length > limits.treeBytes) return invalid;
  if (Array.isArray(value) && Object.keys(value).length !== value.length) return invalid;
  for (const key of Object.keys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !('value' in descriptor)) return invalid;
    const child = jsonValue(descriptor.value, depth + 1, seen);
    if (child === invalid) return invalid;
    result[key] = child;
  }
  seen.delete(value);
  return result;
};
const childrenOf = values => {
  const out = [];
  const add = (value, depth) => {
    if (depth > limits.depth) tooLarge();
    if (Array.isArray(value)) { for (const child of value) add(child, depth + 1); return; }
    if (value === null || value === undefined || typeof value === 'boolean') return;
    if (typeof value === 'number' || typeof value === 'string') out.push(String(value).slice(0, limits.stringChars));
    else if (value && typeof value === 'object') out.push(value);
    else throw new Error('Invalid program child');
    if (out.length > limits.nodes) tooLarge();
  };
  for (const value of values) add(value, 0);
  return out;
};
const h = (type, props, ...children) => {
  if (type === Fragment) return childrenOf(children);
  if (!components.has(type)) throw new Error('Unknown component ' + String(type).slice(0, 100));
  const clean = Object.create(null);
  for (const [key, value] of Object.entries(props || {})) {
    if (key === 'key' || !/^[A-Za-z][A-Za-z0-9]{0,40}$/.test(key)) continue;
    if (typeof value === 'function') {
      // IDs are never reused: a control from a previously posted tree cannot call a new closure.
      const id = ++nextHandler;
      collecting.set(id, value);
      clean[key] = { $fn: id };
    } else {
      const safe = jsonValue(value);
      if (safe !== invalid) clean[key] = safe;
    }
  }
  return { t: type, p: clean, c: childrenOf(children) };
};
const error = cause => send({ type: 'error', rev: revision, message: String(cause && cause.message || 'The program failed').slice(0, 500) });
const validate = nodes => {
  let count = 0;
  const visit = (node, depth) => {
    if (++count > limits.nodes || depth > limits.depth) tooLarge();
    if (typeof node === 'string') { if (node.length > limits.stringChars) tooLarge(); return node; }
    if (!node || Object.keys(node).sort().join(',') !== 'c,p,t' || !components.has(node.t)
      || !node.p || Array.isArray(node.p) || typeof node.p !== 'object' || !Array.isArray(node.c)) throw new Error('Invalid program tree');
    const props = Object.create(null);
    for (const [key, value] of Object.entries(node.p)) {
      const safe = jsonValue(value);
      if (!/^[A-Za-z][A-Za-z0-9]{0,40}$/.test(key) || safe === invalid) throw new Error('Invalid program prop');
      if (safe && typeof safe === 'object' && Object.keys(safe).join(',') === '$fn'
        && (!Number.isSafeInteger(safe.$fn) || safe.$fn < 0)) throw new Error('Invalid program handler');
      props[key] = safe;
    }
    return { t: node.t, p: props, c: Array.from(node.c, child => visit(child, depth + 1)) };
  };
  const clean = Array.from(nodes, node => visit(node, 0));
  if (new TextEncoder().encode(JSON.stringify(clean)).length > limits.treeBytes) tooLarge();
  return clean;
};
const render = () => {
  queued = false;
  if (!program) return;
  try {
    let rerenders = 0, nodes;
    do {
      pending = false;
      cursor = 0;
      collecting = new Map();
      rendering = true;
      const result = program(h, useState, Fragment, ...shadowed.map(() => undefined));
      if (!Array.isArray(result)) throw new Error('The program must return an array');
      nodes = childrenOf(result);
      rendering = false;
      if (pending && ++rerenders > limits.rerenders) throw new Error('The program rendered too many times');
    } while (pending);
    nodes = validate(nodes);
    trees.push(collecting);
    if (trees.length > limits.liveTrees) trees.shift();
    send({ type: 'tree', rev: revision, nodes });
  } catch (cause) { error(cause); }
  finally { rendering = false; pending = false; }
};
const useState = initial => {
  const slot = cursor++;
  if (slot >= slots.length) slots.push(typeof initial === 'function' ? initial() : initial);
  return [slots[slot], value => {
    const next = typeof value === 'function' ? value(slots[slot]) : value;
    if (Object.is(next, slots[slot])) return;
    slots[slot] = next;
    if (rendering) { pending = true; return; }
    if (!queued) {
      queued = true;
      send({ type: 'busy', rev: revision });
      enqueue(render);
    }
  }];
};
scope.onmessage = ({ data }) => {
  request = data.request;
  if (data.type === 'run') {
    if (data.rev < revision) { send({ type: 'ignored', rev: revision }); return; }
    revision = data.rev;
    // Code that does not compile leaves the drawn program answering its controls.
    try { program = compile('h', 'useState', 'Fragment', ...shadowed, data.code); }
    catch (cause) { error(cause); return; }
    render();
  } else if (data.type === 'event') {
    const seen = trees.findIndex(handlers => handlers.has(data.handler));
    if (seen < 0) { render(); return; }
    // The host draws trees in order, so nothing older than this one is on screen any more.
    trees.splice(0, seen);
    const handler = trees[0].get(data.handler);
    try {
      // Setters inside a handler coalesce into the single render after it returns.
      rendering = true;
      handler(...data.args);
      rendering = false;
      render();
    } catch (cause) { rendering = false; pending = false; error(cause); }
  }
};
})();
`;

/** No DOM renderer lives here. Only this trusted frame can communicate with the host. */
export const ANSWER_UI_SANDBOX_HTML = `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${COMPONENT_SANDBOX_CSP}">
</head><body><script>
(() => {
  'use strict';
  const workerSource = ${JSON.stringify(workerSource)};
  const limits = ${JSON.stringify(ANSWER_UI_LIMITS)};
  const programs = new Map();
  let channel = null;
  let request = 0;
  const send = message => parent.postMessage({ ...message, channel: channel || '' }, '*');
  const stop = program => {
    clearTimeout(program.timer);
    program.timer = null;
    program.worker?.terminate();
    program.worker = null;
    program.active = null;
    program.queue = [];
  };
  const fail = (id, program, message) => {
    const rev = program.rev;
    stop(program);
    // Whatever was still waiting went with the worker.
    program.answered = program.seq;
    send({ type: 'answer-ui:error', program: id, rev, seq: program.answered, message });
  };
  const watch = (id, program) => {
    if (program.timer) return;
    program.timer = setTimeout(() => {
      program.timer = null;
      fail(id, program, 'The program took too long');
    }, limits.runMs);
  };
  const dispatch = (id, program) => {
    if (!program.worker || program.active || !program.queue.length) return;
    program.active = program.queue.shift();
    watch(id, program);
    program.worker.postMessage(program.active);
  };
  const start = (id, program) => {
    const url = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }));
    try { program.worker = new Worker(url); }
    finally { URL.revokeObjectURL(url); }
    const worker = program.worker;
    worker.onerror = event => { event.preventDefault(); if (program.worker === worker) fail(id, program, 'The program failed'); };
    worker.onmessage = ({ data }) => {
      if (program.worker !== worker || !data || typeof data !== 'object') return;
      if (data.type === 'busy') { watch(id, program); return; }
      if (!['tree', 'error', 'ignored'].includes(data.type)) return;
      // An async render from an older operation cannot finish a newer operation's watchdog.
      if (program.active && data.request !== program.active.request) return;
      clearTimeout(program.timer);
      program.timer = null;
      program.answered = program.active?.seq ?? program.answered;
      program.active = null;
      if (data.type === 'tree') send({ type: 'answer-ui:tree', program: id, rev: data.rev, seq: program.answered, nodes: data.nodes });
      if (data.type === 'error') send({ type: 'answer-ui:error', program: id, rev: data.rev, seq: program.answered, message: String(data.message).slice(0, 500) });
      dispatch(id, program);
    };
  };
  addEventListener('message', event => {
    const message = event.data;
    if (event.source !== parent || !message || typeof message !== 'object'
      || !['answer-ui:run','answer-ui:event','answer-ui:drop'].includes(message.type)
      || typeof message.channel !== 'string' || !message.channel || message.channel.length > 128
      || typeof message.program !== 'string' || !message.program || message.program.length > 512) return;
    if (channel === null) channel = message.channel;
    if (message.channel !== channel) return;
    const id = message.program;
    let program = programs.get(id);
    if (message.type === 'answer-ui:drop') {
      if (program) stop(program);
      programs.delete(id);
      return;
    }
    if (message.type === 'answer-ui:run') {
      if (!Number.isSafeInteger(message.rev) || message.rev < 0 || typeof message.code !== 'string') return;
      if (program && message.rev < program.rev) return;
      if (!program) { program = { worker: null, rev: -1, seq: 0, answered: 0, timer: null, active: null, queue: [] }; programs.set(id, program); }
      program.rev = message.rev;
      // Compiled JSX may be larger than the source fence; still bound the worker input.
      if (message.code.length > limits.treeBytes) { send({ type: 'answer-ui:error', program: id, rev: program.rev, seq: program.answered, message: 'The program is too large' }); return; }
      try { if (!program.worker) start(id, program); }
      catch (_) { fail(id, program, 'The program could not start'); return; }
      // While running, only the newest streamed source needs to be queued.
      program.queue = program.queue.filter(item => item.type !== 'run');
      program.queue.push({ type: 'run', request: ++request, rev: message.rev, code: message.code });
    } else {
      if (!program?.worker || !Number.isSafeInteger(message.handler) || message.handler < 0 || !Array.isArray(message.args)
        || !Number.isSafeInteger(message.seq) || message.seq <= program.seq) return;
      program.seq = message.seq;
      const last = program.queue.at(-1);
      // A control reports its whole value, so a newer one replaces one still waiting. A click carries none: each counts.
      if (last?.type === 'event' && last.handler === message.handler && message.args.length) {
        last.args = message.args;
        last.seq = message.seq;
      } else if (program.queue.length >= 100) {
        last.seq = message.seq;
      } else {
        program.queue.push({ type: 'event', request: ++request, rev: program.rev, seq: message.seq, handler: message.handler, args: message.args });
      }
    }
    dispatch(id, program);
  });
  send({ type: 'answer-ui:ready' });
})();
</script></body></html>`;
