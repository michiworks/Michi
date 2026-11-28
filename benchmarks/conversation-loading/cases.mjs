import { readFile } from 'node:fs/promises';

export async function readCases(file) {
  if (!file) throw new Error('Set MICHI_BENCH_CASES to the case JSON for the supplied snapshot.');
  const cases = JSON.parse(await readFile(file, 'utf8'));
  const text = value => typeof value === 'string' && value.trim().length > 0;
  for (const name of ['big', 'control', 'small']) {
    const item = cases[name];
    if (!text(item?.folder) || !text(item.title)) throw new Error(`${name} needs a sidebar folder and title.`);
    if (name !== 'small' && (!text(item.workspace) || !text(item.tree) ||
        !Array.isArray(item.messageIds) || !item.messageIds.length || !item.messageIds.every(text))) {
      throw new Error(`${name} needs workspace, tree and visible messageIds.`);
    }
  }
  return cases;
}

export function messagesPath({ workspace, tree }) {
  return `/api/workspaces/${encodeURIComponent(workspace)}/trees/${encodeURIComponent(tree)}/messages`;
}
