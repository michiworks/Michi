import React from 'react';
import { needYou } from '../../../lib/needYou';
import { HoverTip } from '../../ui/Popover';
import type { ShellArea } from '../../../state/shellArea';
import { ChatIcon, ClockIcon, PagesIcon, SettingsIcon, UsersIcon, type IconComponent } from '../icons';
import './rail.css';

export const AREA_RAIL_WIDTH = 48;

export interface RailBadges {
  /** Things waiting on you on the Spaces Home. */
  spacesWaiting: number;
  /** Questions in Needs you, across every Bot. */
  botsWaiting: number;
  /** First generation, or a conversation started in a Space, is running. */
  scheduledRunning: boolean;
  /** A conversation started in a Space finished and has not been opened. */
  conversationsDone: boolean;
  /** The Meta agent stopped (for example, its tool check failed). */
  settingsAlert: boolean;
}

export const NO_RAIL_BADGES: RailBadges = { spacesWaiting: 0, botsWaiting: 0, scheduledRunning: false, conversationsDone: false, settingsAlert: false };

const ITEMS: ReadonlyArray<{ area: ShellArea; label: string; short: string; Icon: IconComponent }> = [
  { area: 'conversations', label: 'Conversations', short: 'Chats', Icon: ChatIcon },
  // Only while Settings › Experimental › Bots is on (itemsFor).
  { area: 'bots', label: 'Bots', short: 'Bots', Icon: UsersIcon },
  { area: 'spaces', label: 'Pages', short: 'Pages', Icon: PagesIcon },
  { area: 'scheduled', label: 'Scheduled', short: 'Scheduled', Icon: ClockIcon },
  { area: 'settings', label: 'Settings', short: 'Settings', Icon: SettingsIcon },
];

const itemsFor = (botMode: boolean) => (botMode ? ITEMS : ITEMS.filter((item) => item.area !== 'bots'));

function describe(area: ShellArea, label: string, badges: RailBadges): { name: string; badge: React.ReactNode } {
  if (area === 'spaces') return { name: label, badge: null };
  if (area === 'bots') {
    const { botsWaiting: count } = badges;
    return {
      name: count ? `${label}, ${count} ${needYou(count)}` : label,
      badge: <i aria-hidden className="area-rail__dot area-rail__dot--count shell-badge-dot" data-set={count > 0 || undefined}>{count > 9 ? '9+' : count || ''}</i>,
    };
  }
  const [set, tone, status] = area === 'scheduled' ? [badges.scheduledRunning, 'run', 'running']
    : area === 'settings' ? [badges.settingsAlert, 'warn', 'needs attention']
    : [badges.conversationsDone, 'done', 'finished'];
  return {
    name: set ? `${label}, ${status}` : label,
    badge: <i aria-hidden className="area-rail__dot shell-badge-dot" data-tone={set ? tone : undefined} data-set={set || undefined} />,
  };
}

/** The leftmost column: one button per area. Settings sits at the bottom. */
export function AreaRail({ area, onSelect, badges = NO_RAIL_BADGES, settingsOpen = false, botMode = false }: {
  area: ShellArea;
  onSelect: (area: ShellArea) => void;
  badges?: RailBadges;
  settingsOpen?: boolean;
  /** Settings › Experimental › Bots: the Bots area is offered. */
  botMode?: boolean;
}) {
  return (
    <nav className="area-rail" aria-label="Areas" style={{ width: AREA_RAIL_WIDTH }}>
      {itemsFor(botMode).map(({ area: id, label, Icon }) => {
        const { name, badge } = describe(id, label, badges);
        return (
          <React.Fragment key={id}>
            {id === 'settings' && <span className="area-rail__spacer" aria-hidden="true" />}
            <HoverTip label={label} delayMs={300} side="right">
              <button
                type="button"
                className="area-rail__btn"
                data-area={id}
                aria-label={name}
                aria-current={id !== 'settings' && area === id ? 'page' : undefined}
                aria-haspopup={id === 'settings' ? 'dialog' : undefined}
                aria-expanded={id === 'settings' ? settingsOpen : undefined}
                onClick={() => onSelect(id)}
              >
                <Icon size="lg" />
                {badge}
              </button>
            </HoverTip>
          </React.Fragment>
        );
      })}
    </nav>
  );
}

/** The same areas as a labelled row, for the top of the phone drawer, which has no rail. */
export function AreaTabs({ area, onSelect, badges = NO_RAIL_BADGES, settingsOpen = false, botMode = false }: {
  area: ShellArea;
  onSelect: (area: ShellArea) => void;
  badges?: RailBadges;
  settingsOpen?: boolean;
  botMode?: boolean;
}) {
  return (
    <nav className="area-tabs" aria-label="Areas">
      {itemsFor(botMode).map(({ area: id, label, short, Icon }) => {
        const { name, badge } = describe(id, label, badges);
        return (
          <button
            key={id}
            type="button"
            className="area-tabs__btn"
            data-area={id}
            aria-label={name}
            aria-current={id !== 'settings' && area === id ? 'page' : undefined}
            aria-haspopup={id === 'settings' ? 'dialog' : undefined}
            aria-expanded={id === 'settings' ? settingsOpen : undefined}
            onClick={() => onSelect(id)}
          >
            <span className="area-tabs__icon">
              <Icon size="lg" />
              {badge}
            </span>
            <span aria-hidden="true">{short}</span>
          </button>
        );
      })}
    </nav>
  );
}
