/**
 * What a path says about its file before anything is read: lockfiles and build output that the Review
 * pane folds by default (`generated`), and suffixes that never have a text diff (`binary`), so a CR
 * source spends no request on them.
 */

const LOCKFILES: ReadonlySet<string> = new Set([
  'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'Cargo.lock', 'Gemfile.lock',
  'poetry.lock', 'Pipfile.lock', 'composer.lock', 'go.sum', 'gradle.lockfile', 'packages.lock.json', 'flake.lock', 'uv.lock',
]);

const GENERATED_DIRS = /(^|\/)(dist|build|out|coverage|generated|__generated__|node_modules|vendor)\//;
const GENERATED_FILES = /(\.min\.(js|css)|\.bundle\.js|\.map|\.snap|\.pb\.go|_pb2\.py|\.g\.dart|\.generated\.[a-z]+)$/i;

/** Lockfiles, minified or bundled output, snapshots and generated code. */
export function isGeneratedPath(path: string): boolean {
  const base = path.slice(path.lastIndexOf('/') + 1);
  return LOCKFILES.has(base) || GENERATED_DIRS.test(path) || GENERATED_FILES.test(path);
}

const BINARY_SUFFIXES: ReadonlySet<string> = new Set([
  '.br', '.gz', '.zst', '.zip', '.tar', '.tgz', '.7z', '.bz2', '.xz', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp',
  '.tif', '.tiff', '.woff', '.woff2', '.ttf', '.otf', '.eot', '.pdf', '.wasm', '.so', '.dylib', '.dll', '.exe', '.jar', '.class',
  '.pyc', '.mp3', '.mp4', '.mov', '.webm', '.wav', '.sqlite', '.db', '.bin', '.dmg', '.lockb',
]);

/** A suffix whose diff is never text (images, fonts, archives, compiled code). */
export function hasBinarySuffix(path: string): boolean {
  const base = path.slice(path.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot > 0 && BINARY_SUFFIXES.has(base.slice(dot).toLowerCase());
}

/** Content with a NUL byte in its first 8000 bytes is binary, as git judges it. */
export function looksBinary(head: Buffer): boolean {
  return head.subarray(0, 8000).includes(0);
}
