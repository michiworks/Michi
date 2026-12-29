import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** A project of its own, so its cache is not this checkout's. */
function project(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'michi-ts-transpile-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'node_modules'));
  copyFileSync(join(ROOT, 'scripts/tsTranspileCached.cjs'), join(root, 'scripts/tsTranspileCached.cjs'));
  for (const name of ['ts-node', 'typescript']) symlinkSync(join(ROOT, 'node_modules', name), join(root, 'node_modules', name), 'junction');
  writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { module: 'commonjs', target: 'es2020' } }));
  const cache = join(root, 'node_modules/.cache/ts-transpile');
  return {
    cache,
    entries: () => readdirSync(cache),
    source: (text) => writeFileSync(join(root, 'main.ts'), text),
    run: () => spawnSync(process.execPath, ['--require', './scripts/tsTranspileCached.cjs', 'main.ts'], { cwd: root, encoding: 'utf8' }),
  };
}

test('a second run reads the stored output, and an edited file is transpiled again in its place', (t) => {
  const { cache, entries, source, run } = project(t);
  source("const word: string = 'first';\nconsole.log(word);\n");
  assert.equal(run().stdout, 'first\n');
  const [entry] = entries();
  assert.equal(entries().length, 1);

  // Only a run that reads the entry prints what was put into it.
  const stored = join(cache, entry);
  writeFileSync(stored, readFileSync(stored, 'utf8').replace("'first'", "'stored'"));
  assert.equal(run().stdout, 'stored\n');

  source("const word: string = 'second';\nconsole.log(word);\n");
  assert.equal(run().stdout, 'second\n');
  assert.deepEqual(entries(), [entry]);
});

test('an error keeps its TypeScript line when the output comes from the cache', (t) => {
  const { source, run } = project(t);
  source("interface Gone {\n  a: string;\n}\n\nexport const kept: Gone = { a: '' };\nthrow new Error('here');\n");
  const [fresh, cached] = [run(), run()];
  assert.match(fresh.stderr, /main\.ts:6:7/);
  assert.equal(cached.stderr, fresh.stderr);
});

test('a damaged entry is replaced, and a cache that cannot be written does not fail the run', (t) => {
  const { cache, entries, source, run } = project(t);
  source("console.log('ok' as string);\n");
  run();
  writeFileSync(join(cache, entries()[0]), 'half an entr');
  assert.equal(run().stdout, 'ok\n');
  assert.match(readFileSync(join(cache, entries()[0]), 'utf8'), /console\.log/);

  rmSync(cache, { recursive: true });
  writeFileSync(cache, 'a file where the directory goes');
  const blocked = run();
  assert.equal(blocked.stdout, 'ok\n', blocked.stderr);
});
