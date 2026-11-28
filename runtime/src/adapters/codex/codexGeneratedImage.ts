import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { imageMimeType } from '../../core/attachments';
import { resolveShowImage, SHOW_IMAGE_MAX_BYTES, type ShowImageResult } from '../../core/showImage';

const GENERATED_DIR = 'generated_images';
const DEST_DIR = path.join('.attachments', 'codex-images');

/**
 * An image Codex generated sits under its own home (…/generated_images/…),
 * which is outside the workspace and, for an ephemeral session, deleted later.
 * The chat can only show files inside the workspace, so the bytes are copied
 * into `<cwd>/.attachments/codex-images/` (the folder /files serves) and the
 * copy is validated as show_image does. Synchronous, so the image lands before
 * the turn ends. No environment reads: `savedPath` is absolute.
 */
export function importCodexGeneratedImage(cwd: string, itemId: string, savedPath: string): ShowImageResult {
  try {
    if (!path.isAbsolute(savedPath)) return { ok: false, error: 'saved path is not absolute' };
    if (!path.dirname(savedPath).split(/[\\/]+/).includes(GENERATED_DIR)) {
      return { ok: false, error: `saved path is not under ${GENERATED_DIR}` };
    }
    let real: string;
    try { real = fs.realpathSync(savedPath); } catch { return { ok: false, error: 'file not found' }; }
    // A link inside generated_images must not lead out of it.
    if (!path.dirname(real).split(/[\\/]+/).includes(GENERATED_DIR)) return { ok: false, error: 'saved file resolves outside generated_images' };
    const mimeType = imageMimeType(real);
    if (!mimeType) return { ok: false, error: `unsupported image type: ${path.extname(real) || '(none)'}` };

    const fd = fs.openSync(real, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    let bytes: Buffer;
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile()) return { ok: false, error: 'not a regular file' };
      if (stat.size > SHOW_IMAGE_MAX_BYTES) return { ok: false, error: `image is ${stat.size} bytes, over the display limit` };
      bytes = Buffer.alloc(stat.size);
      let read = 0;
      while (read < bytes.length) {
        const n = fs.readSync(fd, bytes, read, bytes.length - read, read);
        if (n === 0) break;
        read += n;
      }
      bytes = bytes.subarray(0, read);
    } finally {
      fs.closeSync(fd);
    }

    const realCwd = fs.realpathSync(cwd);
    const attachments = path.join(cwd, '.attachments');
    // A redirected .attachments (a symlink out of the workspace) is refused before anything is made in it.
    fs.mkdirSync(attachments, { recursive: true });
    if (fs.realpathSync(attachments) !== path.join(realCwd, '.attachments')) {
      return { ok: false, error: 'attachment folder is redirected' };
    }
    fs.mkdirSync(path.join(cwd, DEST_DIR), { recursive: true });
    const destDir = fs.realpathSync(path.join(cwd, DEST_DIR));
    if (destDir !== path.join(realCwd, DEST_DIR)) return { ok: false, error: 'attachment folder is redirected' };

    const name = `${itemId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 100) || 'image'}${path.extname(real).toLowerCase()}`;
    const dest = path.join(destDir, name);
    // The folder was checked by path, and a chat in workspace-write mode can swap it for a link
    // while this runs. So nothing is unlinked or written to `dest` directly: the bytes go to a
    // fresh temp name, the folders are checked again, and a rename replaces `dest` (a link left
    // there is replaced, never followed).
    const tmp = path.join(destDir, `.${crypto.randomBytes(8).toString('hex')}.tmp`);
    try {
      fs.writeFileSync(tmp, bytes, { flag: 'wx' });
      if (fs.realpathSync(attachments) !== path.join(realCwd, '.attachments')
        || fs.realpathSync(path.join(cwd, DEST_DIR)) !== destDir) {
        return { ok: false, error: 'attachment folder is redirected' };
      }
      fs.renameSync(tmp, dest);
    } finally {
      try { fs.unlinkSync(tmp); } catch { /* renamed, or never written */ }
    }
    return resolveShowImage(cwd, path.join(DEST_DIR, name));
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}
