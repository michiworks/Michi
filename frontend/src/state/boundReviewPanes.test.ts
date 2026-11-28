import { describe, expect, it } from 'vitest';
import { arrangeBoundPaneMap, arrangeBoundPanes, boundChatOfPane, boundReviewPaneId, reorderBoundPanes } from './boundReviewPanes';

const R = (chat: string) => boundReviewPaneId(chat);

describe('bound Review panes', () => {
  it('names its chat in its id, whatever the chat id holds', () => {
    expect(boundChatOfPane(R('n:1/2'))).toBe('n:1/2');
    expect(boundChatOfPane('pane:review:abc')).toBeNull();
    expect(boundChatOfPane('n1')).toBeNull();
  });

  it('opens right after its chat and stays there', () => {
    expect(arrangeBoundPanes(['a', 'b', R('a')])).toEqual(['a', R('a'), 'b']);
    expect(arrangeBoundPanes([R('b'), 'a', 'b', 'c'])).toEqual(['a', 'b', R('b'), 'c']);
  });

  it('closes with its chat', () => {
    expect(arrangeBoundPanes(['a', R('b')])).toEqual(['a']);
  });

  it('keeps an arranged list and an untouched map as they are', () => {
    const panes = ['a', R('a'), 'b'];
    expect(arrangeBoundPanes(panes)).toBe(panes);
    const plain = ['x', 'y'];
    const map = { 's1': plain, 's2': panes };
    expect(arrangeBoundPaneMap(map)).toBe(map);
    const moved = arrangeBoundPaneMap({ 's1': plain, 's2': [R('b'), 'b'] });
    expect(moved.s1).toBe(plain);
    expect(moved.s2).toEqual(['b', R('b')]);
  });

  it('moves a chat and its Review together', () => {
    const panes = ['a', 'c', R('c'), 'b'];
    // The chat dragged onto the last pane: both land after it.
    expect(reorderBoundPanes(panes, 'c', 'b')).toEqual(['a', 'b', 'c', R('c')]);
    // Dragging the Review moves its chat too.
    expect(reorderBoundPanes(panes, R('c'), 'a')).toEqual(['c', R('c'), 'a', 'b']);
  });

  it('lands before a pair moving left and after it moving right, never between', () => {
    const panes = ['a', 'c', R('c'), 'b'];
    expect(reorderBoundPanes(panes, 'b', R('c'))).toEqual(['a', 'b', 'c', R('c')]);
    expect(reorderBoundPanes(panes, 'b', 'c')).toEqual(['a', 'b', 'c', R('c')]);
    expect(reorderBoundPanes(panes, 'a', 'c')).toEqual(['c', R('c'), 'a', 'b']);
    expect(reorderBoundPanes(panes, 'a', R('c'))).toEqual(['c', R('c'), 'a', 'b']);
    expect(reorderBoundPanes(panes, 'c', R('c'))).toBe(panes);
  });
});
