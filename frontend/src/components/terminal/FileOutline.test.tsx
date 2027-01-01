import { useRef } from 'react';
import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import FileOutline from './FileOutline';

function Doc({ html }: { html: string }) {
  const root = useRef<HTMLDivElement>(null);
  return <div><div ref={root}><div className="file-markdown" dangerouslySetInnerHTML={{ __html: html }} /></div><FileOutline rootRef={root} content={html} /></div>;
}
const names = () => screen.queryAllByRole('button').map((item) => [item.textContent, item.dataset.depth]);

it('lists the two highest levels under the title, and goes to one on a press', () => {
  render(<Doc html="<h1>Plan</h1><h2>Goal</h2><h3>Scope</h3><h4>Detail</h4><h2>Risks</h2>" />);
  expect(screen.getByRole('navigation', { name: 'Contents' })).toBeTruthy();
  expect(names()).toEqual([['Goal', '1'], ['Scope', '2'], ['Risks', '1']]);
  const risks = screen.getByRole('heading', { name: 'Risks' });
  risks.scrollIntoView = vi.fn();
  fireEvent.click(screen.getByRole('button', { name: 'Risks' }));
  expect(risks.scrollIntoView).toHaveBeenCalledOnce();
});

it('reads the headings of a new version, and is gone when there are not two', () => {
  const { rerender } = render(<Doc html="<h1>One</h1><h1>Two</h1>" />);
  expect(names()).toEqual([['One', '1'], ['Two', '1']]);
  rerender(<Doc html="<h1>One</h1><h2>Only</h2>" />);
  expect(screen.queryByRole('navigation')).toBeNull();
});
