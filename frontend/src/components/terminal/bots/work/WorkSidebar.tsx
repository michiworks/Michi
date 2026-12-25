import { needsYou, type BotProfile, type BotsSnapshot, type DecisionDto } from 'michi-shared';
import { useNow } from '../../../../hooks/useNow';
import { usePrefs } from '../../../../state/prefs';
import { HoverTip } from '../../../ui/Popover';
import { EyeIcon, EyeOffIcon, PlusIcon } from '../../icons';
import { RollingCount } from '../../RollingCount';
import { SidebarScroller } from '../../SidebarScroller';
import { BotFace, type BotMood } from './BotFace';
import { NeedsYou } from './NeedsYou';
import { WorkRow } from './WorkRow';

export interface WorkSidebarProps {
  snapshot: BotsSnapshot;
  /** What is on screen: its row is the current one. */
  current?: { kind: 'decision' | 'bot'; id: string } | null;
  /** The clock "today" is read from; tests pass a fixed one. */
  now?: number;
  onOpenDecision: (decision: DecisionDto) => void;
  onOpenBot: (botId: string) => void;
  onNewBot: () => void;
  newBotOpen?: boolean;
}

/** What a Bot's face says about its work, most pressing first. */
function moodOf(bot: BotProfile, { tasks }: BotsSnapshot, asking: ReadonlySet<string>): BotMood {
  if (asking.has(bot.id)) return 'needs';
  const own = tasks.filter((task) => task.botId === bot.id);
  if (own.some((task) => task.parentId === null && task.outcome === 'done' && task.seenAt === null)) return 'done';
  return own.some((task) => task.state === 'working') ? 'working' : 'idle';
}

/**
 * The left column in Bot mode: what needs the user, then the Bots alone; a
 * Bot's tasks are in its Tasks list (owner 2026-12-24). No progress, counts,
 * bars or unread dots on the Bots (owner 2026-12-23).
 */
export function WorkSidebar({ snapshot, current = null, now: fixedNow, onOpenDecision, onOpenBot, onNewBot, newBotOpen = false }: WorkSidebarProps) {
  const { prefs, setPref } = usePrefs();
  const clock = useNow(60_000, fixedNow === undefined);
  const now = fixedNow ?? clock;
  const waiting = needsYou(snapshot);
  const asking = new Set(waiting.map((decision) => decision.botId));
  // With nothing waiting there is no heading, so no eye to press: the Bots show whatever the eye was left at.
  const only = prefs.botsNeedsYouOnly && waiting.length > 0;
  const isCurrent = (kind: NonNullable<typeof current>['kind'], id: string) => current?.kind === kind && current.id === id;
  return (
    <div className="area-side work-side">
      <SidebarScroller className="area-side__grow">
        {waiting.length > 0 && (
          <section aria-label={`Needs you, ${waiting.length}`}>
            <div className="sidebar-section-label work-side__head">
              <span>{only ? 'Only needs you' : 'Needs you'}</span>
              <RollingCount className="work-side__count" value={waiting.length} />
              <HoverTip label={only ? 'Show everything' : 'Show only Needs you'}>
                <button type="button" className="t-icon-btn sidebar-view-search" aria-label="Show only Needs you" aria-pressed={only}
                  onClick={() => setPref('botsNeedsYouOnly', !only)}>
                  {only ? <EyeOffIcon /> : <EyeIcon />}
                </button>
              </HoverTip>
            </div>
            <NeedsYou snapshot={snapshot} waiting={waiting} now={now} onOpenDecision={onOpenDecision}
              openDecisionId={current?.kind === 'decision' ? current.id : null} />
          </section>
        )}
        {!only && (
          <section aria-label="Bots">
            <div className="sidebar-section-label work-side__head">
              <span>Bots</span>
              <HoverTip label="New Bot">
                <button type="button" className="t-icon-btn sidebar-view-search" aria-label="New Bot" aria-pressed={newBotOpen} onClick={onNewBot}><PlusIcon /></button>
              </HoverTip>
            </div>
            {snapshot.bots.filter((bot) => bot.archivedAt === null).map((bot) => (
              <WorkRow key={bot.id} className="is-strong" current={isCurrent('bot', bot.id)} onOpen={() => onOpenBot(bot.id)}
                mark={<BotFace seed={bot.seed} hue={bot.hue} builtin={bot.builtin} size={22} mood={moodOf(bot, snapshot, asking)} />}>
                <span className="sb-row-title bot-row__title">{bot.name}</span>
              </WorkRow>
            ))}
          </section>
        )}
      </SidebarScroller>
    </div>
  );
}
