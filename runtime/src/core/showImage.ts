import * as fs from "node:fs";
import * as path from "node:path";
import { imageMimeType } from "./attachments";
import { imageSize } from "./imageSize";
import { isWithinRoot, resolveWithinCwd, PathSandboxError } from "./pathSandbox";
import type { ShownImage } from "../contract/mcp";

export type { ShownImage };

/**
 * Max bytes a single image may be to display via show_image / the /files serve
 * route, and the Pi `read` tool's per-image cap, so the image paths agree. Shared by
 * `resolveShowImage` here, the serve route in routes/files.ts and agents/tools/read.ts.
 */
export const SHOW_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

export type ShowImageResult =
  | ({ ok: true } & ShownImage)
  | { ok: false; error: string };

/** A resolved image without its `ok` tag, as onShowImage callbacks return it. */
export function shownImage(result: Extract<ShowImageResult, { ok: true }>): ShownImage {
  const { relPath, mimeType, size, width, height } = result;
  return { relPath, mimeType, size, ...(width !== undefined && height !== undefined ? { width, height } : {}) };
}

/** The image host event's payload for a shown image. */
export function imageEventPayload(shown: ShownImage, caption: string | undefined) {
  return {
    path: shown.relPath,
    caption,
    mimeType: shown.mimeType,
    size: shown.size,
    ...(shown.width !== undefined && shown.height !== undefined ? { width: shown.width, height: shown.height } : {}),
  };
}

/**
 * Validate `inputPath` (relative to or absolute within `cwd`) as a servable
 * image. Returns the cwd-relative path + mimeType, or an error. Display-only:
 * never feeds Claude's context. SVG is excluded (can carry script → XSS).
 */
export function resolveShowImage(cwd: string, inputPath: string): ShowImageResult {
  if (typeof inputPath !== "string" || inputPath.trim() === "") {
    return { ok: false, error: "path is required" };
  }
  let abs: string;
  try {
    abs = resolveWithinCwd(inputPath, cwd); // resolve + assert inside cwd
  } catch (err) {
    if (err instanceof PathSandboxError) {
      return { ok: false, error: `path is outside the workspace: ${inputPath}` };
    }
    return { ok: false, error: (err as Error).message };
  }
  // Defeat symlink-escape: realpath, then re-assert inside cwd.
  let real: string;
  try {
    real = fs.realpathSync(abs);
  } catch {
    return { ok: false, error: `file not found: ${inputPath}` };
  }
  const realCwd = fs.realpathSync(cwd);
  if (!isWithinRoot(real, realCwd)) {
    return { ok: false, error: `path is outside the workspace: ${inputPath}` };
  }
  const stat = fs.statSync(real);
  if (!stat.isFile()) return { ok: false, error: "not a regular file" };
  if (stat.size > SHOW_IMAGE_MAX_BYTES) {
    return {
      ok: false,
      error: `image is ${stat.size} bytes, exceeds the ${SHOW_IMAGE_MAX_BYTES}-byte display limit`,
    };
  }

  const mimeType = imageMimeType(real);
  if (!mimeType) {
    const ext = path.extname(real).toLowerCase();
    return { ok: false, error: `unsupported image type: ${ext || "(none)"}` };
  }
  // The /files route rejects backslashes, so Windows paths must use `/`.
  const relPath = path.relative(realCwd, real).split(path.sep).join("/");
  const dims = readImageSize(real, mimeType);
  return { ok: true, relPath, mimeType, size: stat.size, ...dims };
}

function readImageSize(file: string, mimeType: string) {
  try {
    return imageSize(fs.readFileSync(file), mimeType);
  } catch {
    return undefined;
  }
}
