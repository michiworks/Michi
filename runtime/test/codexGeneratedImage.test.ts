import { describe, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { importCodexGeneratedImage } from '../src/adapters/codex/codexGeneratedImage';
import { SHOW_IMAGE_MAX_BYTES } from '../src/core/showImage';

// 1x1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

function dirs(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-img-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, 'work');
  const home = path.join(root, 'codex-home', 'generated_images', 'thread');
  fs.mkdirSync(cwd, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  return { root, cwd, home };
}

describe('importCodexGeneratedImage', () => {
  it('copies the image into .attachments/codex-images and returns its workspace path', (t) => {
    const { cwd, home } = dirs(t);
    const saved = path.join(home, 'ig_1.png');
    fs.writeFileSync(saved, PNG);
    const result = importCodexGeneratedImage(cwd, 'ig/1', saved);
    assert.deepEqual(result, { ok: true, relPath: '.attachments/codex-images/ig_1.png', mimeType: 'image/png', size: PNG.length, width: 1, height: 1 });
    assert.deepEqual(fs.readFileSync(path.join(cwd, '.attachments/codex-images/ig_1.png')), PNG);
    // A repeat of the same item replaces the copy.
    assert.equal(importCodexGeneratedImage(cwd, 'ig/1', saved).ok, true);
  });

  it('refuses a path outside generated_images, a relative one, an SVG and an oversize file', (t) => {
    const { cwd, home, root } = dirs(t);
    const elsewhere = path.join(root, 'secret.png');
    fs.writeFileSync(elsewhere, PNG);
    assert.equal(importCodexGeneratedImage(cwd, 'a', elsewhere).ok, false);
    assert.equal(importCodexGeneratedImage(cwd, 'a', 'generated_images/x.png').ok, false);
    const svg = path.join(home, 'x.svg');
    fs.writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg"/>');
    assert.equal(importCodexGeneratedImage(cwd, 'b', svg).ok, false);
    const big = path.join(home, 'big.png');
    fs.writeFileSync(big, Buffer.alloc(SHOW_IMAGE_MAX_BYTES + 1));
    assert.equal(importCodexGeneratedImage(cwd, 'c', big).ok, false);
    assert.equal(fs.existsSync(path.join(cwd, '.attachments/codex-images/c.png')), false);
  });

  it('refuses a symlinked saved file', (t) => {
    const { cwd, home, root } = dirs(t);
    const target = path.join(root, 'target.txt');
    fs.writeFileSync(target, 'secret');
    const link = path.join(home, 'link.png');
    fs.symlinkSync(target, link);
    // realpath resolves the link to a .txt, which is not an image.
    assert.equal(importCodexGeneratedImage(cwd, 'd', link).ok, false);
    // Nor may a link to an image outside generated_images.
    const png = path.join(root, 'other.png');
    fs.writeFileSync(png, PNG);
    const pngLink = path.join(home, 'png-link.png');
    fs.symlinkSync(png, pngLink);
    assert.equal(importCodexGeneratedImage(cwd, 'd2', pngLink).ok, false);
    assert.equal(fs.readdirSync(cwd).includes('.attachments'), false);
  });

  it('refuses when .attachments leaves the workspace', (t) => {
    const { cwd, home, root } = dirs(t);
    const saved = path.join(home, 'ig.png');
    fs.writeFileSync(saved, PNG);
    const outside = path.join(root, 'outside');
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(cwd, '.attachments'));
    const result = importCodexGeneratedImage(cwd, 'e', saved);
    assert.equal(result.ok, false);
    assert.deepEqual(fs.readdirSync(outside), []);
  });

  it('writes nothing outside the workspace when the destination folder is swapped for a link mid-copy', (t) => {
    const { cwd, home, root } = dirs(t);
    const saved = path.join(home, 'ig_2.png');
    fs.writeFileSync(saved, PNG);
    const outside = path.join(root, 'outside');
    fs.mkdirSync(outside);
    const dest = path.join(cwd, '.attachments', 'codex-images');
    // The module under test reads fs live, so patch the real module object.
    const mutableFs = require('node:fs') as { writeFileSync: typeof fs.writeFileSync };
    const realWrite = mutableFs.writeFileSync;
    let swapped = false;
    mutableFs.writeFileSync = (...args: Parameters<typeof fs.writeFileSync>) => {
      if (!swapped && typeof args[0] === 'string' && args[0].startsWith(fs.realpathSync(dest))) {
        swapped = true;
        fs.renameSync(dest, `${dest}-moved`);
        fs.symlinkSync(outside, dest);
      }
      return realWrite(...args);
    };
    let result;
    try { result = importCodexGeneratedImage(cwd, 'ig_2', saved); } finally { mutableFs.writeFileSync = realWrite; }
    assert.equal(swapped, true);
    assert.equal(result.ok, false);
    assert.deepEqual(fs.readdirSync(outside), []);
  });

  it('replaces a link left at the destination without writing through it', (t) => {
    const { cwd, home, root } = dirs(t);
    const saved = path.join(home, 'ig_3.png');
    fs.writeFileSync(saved, PNG);
    const target = path.join(root, 'victim.txt');
    fs.writeFileSync(target, 'keep');
    fs.mkdirSync(path.join(cwd, '.attachments', 'codex-images'), { recursive: true });
    fs.symlinkSync(target, path.join(cwd, '.attachments', 'codex-images', 'ig_3.png'));
    assert.equal(importCodexGeneratedImage(cwd, 'ig_3', saved).ok, true);
    assert.equal(fs.readFileSync(target, 'utf8'), 'keep');
    assert.deepEqual(fs.readFileSync(path.join(cwd, '.attachments/codex-images/ig_3.png')), PNG);
    assert.deepEqual(fs.readdirSync(path.join(cwd, '.attachments/codex-images')), ['ig_3.png']);
  });
});
