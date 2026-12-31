import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { taskGroups } from 'michi-shared';
import { entityConnectionId } from '../../../config/backendIdentity';
import { dispatchBotRoute, useBotRoute, type BotDetailsTab } from '../../../state/bots/botRoute';
import { useWorkStatus } from '../../../state/bots/workHooks';
import { reloadWork } from '../../../state/bots/workStore';
import { Button } from '../../ui/controls';
import { SkeletonList } from '../../ui/Loading';
import { tabStripKeyTarget } from '../tabKeys';
import { SideCaption } from './SideCaption';
import { BotArtifactsView } from './work/BotArtifactsView';
import { BotTasksView, taskPageOf } from './work/BotTasksView';
import { useWorkSnapshot } from './work/useWorkSnapshot';

const TABS: ReadonlyArray<{ id: BotDetailsTab; label: string }> = [
  { id: 'tasks', label: 'Tasks' }, { id: 'artifacts', label: 'Artifacts' }, { id: 'settings', label: 'Settings' },
];

/** A Bot's details (owner 2026-12-28, mocks/bots-task-artifacts): its tasks, what it made and its settings, a tab each. */
export function BotDetails({ botId, tab, settings }: { botId: string; tab: BotDetailsTab; settings: ReactNode }) {
  const id = useId();
  const snapshot = useWorkSnapshot();
  const status = useWorkStatus(botId);
  const { side } = useBotRoute();
  const buttons = useRef(new Map<BotDetailsTab, HTMLButtonElement>());
  // One choice for both lists: what is looked for in one is often in the other.
  const [every, setEvery] = useState(false);

  const show = (to: BotDetailsTab) => dispatchBotRoute({ type: 'details', tab: to });
  const onKeyDown = (event: KeyboardEvent, from: number) => {
    const next = tabStripKeyTarget(event, from, TABS.length);
    if (next === null) return;
    event.preventDefault();
    show(TABS[next].id);
    buttons.current.get(TABS[next].id)?.focus();
  };
  const zoom = (on: boolean) => {
    dispatchBotRoute({ type: 'zoom', on });
    if (!on || side.length > 1) return;
    // Beside the list there is room for a page: the first task that needs its person, or goes on; the newest thing made.
    if (tab === 'tasks') {
      const groups = taskGroups(snapshot, every ? null : botId);
      const first = [...groups.needs_you, ...groups.working, ...groups.waiting][0];
      if (first) dispatchBotRoute({ type: 'pick', page: taskPageOf(snapshot.tasks, first.id) });
    } else {
      const first = snapshot.made.find((page) => every || page.botId === botId);
      if (first) dispatchBotRoute({ type: 'pick', page: { kind: 'made', pageId: first.id } });
    }
  };
  const close = () => {
    dispatchBotRoute({ type: 'zoom', on: false });
    dispatchBotRoute({ type: 'close' });
  };

  const label = TABS.find((one) => one.id === tab)!.label;
  const read = snapshot.bots.some((bot) => entityConnectionId(bot.id) === entityConnectionId(botId));
  const retry = () => { void reloadWork(); };
  return (
    <>
      <SideCaption title={label} onZoom={tab === 'settings' ? null : zoom} onClose={close} tabs={(
        <div className="bot-mode__tabs" role="tablist" aria-label="Details">
          {TABS.map((one, i) => (
            <button key={one.id} ref={(element) => { if (element) buttons.current.set(one.id, element); else buttons.current.delete(one.id); }}
              type="button" role="tab" className="bot-mode__tab" id={`${id}-${one.id}`} aria-selected={one.id === tab} aria-controls={one.id === tab ? `${id}-panel` : undefined}
              tabIndex={one.id === tab ? 0 : -1} onClick={() => show(one.id)} onKeyDown={(event) => onKeyDown(event, i)}>{one.label}</button>
          ))}
        </div>
      )} />
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${tab}`} className="bot-mode__panel">
        {tab === 'settings' ? settings
          : !read ? (status === 'error' ? <p className="bot-mode__note" role="alert">Couldn’t load {tab}. <Button size="sm" onClick={retry}>Retry</Button></p>
            : <SkeletonList label={`Loading ${tab}…`} onRetry={retry} />)
          : tab === 'tasks' ? <BotTasksView botId={botId} every={every} onEvery={setEvery} />
            : <BotArtifactsView botId={botId} every={every} onEvery={setEvery} />}
      </div>
    </>
  );
}
