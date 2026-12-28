import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { BotScope } from 'michi-shared';
import { describe, expect, it, vi } from 'vitest';
import { BotPlaces } from './BotPlaces';
import type { BotPlace } from './botScope';
import { bot } from './workFixtures';

const phone = vi.hoisted(() => ({ on: false }));
vi.mock('../../../../hooks/usePhoneLayout', () => ({ usePhoneLayout: () => phone.on, isPhoneLayout: () => phone.on }));

const place = (name: string, ...folders: string[]): BotPlace => ({ id: name, name, folders });
const PLACES = [place('michi', 'frontend', 'docs'), place('Chats'), place('Status'), place('Garden'), place('Tickets'), place('Atlas')];
const everywhere = [bot('scout', 'Scout', 0, { scope: [{ workspaceId: null }] })];

const onChange = vi.fn<(scope: BotScope[]) => void>();
function Places({ start = [], places = PLACES }: { start?: BotScope[]; places?: BotPlace[] }) {
  const [scope, setScope] = React.useState(start);
  return <BotPlaces labelledBy="where" places={places} bots={everywhere} scope={scope} onChange={(next) => { onChange(next); setScope(next); }} />;
}
const chips = () => within(screen.getByRole('group')).getAllByRole('button').map((chip) => `${chip.getAttribute('aria-pressed') === 'true' ? '*' : ''}${chip.textContent}`);
const chip = (name: string) => within(screen.getByRole('group')).getByRole('button', { name });
const search = () => screen.getByRole('combobox', { name: 'Search projects' });
const option = (name: string | RegExp) => screen.getByRole('option', { name });
const key = (name: string) => fireEvent.keyDown(search(), { key: name });

describe('BotPlaces', () => {
  it('starts on every project, which is one choice and not all of them', () => {
    render(<Places />);
    expect(chips()).toEqual(['*Every project', 'michi', 'Chats', 'Status', 'Garden', '2 more']);
    onChange.mockClear();
    fireEvent.click(chip('Every project'));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(chip('Chats'));
    expect(chips()).toEqual(['Every project', 'michi', '*Chats', 'Status', 'Garden', '2 more']);
    fireEvent.click(chip('Chats'));
    expect(chips()[0]).toBe('*Every project');
  });

  it('picks several from the list without closing it, and gives each a chip', () => {
    render(<Places />);
    fireEvent.click(chip('2 more'));
    expect(option(/^Every project ?, with Scout$/).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(option('Tickets'));
    fireEvent.click(option('Atlas'));
    expect(option('Tickets').getAttribute('aria-selected')).toBe('true');
    expect(option(/^Every project ?, with Scout$/).getAttribute('aria-selected')).toBe('false');
    // Nothing is left out of the chips, but the folders still need the list.
    expect(chips()).toEqual(['Every project', 'michi', 'Chats', 'Status', 'Garden', '*Tickets', '*Atlas', 'More']);
  });

  it('leaves the focus on the list’s button when a chip goes with its pick', () => {
    render(<Places start={[{ workspaceId: 'Tickets' }]} />);
    chip('Tickets').focus();
    fireEvent.click(chip('Tickets'));
    expect(document.activeElement).toBe(chip('2 more'));
  });

  it('finds projects and folders by typing, and Enter picks', () => {
    render(<Places />);
    fireEvent.click(chip('2 more'));
    fireEvent.change(search(), { target: { value: 'doc' } });
    expect(screen.getAllByRole('option').map((row) => row.textContent)).toEqual(['michi/docs']);
    key('Enter');
    expect(onChange).toHaveBeenLastCalledWith([{ workspaceId: 'michi', path: 'docs' }]);
    expect((search() as HTMLInputElement).value).toBe('');
    fireEvent.change(search(), { target: { value: 'nothing' } });
    expect(screen.getByText('No projects')).toBeTruthy();
  });

  it('opens and closes a project’s folders with the arrows; a folder narrows its project', () => {
    render(<Places start={[{ workspaceId: 'michi' }]} />);
    fireEvent.click(chip('2 more'));
    expect(screen.queryByRole('option', { name: 'docs' })).toBeNull();
    key('ArrowDown'); key('ArrowDown'); key('ArrowRight');
    fireEvent.click(option('docs'));
    expect(onChange).toHaveBeenLastCalledWith([{ workspaceId: 'michi', path: 'docs' }]);
    key('ArrowUp'); key('ArrowUp'); key('ArrowDown'); key('ArrowLeft');
    expect(screen.queryByRole('option', { name: 'docs' })).toBeNull();
  });

  it('keeps its order while another project is used, and adds a new one last', () => {
    const view = render(<Places />);
    view.rerender(<Places places={[place('New'), PLACES[5], ...PLACES.slice(0, 5)]} />);
    expect(chips()).toEqual(['*Every project', 'michi', 'Chats', 'Status', 'Garden', '3 more']);
    fireEvent.click(chip('3 more'));
    expect(screen.getAllByRole('option').at(-1)!.textContent).toBe('New');
  });

  it('keeps the list when its last project is picked', () => {
    render(<Places places={PLACES.slice(1)} />);
    fireEvent.click(chip('1 more'));
    fireEvent.click(option('Atlas'));
    expect(chips().slice(-2)).toEqual(['*Atlas', 'More']);
    expect(option('Atlas').getAttribute('aria-selected')).toBe('true');
  });

  it('has no list when the chips say it all', () => {
    render(<Places places={[place('one'), place('two')]} />);
    expect(chips()).toEqual(['*Every project', 'one', 'two']);
  });

  it('is a sheet on a phone', () => {
    phone.on = true;
    render(<Places />);
    fireEvent.click(chip('2 more'));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Projects' })).getByRole('option', { name: 'Atlas' }));
    expect(chips()).toContain('*Atlas');
    phone.on = false;
  });
});
