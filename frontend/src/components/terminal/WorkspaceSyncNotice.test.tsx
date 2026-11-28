import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearWorkspaceSyncNotice, showWorkspaceSyncNotice, type WorkspaceSyncNotice as Notice } from '../../state/workspaceSyncNotices';
import WorkspaceSyncNotice from './WorkspaceSyncNotice';

function show(notice: Partial<Notice> & Pick<Notice, 'kind' | 'status' | 'message'>) {
  const full: Notice = { workspaceId: 'ws-1', workspaceName: 'michi', retry: vi.fn(), discard: vi.fn(), ...notice };
  act(() => showWorkspaceSyncNotice(full));
  return full;
}

const buttons = () => screen.getAllByRole('button').map((button) => ({
  name: button.textContent,
  primary: button.classList.contains('ui-btn--primary'),
  danger: button.getAttribute('data-danger') === 'true',
}));

describe('WorkspaceSyncNotice', () => {
  afterEach(() => {
    act(() => clearWorkspaceSyncNotice('ws-1'));
    cleanup();
  });

  it('says a conflict changed elsewhere, offers Reload first and keeps the server’s words under a closed Details', () => {
    show({ kind: 'conflict', status: 409, code: 'node_parent_tree_mismatch', message: 'node parent and child must belong to the same tree' });
    render(<WorkspaceSyncNotice />);

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe('Couldn’t save changes to michi. It changed elsewhere.');
    // Only the words are announced: the actions and Details sit outside the live region.
    expect(alert.querySelector('button, details')).toBeNull();
    expect(buttons()).toEqual([
      { name: 'Reload', primary: true, danger: false },
      { name: 'Retry', primary: false, danger: false },
      { name: 'Discard changes', primary: false, danger: true },
    ]);
    const details = document.querySelector('details')!;
    expect(details.open).toBe(false);
    expect(details.querySelector('pre')!.textContent).toBe('HTTP 409 node_parent_tree_mismatch: node parent and child must belong to the same tree');
  });

  it('offers Retry, never the irreversible Discard, as the first action for any other refusal', () => {
    const notice = show({ kind: 'rejected', status: 400, code: 'invalid_entity_id', message: 'node.id must be a non-empty string <=160 chars' });
    render(<WorkspaceSyncNotice />);

    expect(screen.getByRole('alert').textContent).toBe('Couldn’t save changes to michi. The server refused them.');
    expect(buttons()).toEqual([
      { name: 'Retry', primary: true, danger: false },
      { name: 'Reload', primary: false, danger: false },
      { name: 'Discard changes', primary: false, danger: true },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(notice.retry).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(notice.discard).toHaveBeenCalledOnce();
  });

  it('says only what the server could not find on a 404, with Reload first', () => {
    show({ kind: 'rejected', status: 404, code: 'node_not_found', message: 'node not found' });
    render(<WorkspaceSyncNotice />);
    expect(screen.getByRole('alert').textContent).toBe('Couldn’t save changes to michi. The server can’t find a chat in it.');
    expect(buttons()[0]).toEqual({ name: 'Reload', primary: true, danger: false });

    show({ kind: 'rejected', status: 404, code: 'workspace_not_found', message: 'workspace not found' });
    expect(screen.getByRole('alert').textContent).toBe('Couldn’t save changes to michi. The server can’t find it.');

    // A refusal with no words of its own shows its status once.
    show({ kind: 'rejected', status: 404, message: 'HTTP 404' });
    expect(document.querySelector('details pre')!.textContent).toBe('HTTP 404');
  });
});
