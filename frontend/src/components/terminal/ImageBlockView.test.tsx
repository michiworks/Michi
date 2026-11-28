import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ImageBlockView } from './ImageBlockView';
import { API_BASE_URL } from '../../config/env';
import type { AssistantBlock } from '../../state/chatTypes';

function imageBlock(over: Partial<Extract<AssistantBlock, { kind: 'image' }>> = {}): AssistantBlock {
  return {
    id: 'img-1',
    kind: 'image',
    workspaceId: 'ws/1',
    path: 'sub dir/shot.png',
    mimeType: 'image/png',
    size: 53248,
    ...over,
  };
}

describe('ImageBlockView', () => {
  it('renders an <img> with an API_BASE_URL/files src that encodes the workspaceId and each path segment', () => {
    render(<ImageBlockView blocks={[imageBlock()]} />);
    // alt="" makes the thumbnail decorative (role "presentation"); the button names it.
    const img = screen.getByRole('button', { name: 'Open image' }).querySelector('img')!;
    const src = img.getAttribute('src') ?? '';
    // Must be built off API_BASE_URL (points at the backend), NOT a hardcoded
    // relative '/api/...' (which in dev hits the vite origin, not the backend).
    // workspaceId 'ws/1' -> ws%2F1 ; path segments encoded, '/' kept as separator
    expect(src).toBe(`${API_BASE_URL}/files/ws%2F1/sub%20dir/shot.png`);
  });

  it('reserves the picture\'s own box from the size show_image stored, before it loads', () => {
    render(<ImageBlockView blocks={[imageBlock({ width: 1392, height: 186 })]} />);
    const frame = screen.getByRole('button', { name: 'Open image' });
    const img = frame.querySelector('img')!;
    expect(frame.hasAttribute('data-sized')).toBe(true);
    expect(frame.getAttribute('style')).toContain('aspect-ratio: 1392 / 186');
    expect(frame.getAttribute('style')).toContain('min(100%, 1392px, ');
    expect([img.getAttribute('width'), img.getAttribute('height')]).toEqual(['1392', '186']);
  });

  it('keeps the 4:3 frame for a message saved without a size, and takes the picture\'s ratio once it loads', () => {
    render(<ImageBlockView blocks={[imageBlock()]} />);
    const frame = screen.getByRole('button', { name: 'Open image' });
    const img = frame.querySelector('img')!;
    expect(frame.hasAttribute('data-sized')).toBe(false);
    expect(frame.getAttribute('style')).toBeNull();
    Object.defineProperty(img, 'naturalWidth', { value: 1392 });
    Object.defineProperty(img, 'naturalHeight', { value: 186 });
    fireEvent.load(img);
    expect(frame.hasAttribute('data-sized')).toBe(true);
    expect(frame.getAttribute('style')).toContain('aspect-ratio: 1392 / 186');
  });

  it('closes the lightbox on Escape', () => {
    render(<ImageBlockView blocks={[imageBlock({ caption: 'a caption' })]} />);
    fireEvent.click(screen.getByRole('button', { name: 'a caption' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
