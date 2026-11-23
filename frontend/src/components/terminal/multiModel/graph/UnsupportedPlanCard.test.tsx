import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { UnsupportedPlanCard } from './UnsupportedPlanCard';

describe('UnsupportedPlanCard', () => {
  it('says in one line that Michi needs an update, named for its run', () => {
    render(<UnsupportedPlanCard title="Review loop" />);
    const card = screen.getByRole('article', { name: 'Workflow Review loop, needs a newer Michi' });
    expect(card.textContent).toBe('WorkflowUpdate Michi to view this workflow');
  });
});
