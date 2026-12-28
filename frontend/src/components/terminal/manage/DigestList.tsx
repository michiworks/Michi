import React from 'react';
import { AnimatePresence } from 'motion/react';
import { plural } from 'michi-shared';
import { ActionMenu } from '../../ui/ActionMenu';
import { formatMichiAge } from '../content/michiFormat';
import { MoreIcon } from '../icons';
import type { DigestSummary } from './derive';
import ManageListEmpty from './ManageListEmpty';
import './manage.css';

interface Props {
  digests: DigestSummary[];
  filter: string;
  onClearFilter?: () => void;
  onOpen: (nodeId: string) => void;
  onRebuild: (nodeId: string) => void;
  onExport: (nodeId: string) => void;
}

export default function DigestList({ digests, filter, onClearFilter, onOpen, onRebuild, onExport }: Props) {
  const [menu, setMenu] = React.useState<{ anchor: HTMLButtonElement; id: string } | null>(null);
  const norm = filter.trim().toLowerCase();
  const filtered = norm ? digests.filter((d) => d.title.toLowerCase().includes(norm)) : digests;

  if (filtered.length === 0) {
    return <ManageListEmpty query={filter.trim()} empty="No digests yet" onClearFilter={onClearFilter} />;
  }

  return (
    <>
      <ul className="wm-rows wm-rows--first">
        {filtered.map((d) => (
          <li key={d.nodeId} className="wm-row t-reveal-host" data-one-line={!d.excerpt || undefined}>
            <button type="button" className="wm-row__open wm-row__title" title={d.title} onClick={() => onOpen(d.nodeId)}>{d.title}</button>
            <span className="wm-row__line">{d.excerpt}</span>
            <span className="wm-row__meta">{plural(d.sourceCount, 'source')}</span>
            <span className="wm-row__end">
              <span className="wm-row__age">{d.updatedAt ? formatMichiAge(d.updatedAt) : '—'}</span>
              <button
                type="button"
                className="t-icon-btn t-reveal wm-row__more"
                aria-label={`Actions for ${d.title}`}
                aria-haspopup="menu"
                aria-expanded={menu?.id === d.nodeId}
                onClick={(event) => {
                  const anchor = event.currentTarget;
                  setMenu((open) => (open?.id === d.nodeId ? null : { anchor, id: d.nodeId }));
                }}
              >
                <MoreIcon aria-hidden="true" />
              </button>
            </span>
          </li>
        ))}
      </ul>
      <AnimatePresence>
        {menu && (
          <ActionMenu
            anchor={menu.anchor}
            liftTarget={menu.anchor.closest('li')}
            label="Digest actions"
            width={160}
            onClose={() => setMenu(null)}
            items={[
              { id: 'open', label: 'Open', onSelect: () => onOpen(menu.id) },
              { id: 'rebuild', label: 'Rebuild', onSelect: () => onRebuild(menu.id) },
              { id: 'export', label: 'Export…', onSelect: () => onExport(menu.id) },
            ]}
          />
        )}
      </AnimatePresence>
    </>
  );
}
