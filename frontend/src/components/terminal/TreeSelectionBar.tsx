import React from 'react';
import { useChatActions, useChatProjects, useStructuralSelector } from '../../state/chatStore';
import type { ChatNodeState } from '../../state/chatTypes';
import { selectableTreeIds } from '../../state/sidebarSelectors';
import { CloseIcon } from './icons';

export default function TreeSelectionBar() {
  const {
    treeSelection,
    activeProject,
  } = useChatProjects();
  const {
    clearTreeSelection,
    selectAllTrees,
    bulkArchiveTrees,
    bulkDeleteTrees,
  } = useChatActions();

  const count = treeSelection.size;
  const held = useStructuralSelector(
    React.useCallback((nodes: Record<string, ChatNodeState>) => {
      const ids = activeProject ? selectableTreeIds(activeProject, nodes) : [];
      const selected = ids.filter((id) => treeSelection.has(id)).length;
      return selected === 0 ? 'none' : selected === ids.length ? 'all' : 'some';
    }, [activeProject, treeSelection]),
  );
  if (count === 0) return null;

  // No Merge here: a selection of threads always spans threads, and Merge
  // takes chats of one thread (owner, 2026-11-24); the Map and the chat menu offer it.
  // One line at any sidebar width: the count, then All, Archive, Delete and ×.
  return (
    <div className="tree-selection-bar" role="toolbar" aria-label={`${count} selected`}>
      <span className="tree-selection-bar__count"><strong>{count}</strong> selected</span>
      <button
        type="button"
        className="t-text-btn"
        aria-label="Select all"
        title="Select all (⌘A)"
        disabled={held === 'all'}
        onClick={selectAllTrees}
      >
        All
      </button>
      <button type="button" className="t-text-btn" onClick={bulkArchiveTrees}>
        Archive
      </button>
      <button type="button" className="t-text-btn" data-danger="" onClick={bulkDeleteTrees}>
        Delete
      </button>
      <button type="button" className="t-icon-btn" onClick={clearTreeSelection} aria-label="Clear selection">
        <CloseIcon size="sm" />
      </button>
    </div>
  );
}
