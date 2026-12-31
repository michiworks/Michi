import { useMemo, useState } from 'react';
import { useNow } from '../../../../hooks/useNow';
import { botRouteZoomed, dispatchBotRoute, useBotRoute } from '../../../../state/bots/botRoute';
import { artifactRowTime, groupArtifactsByTime } from '../../artifacts/artifactListModel';
import { SearchIcon } from '../../icons';
import { EveryBot } from './BotTasksView';
import { madeKind, madeTitle } from './madeKind';
import { MadeRow } from './MadeRow';
import { botOf } from './taskStepsView';
import { useWorkSnapshot } from './useWorkSnapshot';
import './botTasks.css';

/** Everything a Bot made in one list, by day as in the Artifacts drawer. A row opens it in this same column, with Back to the list. */
export function BotArtifactsView({ botId, every, onEvery }: { botId: string; every: boolean; onEvery: (every: boolean) => void }) {
  const { bots, made } = useWorkSnapshot();
  const route = useBotRoute();
  const at = useNow(60_000);
  const [query, setQuery] = useState('');
  const all = useMemo(() => made.filter((page) => every || page.botId === botId), [made, every, botId]);
  const words = query.trim().toLowerCase();
  const found = words ? all.filter((page) => [madeTitle(page), page.task?.title, madeKind(page.file)].some((text) => text?.toLowerCase().includes(words))) : all;
  const beside = botRouteZoomed(route) ? route.side.find((page) => page.kind === 'made') : undefined;
  return (
    <section className="bot-tasks">
      <div className="bot-tasks__top">
        <label className="bot-tasks__find">
          <SearchIcon />
          <input type="search" value={query} placeholder="Search" aria-label="Search artifacts" onChange={(event) => setQuery(event.target.value)} />
        </label>
        <EveryBot every={every} onEvery={onEvery} />
      </div>
      <div className="bot-tasks__scroll term-scrollbar">
        {groupArtifactsByTime(found, at).map((group) => (
          <section key={group.key} className="bot-tasks__group" aria-label={group.label}>
            <h3 className="bot-tasks__heading">{group.label}</h3>
            {group.rows.map((page) => (
              <MadeRow key={page.id} page={page} current={page.id === beside?.pageId}
                line={[madeKind(page.file), every ? botOf(bots, page.botId).name : null, page.task?.title].filter(Boolean).join(' · ')}
                aside={<span className="bot-tasks__when">{artifactRowTime(page.updatedAt, at, group.byDay)}</span>}
                onOpen={() => dispatchBotRoute({ type: 'pick', page: { kind: 'made', pageId: page.id } })} />
            ))}
          </section>
        ))}
        {!found.length && <p className="bot-tasks__empty">{all.length ? 'No matches.' : 'No artifacts yet.'}</p>}
      </div>
    </section>
  );
}
