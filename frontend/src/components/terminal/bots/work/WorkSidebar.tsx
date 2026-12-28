import { needsYou, type BotsSnapshot, type DecisionDto } from 'michi-shared';
import { entityConnectionId, LOCAL_BACKEND_CONNECTION_ID } from '../../../../config/backendIdentity';
import type { BotMachine } from '../../../../state/bots/botMachines';
import { useNow } from '../../../../hooks/useNow';
import { usePrefs } from '../../../../state/prefs';
import { Button } from '../../../ui/controls';
import { HoverTip } from '../../../ui/Popover';
import { BaselineCloud } from '../../../WorkspaceLocation';
import { EyeIcon, EyeOffIcon, PlusIcon } from '../../icons';
import { RollingCount } from '../../RollingCount';
import { SidebarScroller } from '../../SidebarScroller';
import { botLine } from './botLine';
import { BotListRow } from './BotListRow';
import { NeedsYou } from './NeedsYou';
import { WorkRow } from './WorkRow';

/** One machine's Bots: `failed` when they could not be read. */
export type WorkSideMachine = Pick<BotMachine, 'connectionId' | 'name' | 'remote' | 'offline'> & { failed?: boolean };

export interface WorkSidebarProps {
  snapshot: BotsSnapshot;
  /** Whose Bots these are, this machine first. Left out, they are all this one's. */
  machines?: readonly WorkSideMachine[];
  /** Conversations with a reply being written: a Bot that answers in its own is at work. */
  replying?: readonly string[];
  /** What is on screen: its row is the current one. */
  current?: { kind: 'decision' | 'bot'; id: string } | null;
  /** The clock "today" is read from; tests pass a fixed one. */
  now?: number;
  onOpenDecision: (decision: DecisionDto) => void;
  onOpenBot: (botId: string) => void;
  onNewBot: () => void;
  /** Reads a machine's Bots again. */
  onRetry?: (connectionId: string) => void;
  newBotOpen?: boolean;
}

const HERE: WorkSideMachine = { connectionId: LOCAL_BACKEND_CONNECTION_ID, name: '', remote: false, offline: false };

/** Up to this many Bots there is room for larger faces and two lines of words each; with more, those at rest are a name alone. */
const ROOMY = 6;

/**
 * The left column in Bot mode: what needs the user, then the Bots alone, each
 * with one line of what it is at or what it did last (owner 2026-12-26, mock
 * mocks/bots-sidebar A); a Bot's tasks are in its Tasks list (owner
 * 2026-12-24). No progress, counts, bars or unread dots on the Bots (owner
 * 2026-12-23). They keep their places whatever they do. With remote machines
 * the Bots stand under the name of the machine they live on, and what needs
 * the user stays one list (owner 2026-12-26).
 */
export function WorkSidebar({ snapshot, machines = [], replying = [], current = null, now: fixedNow, onOpenDecision, onOpenBot, onNewBot, onRetry, newBotOpen = false }: WorkSidebarProps) {
  const { prefs, setPref } = usePrefs();
  const clock = useNow(60_000, fixedNow === undefined);
  const now = fixedNow ?? clock;
  const waiting = needsYou(snapshot);
  const live = snapshot.bots.filter((bot) => bot.archivedAt === null);
  const roomy = live.length <= ROOMY;
  const faceSize = roomy ? 40 : 34;
  // With nothing waiting there is no heading, so no eye to press: the Bots show whatever the eye was left at.
  const only = prefs.botsNeedsYouOnly && waiting.length > 0;
  const remotes = machines.some((machine) => machine.remote);
  const isCurrent = (kind: NonNullable<typeof current>['kind'], id: string) => current?.kind === kind && current.id === id;
  return (
    <div className="area-side work-side" data-roomy={roomy || undefined}>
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
            <NeedsYou snapshot={snapshot} waiting={waiting} now={now} faceSize={faceSize} onOpenDecision={onOpenDecision}
              openDecisionId={current?.kind === 'decision' ? current.id : null} />
          </section>
        )}
        {!only && (remotes ? machines : [HERE]).map((machine) => (
          <section key={machine.connectionId} aria-label={remotes ? `Bots on ${machine.name}` : 'Bots'}>
            <div className="sidebar-section-label work-side__head">
              <span className="work-side__machine">{remotes ? machine.name : 'Bots'}</span>
              {machine.remote && <BaselineCloud />}
              {machine.offline && <span className="work-side__offline">Offline</span>}
              {!machine.remote && (
                <HoverTip label="New Bot">
                  <button type="button" className="t-icon-btn sidebar-view-search" aria-label="New Bot" aria-pressed={newBotOpen} onClick={onNewBot}><PlusIcon /></button>
                </HoverTip>
              )}
            </div>
            {machine.failed && !machine.offline && (
              <div className="area-side__note" data-state="failed" role="status">
                <span>Couldn’t load Bots.</span>
                <Button size="sm" variant="ghost" onClick={() => onRetry?.(machine.connectionId)}>Retry</Button>
              </div>
            )}
            {live.filter((bot) => !remotes || entityConnectionId(bot.id) === machine.connectionId).map((bot) => {
              const line = botLine(bot, snapshot, { waiting, replying: replying.includes(bot.nodeId), at: now });
              return (
                <BotListRow key={bot.id} bot={bot} line={line} faceSize={faceSize} short={!roomy && line.quiet} away={machine.offline}
                  label={machine.remote ? `${bot.name}, on ${machine.name}${machine.offline ? ', offline' : ''}` : bot.name}
                  current={isCurrent('bot', bot.id)} onOpen={() => onOpenBot(bot.id)} />
              );
            })}
            {live.length === 1 && !machine.remote && (
              <WorkRow className="is-strong is-new" current={newBotOpen} onOpen={onNewBot} mark={<span className="bot-row__new"><PlusIcon /></span>}>
                <span className="sb-row-title bot-row__title">New Bot</span>
              </WorkRow>
            )}
          </section>
        ))}
      </SidebarScroller>
    </div>
  );
}
