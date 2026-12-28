import React from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BlockSubmission } from 'michi-shared';
import type { UserInputRequest } from './chatTypes';
import { UnsentContext, UnsentStore } from './unsent';
import UserInputBanner from '../components/terminal/UserInputBanner';
import { ChatFormCard, type ChatForm } from '../components/terminal/chatBlocks/ChatFormCard';
import { ChatChoiceCard } from '../components/terminal/chatBlocks/ChatChoiceCard';
import type { ChatCardHost } from '../components/terminal/chatBlocks/useChatBlockAnswer';
import { useComposerAttachments } from '../components/terminal/useComposerAttachments';
import { importWorkspaceFileUpload } from '../services/api';

vi.mock('./prefs', () => ({ usePrefs: () => ({ prefs: { reduceMotion: true } }) }));
vi.mock('../services/api', () => ({
  getWebUploadCwd: vi.fn(async () => '/uploads'),
  importWorkspaceFileUpload: vi.fn(),
  copyWorkspaceFile: vi.fn(),
}));

let store: UnsentStore;
const wrapper = ({ children }: { children: React.ReactNode }) => <UnsentContext.Provider value={store}>{children}</UnsentContext.Provider>;
const show = (ui: React.ReactElement) => render(ui, { wrapper });

beforeEach(() => { store = new UnsentStore(); vi.mocked(importWorkspaceFileUpload).mockReset(); });
afterEach(cleanup);

const request: UserInputRequest = {
  requestId: 7, interactionId: 'shared-request', answers: [], questions: [
    { question: 'First?', options: [{ label: 'Alpha' }, { label: 'Beta' }], multiSelect: false },
    { question: 'Second?', options: [{ label: 'Gamma' }], multiSelect: true },
  ],
};
const single: UserInputRequest = { ...request, questions: [request.questions[0]] };
const ask = (nodeId: string, userInput = request, onSubmit: () => boolean | Promise<boolean> = () => true) =>
  <UserInputBanner nodeId={nodeId} userInput={userInput} onSubmit={onSubmit} onSkip={() => true} />;
const checked = (name: RegExp) => screen.getByRole('radio', { name }).getAttribute('aria-checked');

describe('a question left half answered', () => {
  it('comes back with its picks, Other text and step, in its own conversation only', async () => {
    let view = show(ask('a'));
    fireEvent.click(screen.getByRole('radio', { name: /Alpha/ }));
    await waitFor(() => expect(screen.getByRole('checkbox', { name: /Gamma/ })).toBeTruthy());
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Another choice' } });
    view.unmount();

    view = show(ask('b'));
    expect(checked(/Alpha/)).toBe('false');
    view.unmount();

    show(ask('a'));
    // On its second question, where it was left.
    expect(screen.getByRole('checkbox', { name: /Gamma/ })).toBeTruthy();
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('Another choice');
    expect(document.querySelector('.ask-question[inert] [aria-checked="true"]')?.textContent).toContain('Alpha');
  });

  it.each(['Send', 'Skip'])('starts empty after %s', (button) => {
    const view = show(ask('a', single));
    fireEvent.click(screen.getByRole('radio', { name: /Alpha/ }));
    fireEvent.click(screen.getByRole('button', { name: button }));
    view.unmount();
    show(ask('a', single));
    expect(checked(/Alpha/)).toBe('false');
  });

  it('keeps its picks on the card while they are sent, and after a send that failed', async () => {
    let settle!: (landed: boolean) => void;
    const view = show(ask('a', single));
    fireEvent.click(screen.getByRole('radio', { name: /Alpha/ }));
    view.unmount();
    const again = show(ask('a', single, () => new Promise((resolve) => { settle = resolve; })));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(checked(/Alpha/)).toBe('true');
    await act(async () => { settle(false); });
    again.unmount();
    show(ask('a', single));
    expect(checked(/Alpha/)).toBe('true');
  });

  it.each([[false, 'true'], [true, 'false']] as const)('left while its answer is on its way (landed: %s), its pick is kept until that answer lands', async (landed, kept) => {
    let settle!: (landed: boolean) => void;
    const view = show(ask('a', single, () => new Promise((resolve) => { settle = resolve; })));
    fireEvent.click(screen.getByRole('radio', { name: /Alpha/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    view.unmount();
    await act(async () => { settle(landed); });
    show(ask('a', single));
    expect(checked(/Alpha/)).toBe(kept);
  });

  it('gives another request nothing', () => {
    const view = show(ask('a', single));
    fireEvent.click(screen.getByRole('radio', { name: /Alpha/ }));
    view.unmount();
    show(ask('a', { ...single, interactionId: 'next-request' }));
    expect(checked(/Alpha/)).toBe('false');
  });
});

const form: ChatForm = { id: 'same-block', type: 'form', title: 'Details', prompt: 'Use these details', fields: [
  { key: 'name', label: 'Name', type: 'text' },
  { key: 'color', label: 'Color', type: 'select', options: ['Red', 'Blue'] },
] };
const formCard = (nodeId: string, shown = form, submissions: ChatCardHost['submissions'] = null) =>
  <ChatFormCard form={shown} host={{ nodeId, messageId: 'same-message', submissions, send: () => true }} />;
const nameField = () => screen.getByLabelText('Name') as HTMLInputElement;

const choiceCard = (nodeId: string, multi = true, options = ['Mon', 'Tue', 'Wed']) =>
  <ChatChoiceCard kind="poll" block={{ id: 'poll', type: 'poll', question: 'When?', options, multi }} question="When?" options={options} multi={multi}
    host={{ nodeId, messageId: 'same-message', submissions: null, send: () => true }} />;
const ticked = () => screen.getAllByRole<HTMLInputElement>('checkbox').filter((box) => box.checked).length;

describe('a poll or choice left without a vote', () => {
  it('comes back with its picks and own words, in its own conversation only', () => {
    let view = show(choiceCard('a'));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Mon' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Wed' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Next week' } });
    view.unmount();

    view = show(choiceCard('b'));
    expect(ticked()).toBe(0);
    view.unmount();
    view = show(choiceCard('a', true, ['Mon', 'Tue']));
    expect(ticked()).toBe(0);
    view.unmount();

    show(choiceCard('a'));
    expect((screen.getByRole('checkbox', { name: 'Mon' }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole('checkbox', { name: 'Tue' }) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('Next week');
  });

  it.each(['Vote', 'Skip'])('starts empty after %s', async (button) => {
    const view = show(choiceCard('a'));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Mon' }));
    fireEvent.click(screen.getByRole('button', { name: button }));
    await act(async () => {});
    view.unmount();
    show(choiceCard('a'));
    expect(ticked()).toBe(0);
  });
});

describe('a form left half filled', () => {
  it('comes back with its fields and own answers, in its own conversation only, and takes no focus', () => {
    let view = show(formCard('a'));
    fireEvent.change(nameField(), { target: { value: 'Sample' } });
    fireEvent.change(screen.getByLabelText('Color'), { target: { value: 'own' } });
    const own = screen.getByRole('textbox', { name: /^Color:/ });
    expect(document.activeElement).toBe(own);
    fireEvent.change(own, { target: { value: 'Green' } });
    view.unmount();

    view = show(formCard('b'));
    expect(nameField().value).toBe('');
    expect(screen.queryByRole('textbox', { name: /^Color:/ })).toBeNull();
    view.unmount();

    const outside = document.createElement('input');
    document.body.append(outside); outside.focus();
    show(formCard('a'));
    expect(nameField().value).toBe('Sample');
    expect((screen.getByRole('textbox', { name: /^Color:/ }) as HTMLInputElement).value).toBe('Green');
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it.each(['Send', 'Skip'])('forgets its answers after %s', async (button) => {
    const view = show(formCard('a'));
    fireEvent.change(nameField(), { target: { value: 'Sample' } });
    fireEvent.click(screen.getByRole('button', { name: button }));
    await act(async () => {});
    view.unmount();
    show(formCard('a'));
    expect(nameField().value).toBe('');
  });

  it('keeps its answers when they could not be saved', async () => {
    const submissions = { ready: true, unavailable: false, byBlock: new Map<string, BlockSubmission>(), find: () => undefined, submit: async () => null };
    const view = show(formCard('a', form, submissions));
    fireEvent.change(nameField(), { target: { value: 'Sample' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await act(async () => {});
    view.unmount();
    show(formCard('a'));
    expect(nameField().value).toBe('Sample');
  });

  it('gives a form whose fields changed nothing', () => {
    const view = show(formCard('a'));
    fireEvent.change(nameField(), { target: { value: 'Sample' } });
    view.unmount();
    show(formCard('a', { ...form, fields: [...form.fields, { key: 'size', label: 'Size', type: 'text' }] }));
    expect(nameField().value).toBe('');
  });
});

describe('attachments not sent yet', () => {
  const workspace = { id: 'w', cwd: '/work' };
  const useAttachments = ({ nodeId }: { nodeId: string }) => useComposerAttachments(workspace, { nodeId });
  const open = (nodeId: string) => renderHook(useAttachments, { initialProps: { nodeId }, wrapper });
  const names = (view: ReturnType<typeof open>) => view.result.current.pending.map((file) => file.name);

  it('stay with their conversation until they are sent or removed', () => {
    let view = open('a');
    act(() => view.result.current.addPending(['/work/sample.txt', '/work/second.txt']));
    view.unmount();
    view = open('b');
    expect(names(view)).toEqual([]);
    view.rerender({ nodeId: 'a' });
    expect(names(view)).toEqual(['sample.txt', 'second.txt']);
    act(() => view.result.current.removePending(view.result.current.pending[0].id));
    act(() => view.result.current.setPending((was) => was));
    expect(names(view)).toEqual(['second.txt']);
    act(() => view.result.current.setPending([]));
    view.unmount();
    expect(names(open('a'))).toEqual([]);
  });

  it.each(['switched', 'closed'])('an import that ends after the pane %s lands in the conversation it began in', async (how) => {
    let finish!: (result: Awaited<ReturnType<typeof importWorkspaceFileUpload>>) => void;
    vi.mocked(importWorkspaceFileUpload).mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const view = open('a');
    let importing!: Promise<boolean>;
    act(() => { importing = view.result.current.attachFiles([new File(['text'], 'sample.txt')]); });
    await waitFor(() => expect(finish).toBeTypeOf('function'));
    if (how === 'switched') view.rerender({ nodeId: 'b' }); else view.unmount();
    await act(async () => {
      finish({ filePath: '.attachments/sample.txt', name: 'sample.txt', size: 4 });
      await importing;
    });
    expect(names(open('b'))).toEqual([]);
    expect(names(open('a'))).toEqual(['sample.txt']);
  });
});
