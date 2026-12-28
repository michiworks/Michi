import type { ReactNode } from 'react';
import type { BotProfile, BotScope } from 'michi-shared';
import { FolderIcon, FoldersIcon } from '../../icons';
import { BotFace } from './BotFace';
import { botsAt, botsOnlyAt, covers, foldersOf, togglePlace, type BotPlace } from './botScope';

/** Where a Bot works: every project, then each workspace with its top folders, and who is there already. */
export function BotPlaces({ labelledBy, places, bots, scope, onChange }: {
  labelledBy: string;
  places: readonly BotPlace[];
  /** The other Bots. */
  bots: readonly BotProfile[];
  scope: readonly BotScope[];
  onChange: (scope: BotScope[]) => void;
}) {
  const chip = (place: BotScope, name: string, there: readonly BotProfile[], icon?: ReactNode) => (
    <button key={place.path ?? ''} type="button" className="bot-place" aria-pressed={covers(scope, place)} onClick={() => onChange(togglePlace(scope, place))}>
      {icon}
      <span className="bot-place__name">{name}</span>
      {there.map((bot) => <BotFace key={bot.id} seed={bot.seed} hue={bot.hue} builtin={bot.builtin} size={18} />)}
      {there.length > 0 && <span className="sr-only">, with {there.map((bot) => bot.name).join(', ')}</span>}
    </button>
  );
  return (
    <div role="group" aria-labelledby={labelledBy} className="bot-places">
      <div className="bot-places__row">{chip({ workspaceId: null }, 'Every project', botsAt(bots, { workspaceId: null }), <FoldersIcon />)}</div>
      {places.map((place) => {
        const folders = foldersOf(place, scope);
        return (
          <div key={place.id} className="bot-places__row">
            {chip({ workspaceId: place.id }, place.name, botsOnlyAt(bots, place.id, folders), <FolderIcon />)}
            {folders.map((path) => chip({ workspaceId: place.id, path }, path, botsAt(bots, { workspaceId: place.id, path })))}
          </div>
        );
      })}
    </div>
  );
}
