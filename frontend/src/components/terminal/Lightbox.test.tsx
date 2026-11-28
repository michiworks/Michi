import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DrawerShell } from '../ui/DrawerShell';
import { Lightbox } from './Lightbox';
import { leaveOverlaysEvent } from '../../state/appEvents';
import { backendFetch } from '../../services/api/backendRequest';
import { downloadBlob } from '../../lib/download';

vi.mock('../../services/api/backendRequest', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../services/api/backendRequest')>(),
  backendFetch: vi.fn(),
}));
vi.mock('../../lib/download', () => ({ downloadBlob: vi.fn(() => true) }));

const image = () => document.querySelector<HTMLImageElement>('.lightbox-image')!;

describe('Lightbox focus', () => {
  it('focuses a reachable close button, traps Tab, and restores the image trigger', () => {
    const onClose = vi.fn();
    const view = render(<button type="button">View image</button>);
    const opener = screen.getByRole('button');
    opener.focus();
    view.rerender(<><button type="button">View image</button><Lightbox src="image.png" onClose={onClose} /></>);
    const close = screen.getByRole('button', { name: 'Close image viewer' });
    expect(document.activeElement).toBe(close);
    const save = screen.getByRole('button', { name: 'Save image' });
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(save);
    fireEvent.keyDown(save, { key: 'Tab' });
    expect(document.activeElement).toBe(close);
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledOnce();
    view.rerender(<button type="button">View image</button>);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'View image' }));
  });

  it('owns Escape and focus while displayed over a modal drawer', () => {
    const closeDrawer = vi.fn();
    const closeImage = vi.fn();
    const view = render(<DrawerShell open onClose={closeDrawer} title="Artifacts"><button>Image</button></DrawerShell>);
    screen.getByRole('button', { name: 'Image' }).focus();
    view.rerender(<DrawerShell open onClose={closeDrawer} title="Artifacts"><button>Image</button><Lightbox src="image.png" onClose={closeImage} /></DrawerShell>);
    const close = screen.getByRole('button', { name: 'Close image viewer' });
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Save image' }));
    fireEvent.keyDown(close, { key: 'Escape' });
    expect(closeImage).toHaveBeenCalledOnce();
    expect(closeDrawer).not.toHaveBeenCalled();
  });

  it('closes when a notification opens its target', () => {
    const onClose = vi.fn();
    render(<Lightbox src="image.png" onClose={onClose} />);
    act(() => leaveOverlaysEvent.dispatch({}));
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe('Lightbox exit', () => {
  beforeEach(() => { MotionGlobalConfig.skipAnimations = true; });
  afterEach(() => { MotionGlobalConfig.skipAnimations = true; });

  function Thumbnail({ onClose }: { onClose?: () => void }) {
    const [zoom, setZoom] = React.useState(false);
    return <>
      <button type="button" onClick={() => setZoom(true)}>View image</button>
      {zoom && <Lightbox src="image.png" onClose={() => { onClose?.(); setZoom(false); }} />}
    </>;
  }

  it('closes at once and fades out as an inert copy, so tapping the same image again reopens it', async () => {
    MotionGlobalConfig.skipAnimations = false;
    const onClose = vi.fn();
    const pageEscape = vi.fn();
    window.addEventListener('keydown', pageEscape);
    try {
      render(<Thumbnail onClose={onClose} />);
      const opener = screen.getByRole('button', { name: 'View image' });
      opener.focus();
      fireEvent.click(opener);
      fireEvent.click(screen.getByRole('button', { name: 'Close image viewer' }));
      expect(onClose).toHaveBeenCalledOnce();
      expect(document.activeElement).toBe(opener);
      expect(screen.queryByRole('dialog')).toBeNull();
      await act(async () => { await Promise.resolve(); });
      const copy = document.querySelector('[aria-label="Image viewer"]');
      expect(copy?.hasAttribute('inert')).toBe(true);
      expect(copy?.getAttribute('aria-hidden')).toBe('true');
      // Neither a dialog nor an Esc layer any more.
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(pageEscape).toHaveBeenCalledOnce();
      fireEvent.click(opener);
      expect(screen.getByRole('dialog', { name: 'Image viewer' })).toBeTruthy();
      await waitFor(() => expect(document.querySelectorAll('[aria-label="Image viewer"]')).toHaveLength(1));
    } finally {
      window.removeEventListener('keydown', pageEscape);
    }
  });

  it('leaves no copy behind when animations are skipped', async () => {
    render(<Thumbnail />);
    fireEvent.click(screen.getByRole('button', { name: 'View image' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close image viewer' }));
    await act(async () => { await Promise.resolve(); });
    expect(document.querySelector('[aria-label="Image viewer"]')).toBeNull();
  });
});

describe('Lightbox tools', () => {
  const png = new Blob(['png'], { type: 'image/png' });
  beforeEach(() => {
    vi.mocked(backendFetch).mockReset().mockResolvedValue({ ok: true, blob: async () => png } as Response);
    vi.mocked(downloadBlob).mockClear();
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('zooms in and out from the toolbar and keys, and fits back', () => {
    render(<Lightbox src="image.png" onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(image().style.transform).toContain('scale(1.5)');
    expect(image().hasAttribute('data-pannable')).toBe(true);
    fireEvent.keyDown(window, { key: '=' });
    expect(image().style.transform).toContain('scale(2.25)');
    fireEvent.keyDown(window, { key: '0' });
    expect(image().style.transform).toContain('scale(1)');
    const zoomOut = screen.getByRole('button', { name: 'Zoom out' });
    for (let i = 0; i < 5; i++) fireEvent.click(zoomOut);
    expect(image().style.transform).toContain('scale(0.25)');
    expect(zoomOut.getAttribute('aria-disabled')).toBe('true');
  });

  it('does not close when a drag ends over the backdrop', () => {
    const onClose = vi.fn();
    render(<Lightbox src="image.png" onClose={onClose} />);
    const backdrop = screen.getByRole('dialog');
    fireEvent.pointerDown(backdrop, { pointerId: 1, clientX: 10, clientY: 10, button: 0 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 40, clientY: 10 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 40, clientY: 10 });
    fireEvent.click(backdrop);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('saves the image through the backend under its name, adding the extension its type gives', async () => {
    render(<Lightbox src="/api/files/ws/shots/My%20shot" onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save image' }));
    await waitFor(() => expect(downloadBlob).toHaveBeenCalledWith(png, 'My shot.png'));
    expect(backendFetch).toHaveBeenCalledWith('/api/files/ws/shots/My%20shot');
  });

  it('copies the image as PNG, and offers no copy where the page cannot', async () => {
    const first = render(<Lightbox src="image.png" onClose={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Copy image' })).toBeNull();
    first.unmount();

    const write = vi.fn(async (items: Array<{ data: Record<string, Promise<Blob>> }>) => { await items[0].data['image/png']; });
    vi.stubGlobal('ClipboardItem', class { constructor(public data: Record<string, Promise<Blob>>) {} });
    vi.stubGlobal('navigator', { ...navigator, clipboard: { write } });
    render(<Lightbox src="image.png" onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy image' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Copied'));
    await expect(write.mock.calls[0][0][0].data['image/png']).resolves.toBe(png);
  });
});
