import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MessageBlock } from './MessageBlock';
import type { ChatMessage } from '../../state/chatTypes';
import { MetaChatDecorationsContext, type MetaChatDecorations } from '../../state/metaChat/metaChatDecorations';
import type { TurnTaintNote } from '../../state/companion/turnTaintNote';

const noop = () => {};
const LINE = 'Read check-in material earlier · asks before anything leaves';

function view(message: Partial<ChatMessage>, decorations: MetaChatDecorations | null = null, fresh = false, taintNote: TurnTaintNote | null = null) {
  const block = (
    <MessageBlock
      m={{ id: 'u-1', role: 'user', text: 'And now run the deploy.', toolCalls: [], streaming: false, ...message }}
      index={0}
      isDark={false}
      onEdit={noop}
      copyText={() => ''}
      showThoughts={false}
      density="comfortable"
      fresh={fresh}
      taintNote={taintNote}
    />
  );
  return decorations ? <MetaChatDecorationsContext.Provider value={decorations}>{block}</MetaChatDecorationsContext.Provider> : block;
}

const show = (message: Partial<ChatMessage>, decorations: MetaChatDecorations | null = null, taintNote: TurnTaintNote | null = null) =>
  render(view(message, decorations, false, taintNote));

afterEach(cleanup);

describe('an ordinary chat that read check-in material on an earlier turn (TR cross-owner #3, w3-fix D17)', () => {
  it('says under the user message why its tools ask, in words, when the list picks it (once per session)', () => {
    show({ companionTurn: { carriedTaint: 'checkin' } }, null, 'carried');
    expect(screen.getByRole('note').textContent).toBe(LINE);
    expect(screen.getByRole('note').getAttribute('title')).toBeNull();
  });

  it('says nothing on the messages the list leaves out', () => {
    show({});
    show({ companionTurn: { carriedTaint: 'checkin' } });
    expect(screen.queryByRole('note')).toBeNull();
  });

  it.each([
    ['grows the line in when the route comes after a send made on screen', true, '0px'],
    ['shows the line settled under a message that came with history', false, 'auto'],
  ] as const)('%s', (_name, fresh, height) => {
    const { rerender } = render(view({}, null, fresh));
    rerender(view({ companionTurn: { carriedTaint: 'checkin' } }, null, fresh, 'carried'));
    // A growing box starts at 0px, a settled one at its own height.
    expect(screen.getByRole('note').parentElement!.style.height).toBe(height);
  });

  it('leaves the line to the agent\'s conversation, which draws its route lines itself', () => {
    show({ companionTurn: { carriedTaint: 'checkin' } }, { afterMessage: (_m, { taintNote }) => <span data-testid="own-lines">{taintNote}</span> }, 'carried');
    // The window gets the list's pick for its own lines.
    expect(screen.getByTestId('own-lines').textContent).toBe('carried');
    expect(screen.queryByRole('note')).toBeNull();
  });
});
