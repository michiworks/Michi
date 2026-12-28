import type { KeyboardEvent, RefObject } from 'react';
import { InlineSearch } from '../pages/InlineSearch';
import { tabStripKeyTarget } from '../tabKeys';
import './manage.css';

export type ManageTab = 'threads' | 'artifacts' | 'digests' | 'settings';

interface Props {
  /** In order; `count` is absent for a tab that lists nothing (Settings). */
  tabs: ReadonlyArray<{ id: ManageTab; label: string; count?: number }>;
  activeTab: ManageTab;
  onChange: (tab: ManageTab) => void;
  filter: string;
  onFilterChange: (filter: string) => void;
  /** The search field, for a list's Clear search to return focus to. */
  searchRef?: RefObject<HTMLInputElement | null>;
}

/** The page's lists as words, with the search of the one shown at the right. */
export default function ManageTabs({ tabs, activeTab, onChange, filter, onFilterChange, searchRef }: Props) {
  // ←/→ move and select, Home/End go to the ends; focus moves with the selection (ST-20).
  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const next = tabStripKeyTarget(event, index, tabs.length);
    if (next === null) return;
    event.preventDefault();
    if (tabs[next].id !== activeTab) onChange(tabs[next].id);
    event.currentTarget.parentElement?.querySelector<HTMLElement>(`[data-tab="${tabs[next].id}"]`)?.focus();
  };
  return (
    <div className="wm-tabs">
      <div role="tablist" aria-label="Workspace lists" className="wm-tabs__list">
        {tabs.map(({ id, label, count }, index) => {
          const selected = id === activeTab;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              className="wm-tab"
              data-tab={id}
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              onClick={() => onChange(id)}
              onKeyDown={(event) => onTabKeyDown(event, index)}
            >
              <span className="wm-tab__label" data-label={label}>{label}</span>
              {count !== undefined && <span className="wm-tab__count">{count.toLocaleString('en-US')}</span>}
            </button>
          );
        })}
      </div>
      {activeTab !== 'settings' && (
        <InlineSearch key={activeTab} label="Search" inputLabel="Search this workspace" value={filter} onChange={onFilterChange} inputRef={searchRef} />
      )}
    </div>
  );
}
