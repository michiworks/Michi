import { ActionIcon, Button } from '@mantine/core';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MichiMantine } from './MichiMantine';

afterEach(cleanup);

/** The ink Mantine's own resolver gives a control: the variable its sheet reads for the words. */
const ink = (name: string, variable: string) => screen.getByRole('button', { name }).style.getPropertyValue(variable);

describe('MichiMantine', () => {
  it('writes the accent button’s ink on a filled control in the primary colour, not Mantine’s white', () => {
    // Mantine's white is --term-surface, which a picked accent can leave unreadable (cyan on Bone: 1.7:1).
    // --mantine-primary-color-contrast is the accent button's ink (accentFills.css.test.js).
    render(<MichiMantine>
      <Button>Vote</Button>
      <Button variant="filled">Submit</Button>
      <ActionIcon variant="filled" aria-label="Next" />
    </MichiMantine>);
    expect(ink('Vote', '--button-color')).toBe('var(--mantine-primary-color-contrast)');
    expect(ink('Submit', '--button-color')).toBe('var(--mantine-primary-color-contrast)');
    expect(ink('Next', '--ai-color')).toBe('var(--mantine-primary-color-contrast)');
  });

  it('leaves every other variant and colour with the ink Mantine gives it', () => {
    render(<MichiMantine>
      <Button variant="light">Sent</Button>
      <Button variant="default">Later</Button>
      <Button color="red">Delete</Button>
    </MichiMantine>);
    expect(ink('Sent', '--button-color')).toBe('var(--mantine-color-michi-light-color)');
    expect(ink('Later', '--button-color')).toBe('var(--mantine-color-default-color)');
    expect(ink('Delete', '--button-color')).toBe('var(--mantine-color-white)');
  });
});
