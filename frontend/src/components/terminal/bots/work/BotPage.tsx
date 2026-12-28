import React from 'react';
import {
  faceChoices, faceSpec,
  type BotPermissionTier, type BotProfile, type BotProfileInput, type ChatPermissionChoice, type FaceIdentity,
} from 'michi-shared';
import {
  approveForMeRuntimeIds, declaredFullAccess, displayedPermissionChoice, ORDERED_PERMISSION_CHOICES, supportsChatYolo,
} from '../../../../lib/chatPermissionModes';
import { entityConnectionId } from '../../../../config/backendIdentity';
import { Button } from '../../../ui/controls';
import { HoverTip } from '../../../ui/Popover';
import { EditIcon, FolderIcon, FoldersIcon } from '../../icons';
import { SettingsNavRow, SettingsRow } from '../../pages/settings/SettingsSection';
import { useBotRuntime } from '../useBotRuntime';
import { BotFace } from './BotFace';
import { BotFacePicker } from './BotFacePicker';
import { BotModelRow } from './BotModelRow';
import { BotPageField } from './BotPageField';
import { BotPlaces } from './BotPlaces';
import { BotRoutineCard, type BotRoutine } from './BotRoutineCard';
import { placeName, type BotPlace } from './botScope';
import { BotSurface } from './BotSurface';
import { MadeRow, type BotMadeItem } from './MadeRow';
import { charterProblem, nameProblem, reasonOf } from './botWords';

export interface BotPageProps {
  bot: BotProfile;
  /** Every Bot of its machine; this one may be among them. */
  bots: readonly BotProfile[];
  places: readonly BotPlace[];
  routines: readonly BotRoutine[];
  routinesFailed?: boolean;
  made: readonly BotMadeItem[];
  /** What its memory is about, by topic; none, and there is no row for it. */
  remembers?: readonly string[];
  /** Stores what changed. Each callback that returns a promise rejects with an Error whose message says why it failed. */
  onSave: (patch: Partial<BotProfileInput>) => Promise<void> | void;
  onToggleRoutine: (routineId: string, on: boolean) => Promise<void> | void;
  onRunRoutine: (routineId: string) => Promise<void> | void;
  onOpenMade: (id: string) => void;
  onOpenMemory?: () => void;
  /** Asks first. */
  onArchive: () => Promise<void> | void;
  onClose: () => void;
}

/** One Bot, all in one place. Everything is changed where it stands and applies at once; there is no Save. */
export function BotPage(props: BotPageProps) {
  // Another Bot is another page: no typed text or open picker goes along.
  return <Page key={props.bot.id} {...props} />;
}

function Page({ bot: stored, bots, places, routines, routinesFailed = false, made, remembers = [], onSave, onToggleRoutine, onRunRoutine, onOpenMade, onOpenMemory, onArchive, onClose }: BotPageProps) {
  const id = React.useId();
  const connectionId = entityConnectionId(stored.id);
  const { bot, problems, change } = useBotChanges(stored, onSave);
  const others = React.useMemo(() => bots.filter((other) => other.id !== stored.id && other.archivedAt === null), [bots, stored.id]);
  const [facing, setFacing] = React.useState(false);
  const problem = (key: ChangeKey) => problems[key] && <p className="bot-surface__error" role="alert">{problems[key]}</p>;

  return (
    <BotSurface label={bot.name} onClose={onClose}>
      <div className="bot-page__who">
        {bot.builtin ? <BotFace seed={bot.seed} hue={bot.hue} builtin size={64} /> : (
          <HoverTip label="Change its face">
            <button type="button" className="bot-page__face" aria-label="Change its face" aria-expanded={facing} onClick={() => setFacing((open) => !open)}>
              <BotFace seed={bot.seed} hue={bot.hue} size={64} />
            </button>
          </HoverTip>
        )}
        <div className="bot-page__words">
          {bot.builtin ? <h1 className="bot-page__name" data-fixed="">{bot.name}</h1> : (
            <BotPageField label="Name" className="bot-page__name" value={stored.name} problemOf={(text) => nameProblem(text, others)} onSave={(name) => onSave({ name })} />
          )}
          <BotPageField label="What it looks after" placeholder="What does it look after?" className="bot-page__charter" multiline
            value={stored.charter} problemOf={charterProblem} onSave={(charter) => onSave({ charter })} />
        </div>
      </div>
      {facing && !bot.builtin && <PageFaces bot={bot} others={others} onChange={change} />}
      {problem('seed')}
      {problem('hue')}

      <section className="bot-surface__section" aria-labelledby={`${id}-where`}>
        <h2 id={`${id}-where`} className="t-small-heading">Where</h2>
        <Where labelledBy={`${id}-where`} bot={bot} others={others} places={places} onChange={(scope) => change({ scope })} />
        {problem('scope')}
      </section>

      {(routines.length > 0 || routinesFailed) && (
        <section className="bot-surface__section" aria-labelledby={`${id}-routines`}>
          <h2 id={`${id}-routines`} className="t-small-heading">Routines</h2>
          <div className="bot-page__cards">
            {routines.map((routine) => (
              <BotRoutineCard key={routine.id} routine={routine} onToggle={(on) => onToggleRoutine(routine.id, on)} onRun={() => onRunRoutine(routine.id)} />
            ))}
          </div>
          {routinesFailed && <p className="bot-surface__error" role="status">Couldn’t load them.</p>}
        </section>
      )}

      {made.length > 0 && (
        <section className="bot-surface__section" aria-labelledby={`${id}-made`}>
          <h2 id={`${id}-made`} className="t-small-heading">Made</h2>
          <div className="bot-page__cards">
            {made.map((item) => <MadeRow key={item.id} item={item} onOpen={() => onOpenMade(item.id)} />)}
          </div>
        </section>
      )}

      <section className="bot-surface__section" aria-labelledby={`${id}-settings`}>
        <h2 id={`${id}-settings`} className="t-small-heading">Settings</h2>
        <div className="bot-surface__rows">
          <BotModelRow connectionId={connectionId} runtime={bot.runtime} onChange={(runtime) => change({ runtime })} error={problems.runtime} />
          <PermissionsRow connectionId={connectionId} runtimeId={bot.runtime.runtimeId} tier={bot.permissionTier} onChange={(permissionTier) => change({ permissionTier })}>
            {problem('permissionTier')}
          </PermissionsRow>
          {remembers.length > 0 && onOpenMemory && (
            <SettingsNavRow label="Memory" value={<span className="bot-page__topics">{remembers.join(', ')}</span>} onOpen={onOpenMemory} />
          )}
          {!bot.builtin && <ArchiveRow name={stored.name} onArchive={onArchive} />}
        </div>
      </section>
    </BotSurface>
  );
}

type Changes = Pick<BotProfileInput, 'seed' | 'hue' | 'scope' | 'runtime' | 'permissionTier'>;
type ChangeKey = keyof Changes;

/**
 * The Bot as the person left it: a choice shows at once and is saved behind
 * it. One that fails goes back to what is stored and says why.
 */
function useBotChanges(stored: BotProfile, onSave: BotPageProps['onSave']) {
  const [ahead, setAhead] = React.useState<Changes>({});
  const [problems, setProblems] = React.useState<Partial<Record<ChangeKey, string>>>({});
  const revision = React.useRef(stored.revision);
  /** Saved, and shown from here until the stored Bot moves on. */
  const settled = React.useRef<Changes>({});
  /** Lets go of the choices in `gone`, unless a newer one took their place. */
  const drop = (gone: Changes) => setAhead((now) => {
    const next = { ...now };
    for (const key of Object.keys(gone) as ChangeKey[]) if (next[key] === gone[key]) delete next[key];
    return next;
  });

  React.useEffect(() => {
    if (revision.current === stored.revision) return;
    revision.current = stored.revision;
    drop(settled.current);
    settled.current = {};
  }, [stored.revision]);

  const change = async (patch: Changes) => {
    const [key] = Object.keys(patch) as [ChangeKey];
    const before = revision.current;
    setAhead((now) => ({ ...now, ...patch }));
    setProblems((now) => ({ ...now, [key]: undefined }));
    try {
      await onSave(patch);
      if (revision.current === before) settled.current = { ...settled.current, ...patch };
      else drop(patch);
    } catch (reason) {
      setProblems((now) => ({ ...now, [key]: reasonOf(reason, 'Couldn’t save.') }));
      drop(patch);
    }
  };
  return { bot: { ...stored, ...ahead }, problems, change: (patch: Changes) => { void change(patch); } };
}

const MORE_FACES = 5;

/** The picker as New Bot has it. The face it had when this opened stays first, so there is a way back. */
function PageFaces({ bot, others, onChange }: { bot: BotProfile; others: readonly BotProfile[]; onChange: (patch: Changes) => void }) {
  const [first] = React.useState<FaceIdentity>(() => faceSpec(bot.seed));
  const [name] = React.useState(bot.name);
  const [page, setPage] = React.useState(0);
  const faces = React.useMemo(() => {
    const used = [first, ...others.filter((other) => !other.builtin)];
    return page === 0 ? [first, ...faceChoices(name, used, MORE_FACES, 0)] : faceChoices(name, used, MORE_FACES + 1, page);
  }, [first, name, others, page]);
  return (
    <div className="bot-page__faces">
      <BotFacePicker faces={faces.map((face) => ({ seed: face.seed, hue: bot.hue }))} seed={bot.seed} hue={bot.hue}
        onFace={(face) => onChange({ seed: face.seed })} onHue={(hue) => onChange({ hue })} onShuffle={() => setPage((at) => at + 1)} />
    </div>
  );
}

function Where({ labelledBy, bot, others, places, onChange }: {
  labelledBy: string;
  bot: BotProfile;
  others: readonly BotProfile[];
  places: readonly BotPlace[];
  onChange: (scope: BotProfile['scope']) => void;
}) {
  const [editing, setEditing] = React.useState(false);
  const toggle = React.useRef<HTMLButtonElement>(null);
  const moved = React.useRef(false);
  // The two states' buttons take each other's place, and the focus goes along.
  React.useEffect(() => { if (moved.current) toggle.current?.focus(); }, [editing]);
  const turn = (to: boolean) => { moved.current = true; setEditing(to); };
  // A Bot nobody put anywhere works in every project.
  const where: BotProfile['scope'] = bot.scope.length ? bot.scope : [{ workspaceId: null }];
  if (editing) {
    return <>
      <BotPlaces labelledBy={labelledBy} places={places} bots={others} scope={bot.scope} onChange={onChange} />
      <Button ref={toggle} size="sm" className="bot-page__done" onClick={() => turn(false)}>Done</Button>
    </>;
  }
  return (
    <div className="bot-places__row">
      {where.map((item) => (
        <span key={`${item.workspaceId}/${item.path ?? ''}`} className="bot-place">
          {item.workspaceId === null ? <FoldersIcon /> : <FolderIcon />}
          <span className="bot-place__name">{placeName(item, places)}</span>
        </span>
      ))}
      <HoverTip label="Change where it works">
        <button ref={toggle} type="button" className="t-icon-btn bot-surface__icon" aria-label="Change where it works" onClick={() => turn(true)}><EditIcon /></button>
      </HoverTip>
    </div>
  );
}

const CHOICE_OF: Record<BotPermissionTier, ChatPermissionChoice> = { ask: 'ask', approve_for_me: 'approve', trust: 'trust', yolo: 'yolo' };
const TIER_OF: Record<ChatPermissionChoice, BotPermissionTier> = { ask: 'ask', approve: 'approve_for_me', trust: 'trust', yolo: 'yolo' };

/** The modes chats have, as far as the Bot's runtime has them. */
function PermissionsRow({ connectionId, runtimeId, tier, onChange, children }: {
  connectionId: string;
  runtimeId: string;
  tier: BotPermissionTier;
  onChange: (tier: BotPermissionTier) => void;
  children?: React.ReactNode;
}) {
  const id = React.useId();
  const { status } = useBotRuntime(connectionId);
  const yolo = supportsChatYolo(runtimeId, declaredFullAccess(status));
  const approve = approveForMeRuntimeIds(status).includes(runtimeId);
  return (
    <SettingsRow label="Permissions" labelFor={id}
      control={(
        <select id={id} className="ui-select settings-row__select" value={displayedPermissionChoice(CHOICE_OF[tier], yolo, approve)}
          onChange={(event) => onChange(TIER_OF[event.target.value as ChatPermissionChoice])}>
          {ORDERED_PERMISSION_CHOICES.filter(({ mode }) => (yolo || mode !== 'yolo') && (approve || mode !== 'approve'))
            .map(({ mode, label }) => <option key={mode} value={mode}>{label}</option>)}
        </select>
      )}>{children}</SettingsRow>
  );
}

function ArchiveRow({ name, onArchive }: { name: string; onArchive: () => Promise<void> | void }) {
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  const archive = async () => {
    setBusy(true);
    setProblem(null);
    try { await onArchive(); } catch (reason) { setProblem(reasonOf(reason, 'Couldn’t archive it.')); } finally { setBusy(false); }
  };
  return (
    <SettingsRow className="settings-nav-row"
      label={<button type="button" className="settings-nav-row__button" disabled={busy} onClick={() => { void archive(); }}>Archive {name}</button>}>
      {problem && <p className="bot-surface__error" role="alert">{problem}</p>}
    </SettingsRow>
  );
}
