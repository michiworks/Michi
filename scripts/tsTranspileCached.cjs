'use strict';
// ts-node/register/transpile-only for the test scripts, with its output kept between runs: each test file runs
// in its own process, which otherwise transpiles every source file it loads again (4 of a 5 second run).
//
// A transpile-only output depends on one file's text and path, the compiler options and the two versions, so an
// entry is used only when all of them match. A file has one entry per set of options, replaced when its text
// changes, in <repo>/node_modules/.cache/ts-transpile; deleting that directory is always safe.
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');

// The tested package's own ts-node, as `--require ts-node/register` finds it, and what that ts-node depends on.
const fromPackage = createRequire(path.join(process.cwd(), 'package.json'));
const fromTsNode = createRequire(fromPackage.resolve('ts-node'));
const service = fromPackage('ts-node').register({ transpileOnly: true });
const directory = path.join(__dirname, '../node_modules/.cache/ts-transpile');
const setup = JSON.stringify([service.ts.version, fromPackage('ts-node/package.json').version, service.config.options]);
const sha256 = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const transpile = service.compile;
const outputs = new Map();

/** The entry's output when its first line is `key`, else null. */
function readEntry(entry, key) {
  try {
    const text = fs.readFileSync(entry, 'utf8');
    return text.startsWith(`${key}\n`) ? text.slice(key.length + 1) : null;
  } catch {
    return null;
  }
}

/** Test processes run side by side: an entry appears whole, by rename. One that cannot be written is only slower. */
function writeEntry(entry, text) {
  const partial = `${entry}.${process.pid}`;
  try {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(partial, text);
    fs.renameSync(partial, entry);
  } catch {
    try { fs.rmSync(partial, { force: true }); } catch { /* It was never made. */ }
  }
}

service.compile = (code, fileName, ...rest) => {
  const entry = path.join(directory, `${sha256(setup, fileName)}.js`);
  const key = sha256(setup, fileName, code);
  let output = readEntry(entry, key);
  if (output === null) {
    output = transpile(code, fileName, ...rest);
    writeEntry(entry, `${key}\n${output}`);
  }
  outputs.set(fileName, output);
  return output;
};

// ts-node maps stack traces to the .ts lines from the outputs it made itself; this adds those read from the cache.
fromTsNode('@cspotcode/source-map-support')
  .install({ environment: 'node', retrieveFile: (file) => outputs.get(file) ?? '' });
