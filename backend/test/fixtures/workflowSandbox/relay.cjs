// Started by fork(): runs the real sandbox (src/services/workflows/runner/worker.ts) in a worker thread of
// this new process and relays the parent's IPC messages to it, so a test can kill one process and restore
// a snapshot in another.
const path = require('node:path');
const fs = require('node:fs');
const { Worker } = require('node:worker_threads');

const runner = path.join(__dirname, '..', '..', '..', 'src', 'services', 'workflows', 'runner');
const worker = new Worker(path.join(runner, 'worker.ts'), {
  workerData: { wasmPath: require.resolve('quickjs-wasi/quickjs.wasm'), prelude: fs.readFileSync(path.join(runner, 'prelude.js'), 'utf8') },
  execArgv: ['--require', 'ts-node/register/transpile-only'],
});
process.on('message', (message) => worker.postMessage(message));
worker.on('message', (message) => process.send(message));
worker.on('error', (error) => process.send({ type: 'crash', error: String((error && error.stack) || error) }));
process.on('disconnect', () => process.exit(0));
