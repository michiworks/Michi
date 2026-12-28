import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ChatNodeState, Project } from '../state/chatTypes';
import { buildTranscriptMarkdown } from '../lib/exportWorkspace';
import ExportPanel, { transcriptPreview } from './ExportPanel';

vi.mock('./MarkdownContent', () => ({ default: ({ text }: { text: string }) => <pre data-testid="body">{text}</pre> }));

const project = { id: 'p', name: 'Michi-Remote', cwd: '/work/michi', chatIds: ['root'], edges: [], createdAt: 0, trees: [], activeTreeId: null } as unknown as Project;
const nodes = { root: { nodeId: 'root', projectId: 'p', kind: 'chat', title: 'Plan the launch', messages: [{ id: 'm', role: 'user', text: 'Hello' }] } } as unknown as Record<string, ChatNodeState>;

describe('Export', () => {
  it('sets a real transcript’s first lines as a title and one readable line, and leaves the rest alone', () => {
    vi.useFakeTimers({ now: new Date('2026-12-23T12:00:00Z') });
    const markdown = buildTranscriptMarkdown(project, 'root', nodes);
    vi.useRealTimers();
    const { head, body } = transcriptPreview(markdown);
    expect(head).toEqual({ title: 'Plan the launch', meta: 'Michi-Remote · Dec 23, 2026 · /work/michi' });
    expect(markdown.endsWith(body)).toBe(true);
    expect(body.startsWith('## Tree')).toBe(true);
  });

  it('shows a digest, which has no such lines, whole', () => {
    expect(transcriptPreview('# Digest\n\nText')).toEqual({ head: null, body: '# Digest\n\nText' });
  });

  it('is titled Export, with Save as… and Close in its header and no other Close', () => {
    render(<ExportPanel open state={{ kind: 'done', projectName: 'p', exportTitle: 'p / t', markdown: 'Text', suggestedFilename: 't.md' }} onClose={() => {}} onSave={() => {}} />);
    const dialog = screen.getByRole('dialog', { name: 'Export' });
    const header = dialog.querySelector('.ui-overlay-header')!;
    expect([...header.querySelectorAll('button')].map((button) => button.getAttribute('aria-label') ?? button.textContent)).toEqual(['Save as…', 'Close']);
    expect(dialog.querySelectorAll('button')).toHaveLength(2);
  });
});
