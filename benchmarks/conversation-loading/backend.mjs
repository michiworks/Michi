import { fork } from 'node:child_process';
import { createHash, randomInt } from 'node:crypto';
import { constants } from 'node:fs';
import { access, chmod, copyFile, mkdir, mkdtemp, open, readFile, realpath, rename, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { findOpenPort } from '../../scripts/find-open-port.mjs';

export async function checkSnapshot(snapshot) {
  if (!snapshot) throw new Error('Set MICHI_BENCH_DB to a standalone SQLite backup.');
  const wal = await stat(`${snapshot}-wal`).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (wal?.size) throw new Error('The snapshot has pending WAL data. Make a standalone SQLite backup.');
  const file = await open(snapshot, 'r');
  try {
    const signature = Buffer.alloc(16);
    await file.read(signature, 0, signature.length, 0);
    if (signature.toString() !== 'SQLite format 3\0') throw new Error('The snapshot is not a SQLite database.');
  } finally {
    await file.close();
  }
}

// Each batch owns the fork, the database copy and its stable browser origin across a restart.
export async function withBackend({ checkout, snapshot, signal, executable }, measure) {
  const server = path.join(checkout, 'backend/dist/server.js');
  await Promise.all([access(server), access(path.join(checkout, 'frontend/build/index.html')), checkSnapshot(snapshot)]);
  const electron = executable ?? createRequire(import.meta.url)('electron');
  const port = await findOpenPort(randomInt(20000, 50000));
  const url = `http://127.0.0.1:${port}`;
  const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'michi-conversation-bench-')));
  const data = path.join(scratch, 'data');
  const db = path.join(data, 'data.db');
  const expectedId = createHash('sha256').update(data).digest('hex').slice(0, 16);
  let child, closed;
  const terminate = () => child?.kill('SIGTERM');

  async function start() {
    signal?.throwIfAborted();
    const log = await open(path.join(scratch, 'backend.log'), 'a');
    try {
      child = fork(server, [], {
        cwd: checkout, execPath: electron, execArgv: [], stdio: ['ignore', log.fd, log.fd, 'ipc'],
        env: {
          HOME: scratch, USERPROFILE: scratch, PATH: process.env.PATH, USER: process.env.USER,
          TMPDIR: tmpdir(), LANG: 'en_US.UTF-8', ELECTRON_RUN_AS_NODE: '1', NODE_ENV: 'production',
          PORT: String(port), MICHI_BIND_HOST: '127.0.0.1', MICHI_REMOTE_ACCESS: '0',
          MICHI_DATA_DIR: data, MICHI_CONFIG_DIR: path.join(scratch, 'config'), MICHI_LOG_DIR: path.join(scratch, 'logs'),
          MICHI_SCHEDULED_JOBS: '0', MICHI_DISABLE_COMPANION: '1', MICHI_ENABLED_RUNTIMES: 'claude',
          MICHI_CLAUDE_POOL_DISABLED: '1', MICHI_METRICS: '0',
        },
      });
      let reason;
      child.once('error', error => { reason = error.message; });
      closed = new Promise(resolve => child.once('close', (code, sig) => resolve(reason ?? sig ?? code)));
    } finally {
      await log.close();
    }
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      signal?.throwIfAborted();
      if (!child.pid || child.exitCode !== null || child.signalCode) {
        const status = await closed;
        const diagnostics = (await readFile(path.join(scratch, 'backend.log'), 'utf8')).trim().slice(-2500);
        throw new Error(`Benchmark backend failed to start (${status}) in ${checkout}\n${diagnostics}`);
      }
      const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1000) }).catch(() => null);
      if (response?.ok) {
        const health = await response.json();
        if (health.service !== 'michi-backend' || health.serverId !== expectedId) {
          throw new Error('Health response came from a different backend.');
        }
        return;
      }
      await sleep(100, undefined, { signal });
    }
    throw new Error(`Timed out starting the benchmark backend in ${checkout}`);
  }

  async function stop() {
    if (!child) return;
    terminate();
    const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
    try { await closed; } finally { clearTimeout(timer); child = undefined; }
  }

  async function restart() {
    await stop();
    // Reopen an identical database with a new inode for the cold restart measurement.
    await copyFile(db, `${db}.cold`, constants.COPYFILE_FICLONE);
    await rename(`${db}.cold`, db);
    await start();
  }

  signal?.addEventListener('abort', terminate);
  try {
    await Promise.all(['data', 'config', 'logs'].map(name => mkdir(path.join(scratch, name))));
    await copyFile(snapshot, db, constants.COPYFILE_FICLONE);
    await chmod(db, 0o600);
    await start();
    return await measure({ url, restart });
  } finally {
    signal?.removeEventListener('abort', terminate);
    await stop();
    await rm(scratch, { recursive: true, force: true });
  }
}
