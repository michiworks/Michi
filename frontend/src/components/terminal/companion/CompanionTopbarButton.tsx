import React, { useEffect } from 'react';
import { kbd } from '../../../lib/platform';
import { HoverTip } from '../../ui/Popover';
import { TOPBAR_TIP_DELAY_MS } from '../TopbarIconButton';
import { companionTopbarCount, companionTopbarShown, loadCompanionAssistant, useCompanion, useCompanionAssistant } from '../../../state/companion/companionStore';
import { closeCompanionPanel, openCompanionPanel, useCompanionPanel } from '../../../state/companion/companionPanel';
import { companionTodayNeedsReview } from '../../../state/companion/companionToday';
import { useCompanionName } from '../../../state/companion/companionName';
import { CompanionGlyph } from './CompanionGlyph';
import './companion.css';

/**
 * The agent's one anchor (DESIGN-v2 §1.2): opens and closes the panel, in
 * every area. It shows as soon as there is a conversation (`/assistant`),
 * without waiting for the Companion snapshot (§1.3); the badge counts what
 * needs the user and is new plus the agent's messages since they last
 * looked, and goes without while there is no snapshot. Before the first open
 * a dot says it is new. Nothing shows when this backend has no assistant,
 * or while the agent is off (Q29): Settings › <name> turns it on, and the
 * button is back at once.
 */
export function CompanionTopbarButton() {
  const companion = useCompanion();
  const { snapshot } = companion;
  const assistant = useCompanionAssistant();
  const panel = useCompanionPanel();
  const name = useCompanionName();
  useEffect(() => { void loadCompanionAssistant(); }, []);
  if (!companionTopbarShown(companion, assistant)) return null;
  const count = companionTopbarCount(companion, assistant);
  const fresh = !panel.openedBefore;
  const label = count > 0 ? `${name}, ${count} new` : fresh ? `${name}, new` : name;
  return (
    <HoverTip label={panel.open ? `Close ${name}` : name} kbd={kbd('mod', 'J')} delayMs={TOPBAR_TIP_DELAY_MS}>
      <button
        type="button"
        data-companion-button=""
        className={`t-icon-btn companion-topbar-btn${panel.open ? ' is-on' : ''}`}
        aria-label={label}
        aria-pressed={panel.open}
        onClick={() => {
          if (panel.open) return closeCompanionPanel();
          const needsReview = snapshot && companionTodayNeedsReview(snapshot.items, Date.now());
          openCompanionPanel(needsReview ? { tab: 'today' } : undefined);
        }}
        style={{
          minWidth: 26,
          height: 26,
          padding: '0 6px',
          flexShrink: 0,
          WebkitAppRegion: 'no-drag',
        } as React.CSSProperties}
      >
        <CompanionGlyph size={14} />
        {count > 0
          ? <span className="companion-topbar-btn__badge" aria-hidden="true">{count > 9 ? '9+' : count}</span>
          : fresh ? <span className="companion-topbar-btn__new" aria-hidden="true" /> : null}
      </button>
    </HoverTip>
  );
}
