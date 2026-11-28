import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import MarkdownContent from './MarkdownContent';

const drawMermaid = vi.hoisted(() => vi.fn<(code: string) => Promise<string>>());
vi.mock('../lib/mermaidDiagram', () => ({ drawMermaid }));

const FENCE = '```mermaid\nflowchart LR\n  A --> B\n```';
const features = { mermaid: true };

describe('Mermaid fences in an answer', () => {
  afterEach(() => {
    drawMermaid.mockReset();
  });

  it('draws a finished fence as its diagram', async () => {
    drawMermaid.mockResolvedValue('<svg data-testid="diagram"></svg>');
    const { container } = render(<MarkdownContent features={features} text={FENCE} />);

    await screen.findByTestId('diagram');
    expect(drawMermaid).toHaveBeenCalledWith('flowchart LR\n  A --> B');
    expect(container.querySelector('[data-michi-code-block]')).toBeNull();
    expect(screen.getByRole('img', { name: 'Diagram' })).toBeTruthy();
  });

  it('keeps a wide diagram near its drawn width and opens it fullscreen under its own ids', async () => {
    drawMermaid.mockResolvedValue('<svg id="michi-mermaid-7" viewBox="0 0 1800 120" data-testid="diagram"><style>#michi-mermaid-7 .node{}</style></svg>');
    render(<MarkdownContent features={features} text={FENCE} />);

    const inline = await screen.findByTestId('diagram');
    expect((inline.parentElement as HTMLElement).style.getPropertyValue('--mermaid-width')).toBe('1800px');

    fireEvent.click(screen.getByRole('button', { name: 'View diagram fullscreen' }));
    const dialog = await screen.findByRole('dialog', { name: 'Diagram fullscreen' });
    const full = dialog.querySelector('svg#michi-mermaid-7-full');
    expect(full?.querySelector('style')?.textContent).toContain('#michi-mermaid-7-full .node');
    expect(document.querySelectorAll('#michi-mermaid-7')).toHaveLength(1);
  });

  it('keeps the code block when the diagram cannot be drawn', async () => {
    drawMermaid.mockRejectedValue(new Error('Parse error'));
    const { container } = render(<MarkdownContent features={features} text={FENCE} />);

    await waitFor(() => expect(drawMermaid).toHaveBeenCalled());
    await Promise.resolve();
    expect(container.querySelector('[data-michi-code-block]')?.textContent).toContain('A --> B');
    expect(container.querySelector('[data-michi-mermaid]')).toBeNull();
  });

  it('leaves a fence that is still streaming as code', () => {
    const { container } = render(<MarkdownContent appendStreamingTail features={features} text={FENCE} />);

    expect(drawMermaid).not.toHaveBeenCalled();
    expect(container.querySelector('[data-michi-code-block]')).not.toBeNull();
  });

  it('leaves the fence as code where the profile does not draw diagrams', () => {
    const { container } = render(<MarkdownContent text={FENCE} />);

    expect(drawMermaid).not.toHaveBeenCalled();
    expect(container.querySelector('[data-michi-code-block]')).not.toBeNull();
  });
});
