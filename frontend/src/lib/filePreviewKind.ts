import { fileKindForPath } from 'michi-shared';

export type FilePreviewKind = 'text' | 'markdown' | 'html' | 'image' | 'pdf';

const textExtensions = new Set(`txt log rst adoc tex json jsonc jsonl ndjson yaml yml toml xml ini cfg conf properties csv tsv
css scss sass less svg vue svelte js jsx mjs cjs ts tsx mts cts py rb go rs java kt kts swift c h cc cpp hpp cs php scala lua sql
sh bash zsh fish ps1 bat cmd cmake gradle tf tfvars proto graphql gql diff patch`.split(/\s+/));
const textNames = new Set(['readme', 'license', 'changelog', 'makefile', 'dockerfile', 'containerfile', 'jenkinsfile', '.gitignore', '.gitattributes', '.dockerignore', '.editorconfig', '.env']);

/** Decide the default viewer from the filename, before reading any bytes. */
export function filePreviewKind(path: string): FilePreviewKind | null {
  const name = path.split(/[\\/]/).pop()?.toLowerCase() ?? '';
  if (textNames.has(name) || name.startsWith('.env.') || name.startsWith('dockerfile.')) return 'text';
  const extension = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : '';
  const kind = fileKindForPath(name);
  if (kind !== 'file') return kind;
  if (extension === 'pdf') return 'pdf';
  return textExtensions.has(extension) ? 'text' : null;
}
