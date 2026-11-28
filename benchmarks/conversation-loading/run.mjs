import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { loadavg } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { repoRoot } from '../../scripts/lib/proc.mjs';
import { checkSnapshot, withBackend } from './backend.mjs';
import { readCases } from './cases.mjs';
import { measureAPI } from './api.mjs';
import { measureUI } from './ui.mjs';
import { explore, profileOpen } from './diagnostics.mjs';

const help = `npm run perf:conversation -- <ui|api|caps|profile|explore> [options] [current|variant ...]
  --batches N       Interleaved batches per build (default 1)
  --opens N         Cached switches per UI case (default 5)
  --delay-ms N      Hold big-tree reads after backend restart (default 0)
  --out DIRECTORY   New directory for results (default .artifacts/conversation-loading/run-*)
  MICHI_BENCH_DB points to a standalone SQLite backup. MICHI_BENCH_CASES names its case JSON.
  See benchmarks/conversation-loading/README.md for the format and checkout selection.`;

function integer(value, name, min) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min) throw new Error(`${name} must be an integer >= ${min}.`);
  return number;
}

async function run(signal) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    help: { type: 'boolean', short: 'h' }, batches: { type: 'string', default: '1' },
    opens: { type: 'string', default: '5' }, 'delay-ms': { type: 'string', default: '0' }, out: { type: 'string' },
  } });
  if (values.help || !positionals.length) return console.log(help);
  const [mode, ...names] = positionals;
  if (!['ui', 'api', 'caps', 'profile', 'explore'].includes(mode)) throw new Error(help);
  const batches = integer(values.batches, '--batches', 1);
  const opens = integer(values.opens, '--opens', 1);
  const delayMs = integer(values['delay-ms'], '--delay-ms', 0);
  const variants = names.length ? names : ['current'];
  if (new Set(variants).size !== variants.length) throw new Error('Each variant name must be unique.');
  const builds = variants.map(name => {
    if (!/^[a-z0-9][a-z0-9._@-]*$/i.test(name)) throw new Error(`Invalid variant name: ${name}`);
    if (name === 'current') return { name, checkout: path.resolve(process.env.MICHI_BENCH_CHECKOUT || repoRoot) };
    if (!process.env.MICHI_BENCH_BUILDS) throw new Error('Set MICHI_BENCH_BUILDS to the directory containing the prepared checkouts.');
    return { name, checkout: path.resolve(process.env.MICHI_BENCH_BUILDS, name) };
  });

  const snapshot = process.env.MICHI_BENCH_DB;
  await checkSnapshot(snapshot);
  const cases = mode === 'explore' ? undefined : await readCases(process.env.MICHI_BENCH_CASES);
  let out;
  if (values.out) {
    out = path.resolve(values.out);
    await mkdir(path.dirname(out), { recursive: true });
    await mkdir(out, { mode: 0o700 });
  } else {
    const base = path.join(repoRoot, '.artifacts/conversation-loading');
    await mkdir(base, { recursive: true, mode: 0o700 });
    out = await mkdtemp(path.join(base, 'run-'));
  }
  console.log(`Results: ${out}`);
  for (let batch = 1; batch <= batches; batch++) {
    for (const { name, checkout } of builds) {
      signal.throwIfAborted();
      const prefix = path.join(out, `${name}-${batch}`);
      console.log(`${mode} ${name} batch ${batch}/${batches}, load ${loadavg()[0].toFixed(1)}`);
      await withBackend({ checkout, snapshot, signal }, async ({ url, restart }) => {
        let result;
        if (mode === 'api' || mode === 'caps') {
          result = await measureAPI(mode, url, cases, signal);
        } else {
          const browser = await chromium.launch();
          const close = () => { void browser.close().catch(() => {}); };
          signal.addEventListener('abort', close);
          try {
            signal.throwIfAborted();
            if (mode === 'explore') return await explore(browser, url, `${prefix}.png`);
            if (mode === 'profile') return await profileOpen(browser, { url, cases, prefix });
            result = await measureUI(browser, { url, restart, cases, opens, delayMs });
          } finally {
            signal.removeEventListener('abort', close);
            await browser.close();
          }
        }
        await writeFile(`${prefix}.json`, JSON.stringify(result, null, 2) + '\n');
      });
    }
  }
}

const controller = new AbortController();
const interrupt = () => controller.abort(new Error('Benchmark interrupted.'));
process.once('SIGINT', interrupt);
process.once('SIGTERM', interrupt);
try {
  await run(controller.signal);
} catch (error) {
  console.error(error.message);
  process.exitCode = controller.signal.aborted ? 130 : 1;
} finally {
  process.removeListener('SIGINT', interrupt);
  process.removeListener('SIGTERM', interrupt);
}
