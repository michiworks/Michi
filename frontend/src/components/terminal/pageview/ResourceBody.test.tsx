import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => ({
  fetch: vi.fn(),
  download: vi.fn(async () => undefined),
  openUrl: vi.fn(),
}));

vi.mock('../../../services/api/artifacts', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../../../services/api/artifacts')),
  fetchArtifactContent: H.fetch,
  downloadArtifactFile: H.download,
  artifactImageUrl: (workspaceId: string, path: string) => `/files/${workspaceId}/${path}`,
}));
vi.mock('../../../services/openUrl', () => ({ openPreferredUrl: H.openUrl }));
vi.mock('../../../state/prefs', () => ({ usePrefs: () => ({ prefs: { terminalPalette: 'graphite' } }) }));
vi.mock('../../MarkdownContent', () => ({
  default: ({ text, className }: { text: string; className?: string }) => <div data-testid="markdown" className={className}>{text}</div>,
}));

import { ArtifactReadError } from '../../../services/api/artifacts';
import { notifyPageChanged } from '../../../state/pages/pageEvents';
import { ResourceBody } from './ResourceBody';

const read = (content: string) => ({ content, path: 'x', basename: 'x', extension: 'md', size: content.length, modifiedAt: 1 });

describe('ResourceBody', () => {
  beforeEach(() => {
    H.fetch.mockReset();
    H.download.mockClear();
    H.openUrl.mockReset();
  });

  it('renders a Markdown file as FilePane does, or as written in source', async () => {
    H.fetch.mockResolvedValue(read('# Plan\n\nShip it.'));
    const view = render(<ResourceBody workspaceId="ws" source={{ kind: 'file', path: 'docs/plan.md' }} mode="full" />);
    const rendered = await screen.findByTestId('markdown');
    expect(rendered.textContent).toBe('# Plan\n\nShip it.');
    expect(rendered.className).toContain('prose');
    expect(rendered.className).toContain('wrap-break-word');
    expect(H.fetch).toHaveBeenCalledWith('ws', 'docs/plan.md', false, expect.any(AbortSignal));

    view.rerender(<ResourceBody workspaceId="ws" source={{ kind: 'file', path: 'docs/plan.md' }} mode="full" markdownSource />);
    expect(screen.queryByTestId('markdown')).toBeNull();
    expect(document.querySelector('pre.pv-source')?.textContent).toBe('# Plan\n\nShip it.');
  });

  it('reads the file again when the workspace’s pages change, keeping what it shows until the new text is there', async () => {
    const changed = () => act(() => notifyPageChanged({ backendConnectionId: 'local', workspaceId: 'ws' }));
    H.fetch.mockResolvedValueOnce(read('One'));
    render(<ResourceBody workspaceId="ws" source={{ kind: 'file', path: 'docs/plan.md' }} mode="full" />);
    expect((await screen.findByTestId('markdown')).textContent).toBe('One');

    let answer: (file: ReturnType<typeof read>) => void = () => {};
    H.fetch.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    H.fetch.mockResolvedValueOnce(read('Three'));
    changed();
    expect(screen.getByTestId('markdown').textContent).toBe('One');
    // Changed again while that read is out: one more read follows it, not two at once.
    changed();
    changed();
    expect(H.fetch).toHaveBeenCalledTimes(2);
    await act(async () => { answer(read('Two')); });
    await waitFor(() => expect(screen.getByTestId('markdown').textContent).toBe('Three'));
    expect(H.fetch).toHaveBeenCalledTimes(3);

    H.fetch.mockRejectedValueOnce(new Error('offline'));
    changed();
    await waitFor(() => expect(H.fetch).toHaveBeenCalledTimes(4));
    expect(screen.getByTestId('markdown').textContent).toBe('Three');
  });

  it('runs an HTML file in the preview sandbox, full pane or embedded, and as a still thumbnail', async () => {
    H.fetch.mockResolvedValue(read('<h1>Mock</h1>'));
    const view = render(<ResourceBody workspaceId="ws" source={{ kind: 'file', path: 'mocks/a.html' }} mode="full" />);
    const frame = await waitFor(() => {
      const found = document.querySelector<HTMLIFrameElement>('iframe.pv-frame');
      expect(found).not.toBeNull();
      return found!;
    });
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame.getAttribute('srcdoc')).toContain('<h1>Mock</h1>');
    expect(frame.dataset.mode).toBe('full');

    view.rerender(<ResourceBody workspaceId="ws" source={{ kind: 'file', path: 'mocks/a.html' }} mode="embed" />);
    expect(document.querySelector<HTMLIFrameElement>('iframe.pv-frame')?.dataset.mode).toBe('embed');

    view.rerender(<ResourceBody workspaceId="ws" source={{ kind: 'file', path: 'mocks/a.html' }} mode="thumb" />);
    const thumb = document.querySelector<HTMLElement>('.pv-scaled');
    expect(thumb?.getAttribute('aria-hidden')).toBe('true');
    expect(document.querySelector('iframe.pv-frame')).toBeNull();
  });

  it('shows an image whole without reading it as text, and calls it missing when it does not load', async () => {
    const onMissing = vi.fn();
    render(<ResourceBody workspaceId="ws" source={{ kind: 'file', path: 'shots/home.png' }} mode="full" onMissing={onMissing} />);
    const image = screen.getByRole('img', { name: 'home.png' });
    expect(image.getAttribute('src')).toBe('/files/ws/shots/home.png');
    expect(H.fetch).not.toHaveBeenCalled();
    fireEvent.error(image);
    expect(await screen.findByText('home.png is missing')).toBeTruthy();
    // Told in an effect after the missing state commits.
    await waitFor(() => expect(onMissing).toHaveBeenLastCalledWith(true));
  });

  it('reads a saved PDF through the workspace-contained preview', async () => {
    const dataUrl = 'data:application/pdf;base64,JVBERi0=';
    H.fetch.mockResolvedValue({ ...read(dataUrl), pdf: true });
    render(<ResourceBody workspaceId="ws" source={{ kind: 'file', path: 'report.pdf' }} mode="full" />);
    expect((await screen.findByLabelText('report.pdf')).getAttribute('data')).toBe(dataUrl);
    expect(H.fetch).toHaveBeenCalledWith('ws', 'report.pdf', 'contained', expect.any(AbortSignal));
  });

  it('offers a file with no preview for download, and names it in a thumbnail', () => {
    const view = render(<ResourceBody workspaceId="ws" source={{ kind: 'file', path: 'data/export.zip' }} mode="full" />);
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    expect(H.download).toHaveBeenCalledWith('ws', 'data/export.zip');
    view.rerender(<ResourceBody workspaceId="ws" source={{ kind: 'file', path: 'data/export.zip' }} mode="thumb" />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('export.zip')).toBeTruthy();
  });

  it('opens a link with its one action, which a thumbnail leaves out', () => {
    const view = render(<ResourceBody workspaceId="ws" source={{ kind: 'link', url: 'https://example.com/spec' }} mode="full" />);
    fireEvent.click(screen.getByRole('button', { name: 'Open link ↗' }));
    expect(H.openUrl).toHaveBeenCalledWith('https://example.com/spec');
    view.rerender(<ResourceBody workspaceId="ws" source={{ kind: 'link', url: 'https://example.com/spec' }} mode="thumb" />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says a file is missing on a 404, keeps the notes in view, and reads it again on Retry', async () => {
    const onMissing = vi.fn();
    H.fetch.mockRejectedValueOnce(new ArtifactReadError('File not found', 404)).mockResolvedValueOnce(read('back'));
    render(<ResourceBody workspaceId="ws" source={{ kind: 'file', path: 'docs/gone.md' }} mode="full" onMissing={onMissing} />);
    expect(await screen.findByText('gone.md is missing')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('Notes on this page are kept.');
    // Told in an effect after the missing state commits.
    await waitFor(() => expect(onMissing).toHaveBeenLastCalledWith(true));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect((await screen.findByTestId('markdown')).textContent).toBe('back');
    await waitFor(() => expect(onMissing).toHaveBeenLastCalledWith(false));
  });

  it('marks a missing thumbnail, and reports any other read failure as one', async () => {
    H.fetch.mockRejectedValueOnce(new ArtifactReadError('File not found', 404));
    const view = render(<ResourceBody workspaceId="ws" source={{ kind: 'file', path: 'docs/gone.md' }} mode="thumb" />);
    expect(await screen.findByText('File missing')).toBeTruthy();
    view.unmount();

    H.fetch.mockRejectedValueOnce(new ArtifactReadError('Failed to load file (status 500)', 500));
    render(<ResourceBody workspaceId="ws" source={{ kind: 'file', path: 'docs/plan.md' }} mode="full" />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain("Couldn't show plan.md");
    expect(alert.textContent).toContain('status 500');
  });
});
