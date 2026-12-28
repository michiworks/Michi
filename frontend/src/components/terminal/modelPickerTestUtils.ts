import { fireEvent, screen, within } from '@testing-library/react';
import { emptyModelPickerPreferences } from 'michi-shared';
import { vi } from 'vitest';

/** services/api/modelPicker with no favorites stored. */
export const modelPickerApiMock = () => ({
  fetchModelPickerData: vi.fn(async () => ({ preferences: emptyModelPickerPreferences(), usage: [] })),
  saveModelPickerPreferences: vi.fn(async () => emptyModelPickerPreferences()),
});

/** Clicks a runtime or provider in the open picker, which switches to its first model. */
export function pickGroup(group: string) {
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Model settings' })).getByRole('button', { name: group }));
}

/** In the open model picker: a runtime's (or Pi provider's) icon, then one of its models. */
export async function pickModel(group: string, model: string) {
  const picker = within(screen.getByRole('dialog', { name: 'Model settings' }));
  fireEvent.click(picker.getByRole('button', { name: group }));
  fireEvent.click(await picker.findByRole('menuitemradio', { name: model }));
}

/** The effort slider of the open picker; its `aria-valuetext` is the level it shows. */
export const effortSlider = () => within(screen.getByRole('dialog', { name: 'Model settings' })).getByRole<HTMLInputElement>('slider', { name: 'Thinking effort' });

/** Picks a level by the name under the slider. */
export function pickEffort(name: string) {
  const slider = effortSlider();
  const names = [...slider.parentElement!.querySelectorAll('.composer-picker-levels > span')].map((level) => level.textContent);
  if (!names.includes(name)) throw new Error(`No level ${name}: ${names.join(', ')}`);
  fireEvent.change(slider, { target: { value: String(names.indexOf(name)) } });
}

/** The runtimes and Pi providers the open picker offers, in order. */
export const pickerGroups = () => within(screen.getByRole('group', { name: 'Model groups' })).getAllByRole('button')
  .map((button) => button.getAttribute('aria-label')).filter((name) => name !== 'Favorites');
