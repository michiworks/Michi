import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ReviewFinding, ReviewRead, ReviewSource } from 'michi-shared';
import { ReviewOverview } from './ReviewOverview';

const anchor = (line: number, path = 'Pkg/src/validateWindow.ts') => ({
  path, side: 'new' as const, startLine: line, endLine: line, revision: 3, lineText: '  const minutes = end - start;', contextBefore: [], contextAfter: [],
});

const finding = (patch: Partial<ReviewFinding> = {}): ReviewFinding => ({
  id: 'f1', path: 'Pkg/src/validateWindow.ts', anchor: anchor(12), severity: 'should', confidence: 'verified',
  title: 'Hours past 24 are accepted', detail: 'Nothing checks the hour of `24:30`.', evidence: "toMinutes('24:30') → 1470",
  excerpt: [
    { t: ' ', o: 11, n: 11, s: 'export function validateWindow() {' },
    { t: '+', n: 12, s: '  const minutes = end - start;' },
  ],
  ...patch,
});

function read(patch: Partial<ReviewRead> = {}): ReviewRead {
  return {
    sourceKey: 'cr:CR-1:base..3', revision: 3, createdAt: 1, mode: 'full',
    findings: [finding(), finding({ id: 'f2', severity: 'nit', confidence: 'likely', title: 'Name it windowMinutes', evidence: undefined, anchor: anchor(14) })],
    priorFeedback: [
      { threadId: 't1', label: 'race', fate: 'fixed', evidence: 'r2→r3: setState(x) → if (ticket === current) setState(x)' },
      { threadId: 't2', label: 'copy', fate: 'open' },
    ],
    questions: [{ text: 'Is 24:00 a valid end?' }],
    brief: {
      purpose: { text: 'Let windows cross midnight.', sources: ['description'], confidence: 'verified' },
      asks: [{ ok: true, text: 'Cross-midnight windows' }, { ok: false, text: 'Show next day', note: 'Hard-coded text' }],
      approach: { text: 'Checks move into `validateWindow`.', notChosen: 'Leaving it to CAT.' },
      behavior: [{ input: '24:30 → 02:00', before: 'Saved', after: 'Accepted', findingId: 'f1' }],
      sameBehavior: 'dateRange.ts → timeWindow.ts is a rename.',
      impact: [{ text: 'CAT gains a field.', confidence: 'likely', source: 'catalogClient.ts:8' }],
      risk: { level: 'med', text: 'Changes the CAT contract.', rollback: 'A revert; saved windows stay.', watch: 'catalog errors' },
      tests: [{ ok: true, text: '5 unit tests' }, { ok: false, text: 'No race test' }],
      descriptionGap: 'Says nothing about rollback.',
      effortMinutes: 15,
      focus: 'validateWindow.ts and handleSubmit.',
      checked: ['Window rules'],
      notChecked: ['Integration tests'],
      readingOrder: [{ path: 'Pkg/src/validateWindow.ts', note: 'The rule first' }, { path: 'Pkg/src/strings.json', note: '', other: true }],
    },
    ...patch,
  };
}

const source: Pick<ReviewSource, 'files' | 'threads' | 'cr'> = {
  files: [
    { path: 'Pkg/src/validateWindow.ts', status: 'M', additions: 20, deletions: 4 },
    { path: 'Pkg/src/strings.json', status: 'M', additions: 3, deletions: 0 },
  ],
  threads: [
    { id: 't1', resolved: false, anchor: { ...anchor(20), revision: 2 }, comments: [
      { id: 'c1', author: 'sam', createdAt: 1, body: 'Is this racy?', published: true },
      { id: 'c2', author: 'me', createdAt: 2, body: 'Fixed in r3', published: true },
      { id: 'c3', author: 'sam', createdAt: 3, body: 'Add a test too', published: true },
    ] },
    { id: 't2', resolved: false, anchor: { ...anchor(30), revision: 2 }, comments: [{ id: 'c4', author: 'alex', createdAt: 1, body: 'Copy', published: true }] },
  ],
  cr: { crId: 'CR-1', title: 't', description: 'd', author: 'me', revisions: [], latest: 3, reviewers: [], packages: [], checks: [], merged: false },
};

describe('ReviewOverview', () => {
  it('shows the verdict computed from verified findings, with why in its tip', () => {
    render(<ReviewOverview read={read()} source={source} viewer="me" />);
    const chip = screen.getByText('Fix, then ship');
    expect(chip.getAttribute('title')).toBe('validateWindow.ts: Hours past 24 are accepted');
    expect(screen.getByText('Michi read r3')).toBeTruthy();
  });

  it('a finding no longer open stops holding the change back', () => {
    render(<ReviewOverview read={read()} source={source} viewer="me" isFindingOpen={(f) => f.id !== 'f1'} />);
    expect(screen.getByText('Ship').getAttribute('title')).toBe('No verified issues');
    expect(screen.queryByText('Hours past 24 are accepted')).toBeNull();
  });

  it('renders the brief rows in order', () => {
    const { container } = render(<ReviewOverview read={read()} source={source} viewer="me" />);
    const brief = screen.getByRole('region', { name: 'This change' });
    expect([...brief.querySelectorAll('.rvo-blabel')].map((el) => el.textContent))
      .toEqual(['Purpose', 'Approach', 'Behaviour', 'Impact', 'Risk', 'Tests', 'Description', 'Focus']);
    expect(within(brief).getByText('validateWindow').tagName).toBe('CODE');
    expect(within(brief).getByText('Medium')).toBeTruthy();
    expect(within(brief).getByRole('table')).toBeTruthy();
    expect(container.querySelector('.rvo-check[data-ok="false"]')?.getAttribute('title')).toBe('Hard-coded text');
  });

  it('badges each finding with its severity, confidence and evidence, and draws its mini diff', () => {
    const { container } = render(<ReviewOverview read={read()} source={source} viewer="me" />);
    const card = container.querySelector('[data-finding="f1"]') as HTMLElement;
    expect(within(card).getByText('Should fix')).toBeTruthy();
    expect(within(card).getByRole('img', { name: 'Verified: traced from an input to the wrong result' }).textContent).toBe('✓');
    expect(within(card).getByText("toMinutes('24:30') → 1470")).toBeTruthy();
    expect(card.querySelector('.rvo-mini-line[data-anchor="true"]')?.textContent).toContain('const minutes');
    const likely = container.querySelector('[data-finding="f2"]') as HTMLElement;
    expect(within(likely).getByText('Nit')).toBeTruthy();
    expect(within(likely).getByRole('img', { name: 'Likely: not traced end to end' }).textContent).toBe('≈');
  });

  it('gives every card an actions slot and opens anchors and files', () => {
    const renderActions = vi.fn((target: { kind: string }) => <button type="button">{`act:${target.kind}`}</button>);
    const onOpenAnchor = vi.fn();
    const onOpenFile = vi.fn();
    render(<ReviewOverview read={read()} source={source} viewer="me" renderActions={renderActions} onOpenAnchor={onOpenAnchor} onOpenFile={onOpenFile} />);
    expect(screen.getAllByText('act:finding')).toHaveLength(2);
    // Waiting on me: sam answered after me. alex's thread on my CR waits on me too.
    expect(screen.getAllByText('act:thread')).toHaveLength(2);
    expect(screen.getByText('act:description')).toBeTruthy();
    fireEvent.click(screen.getByText('See finding'));
    expect(onOpenAnchor).toHaveBeenCalledWith(expect.objectContaining({ startLine: 12 }), { findingId: 'f1' });
    fireEvent.click(screen.getByRole('button', { name: /strings\.json/ }));
    expect(onOpenFile).toHaveBeenCalledWith('Pkg/src/strings.json');
  });

  it('shows last round\'s feedback with its evidence in the tip, the reading order with Other changes, and what was checked', () => {
    const { container } = render(<ReviewOverview read={read()} source={source} viewer="me" />);
    const prior = screen.getByRole('list', { name: 'Last round' });
    expect(within(prior).getByText(/race/).closest('.rvo-chip')?.getAttribute('aria-label')).toBe('race: Changed since: r2→r3: setState(x) → if (ticket === current) setState(x)');
    expect(container.querySelector('.rvo-order[data-layer="other"]')?.textContent).toContain('strings.json');
    expect(screen.getByText('Other changes')).toBeTruthy();
    expect(screen.getByText('Window rules')).toBeTruthy();
    expect(screen.getByText('Integration tests')).toBeTruthy();
    expect(screen.getByText('Is 24:00 a valid end?')).toBeTruthy();
  });

  it('marks a read written before the latest revision as stale', () => {
    render(<ReviewOverview read={read()} source={{ ...source, cr: { ...source.cr!, latest: 4 } }} viewer="me" />);
    expect(screen.getByText('Stale').getAttribute('title')).toBe('Written before r4');
  });

  it('shows reading, failed and empty states from the status', () => {
    const { rerender } = render(<ReviewOverview read={null} state="reading" />);
    expect(screen.getByText(/Michi is reading this change/)).toBeTruthy();
    const onReread = vi.fn();
    rerender(<ReviewOverview read={null} state="failed" error="Reading a change needs Claude, Codex or Pi as the background model" onReread={onReread} />);
    expect(screen.getByRole('alert').textContent).toMatch(/background model/);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onReread).toHaveBeenCalled();
    rerender(<ReviewOverview read={read()} state="reading" onReread={onReread} />);
    expect(screen.getByRole('button', { name: /Re-read|Reading…/ }).getAttribute('aria-busy')).toBe('true');
  });

  it('renders CR text as text, never as markup', () => {
    const hostile = { ...source, threads: [{ ...source.threads[1]!, comments: [{ id: 'x', author: 'alex', createdAt: 1, body: '<img src=x onerror=alert(1)>', published: true }] }] };
    const { container } = render(<ReviewOverview read={read({ findings: [finding({ title: '<b>bold</b>' })] })} source={hostile} viewer="me" />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('b.rvo-title, .rvo-title b')).toBeNull();
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeTruthy();
  });
});
