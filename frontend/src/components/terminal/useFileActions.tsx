import { useMemo } from 'react';
import { toast } from 'sonner';
import type { MenuItem } from '../ContextMenu';
import { getElectron } from '../../lib/electronBridge';
import { copyText } from '../../lib/clipboard';
import { formatBytes } from '../../lib/formatBytes';
import { useChatActions } from '../../state/chatStore';
import { useCommandKey } from '../../state/keymapDisplay';
import { useDiffViewPrefs } from '../../state/prefs';
import type { FileView, ShownFile } from './FileFrame';
import { CheckIcon } from './icons';
import { openPaneFind } from './usePaneFindCommand';

/** The name at the end of a path. */
export function fileNameOf(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** The folder a path is in, from the workspace's own folder when it is inside it. */
export function fileFolderOf(path: string, cwd: string | undefined): string {
  const folder = path.slice(0, Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'), 0));
  const root = cwd?.replace(/[\\/]$/, '');
  if (!root || (folder !== root && !folder.startsWith(`${root}/`) && !folder.startsWith(`${root}\\`))) return folder;
  return folder.slice(root.length + 1);
}

export function copyFilePath(path: string): void {
  void copyText(path).then((copied) => { if (copied) toast.success('Path copied'); else toast.error('Couldn’t copy the path.'); });
}

/** What the ⋯ menu of a file does, in the File pane and the Files pane. */
export function useFileActions({ paneId, path, hostPath, view, reload }: {
  paneId: string;
  path: string;
  /** Where the file is on this machine; null when it is on another. */
  hostPath: string | null;
  /** The view on screen; null while nothing is. */
  view: FileView | null;
  reload: () => void;
}): MenuItem[] {
  const { focusPane } = useChatActions();
  const { wrap, set } = useDiffViewPrefs();
  const findKeys = useCommandKey()('pane.find');
  return useMemo(() => {
    const openPath = getElectron()?.openPath;
    return [
      { id: 'copy-path', label: 'Copy path', run: () => copyFilePath(hostPath ?? path) },
      ...(view === 'markdown' || view === 'source' ? [{ id: 'find', label: 'Find', keys: findKeys, run: () => { focusPane(paneId); openPaneFind(paneId); } }] : []),
      ...(view === 'source' ? [{ id: 'wrap', label: 'Wrap lines', glyph: wrap ? <CheckIcon size="sm" /> : undefined, run: () => set({ wrap: !wrap }) }] : []),
      { id: 'reload', label: 'Reload', run: reload },
      ...(hostPath && openPath ? [{ id: 'open-externally', label: 'Open externally', run: () => { void openPath(hostPath); } }] : []),
    ];
  }, [paneId, path, hostPath, view, reload, focusPane, wrap, set, findKeys]);
}

function savedAt(at: number): string {
  const date = new Date(at);
  const clock = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return clock;
  if (date.getFullYear() === now.getFullYear()) return `${date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${clock}`;
  return date.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

export function countLines(text: string): number {
  let lines = 1;
  for (let index = text.indexOf('\n'); index >= 0; index = text.indexOf('\n', index + 1)) lines += 1;
  return lines;
}

/** Lines or pixels, size and when it was saved. */
export function fileFacts(file: ShownFile & { size: number; modifiedAt: number }): string {
  const lines = file.format === 'text' ? countLines(file.content) : 0;
  return [
    file.format === 'text' ? `${lines.toLocaleString('en-US')} ${lines === 1 ? 'line' : 'lines'}`
      : file.imageSize ? `${file.imageSize.width} × ${file.imageSize.height}` : null,
    formatBytes(file.size, { empty: '0 B' }),
    savedAt(file.modifiedAt),
  ].filter(Boolean).join(' · ');
}
