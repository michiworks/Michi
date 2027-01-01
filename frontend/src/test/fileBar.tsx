import { vi } from 'vitest';
import { FileNotice } from '../components/terminal/FileBarParts';
import { useFilePaneBar, type FilePaneBar } from '../components/terminal/filePaneBar';

/** A bar as a Markdown file's pane publishes it, for the tests of what draws it. */
export const fileBar = (patch: Partial<FilePaneBar> = {}): FilePaneBar => ({
  name: 'plan.md', folder: 'docs/design', path: 'docs/design/plan.md',
  source: { on: false, toggle: vi.fn() }, reload: vi.fn(),
  actions: [{ id: 'copy-path', label: 'Copy path', run: vi.fn() }], facts: '12 lines', ...patch,
});

/** What a File pane gives the bar above it, for its tests: the notice, Source, each menu action as a button, the facts. */
export function FileBar({ id }: { id: string }) {
  const bar = useFilePaneBar(id);
  if (!bar) return null;
  return (
    <div data-testid="file-bar" data-notice={bar.notice}>
      <span data-testid="file-bar-place">{`${bar.name}|${bar.folder}|${bar.path}`}</span>
      <FileNotice bar={bar} />
      {bar.source && <button type="button" aria-pressed={bar.source.on} onClick={bar.source.toggle}>Source</button>}
      {bar.actions.map((action) => <button key={action.id} type="button" onClick={action.run}>{action.label}</button>)}
      <span data-testid="file-bar-facts">{bar.facts}</span>
    </div>
  );
}
