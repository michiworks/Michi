/**
 * The package stays a package: its source imports only itself, michi-shared and Node's built-ins,
 * reads no process state a host should hand it, and its diff logic (michi-review/diff) is safe in a
 * browser.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';

const SRC = path.join(__dirname, '..', 'src');
const files = (dir: string): string[] => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : [])
  .flatMap((entry) => (entry.isDirectory() ? files(path.join(dir, entry.name)) : entry.name.endsWith('.ts') ? [path.join(dir, entry.name)] : []));
const specifiers = (source: string) => [...source.matchAll(/^\s*(?:import|export)\s[^'";]*?from\s+'([^']+)'/gm)].map((match) => match[1]!);
/** The source without comments, so a doc comment may name what the code must not do. */
const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

describe('package boundary', () => {
  test('imports only itself, michi-shared and node: built-ins', () => {
    for (const file of files(SRC)) {
      for (const spec of specifiers(fs.readFileSync(file, 'utf8'))) {
        if (spec === 'michi-shared' || spec.startsWith('node:')) continue;
        assert.ok(spec.startsWith('.'), `${path.relative(SRC, file)} imports ${spec}`);
        const target = path.resolve(path.dirname(file), spec);
        assert.ok(target.startsWith(SRC + path.sep), `${path.relative(SRC, file)} reaches outside the package: ${spec}`);
      }
    }
  });

  test('reads no environment, arguments or working directory of the process', () => {
    for (const file of files(SRC)) {
      assert.equal(/\bprocess\.(env|argv|cwd|chdir)\b/.test(code(fs.readFileSync(file, 'utf8'))), false, path.relative(SRC, file));
    }
  });

  test('the diff logic imports nothing but itself and shared types', () => {
    const diff = path.join(SRC, 'diff');
    for (const file of files(diff)) {
      const source = fs.readFileSync(file, 'utf8');
      for (const spec of specifiers(source)) {
        if (spec.startsWith('.')) {
          assert.ok(path.resolve(path.dirname(file), spec).startsWith(diff + path.sep), `${path.relative(SRC, file)} imports ${spec}`);
          continue;
        }
        assert.equal(spec, 'michi-shared', `${path.relative(SRC, file)} imports ${spec}`);
      }
      for (const match of source.matchAll(/^\s*import\s+(type\s+)?[^'";]*from\s+'michi-shared'/gm)) {
        assert.ok(match[1], `${path.relative(SRC, file)} imports a value from michi-shared`);
      }
    }
  });
});
