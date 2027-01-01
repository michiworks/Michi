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
import { ChevronDownIcon, FolderIcon, FoldersIcon } from '../../icons';
import { SettingsNavRow, SettingsRow } from '../../pages/settings/SettingsSection';
import { useBotRuntime } from '../useBotRuntime';
import { BotFace } from './BotFace';
import { BotFacePicker } from './BotFacePicker';
import { BotModelRow } from './BotModelRow';
import { BotPageField } from './BotPageField';
import { BotPlaces } from './BotPlaces';
import { placeName, type BotPlace } from './botScope';
import { BotSurface } from './BotSurface';
import { charterProblem, nameProblem, reasonOf } from './botWords';

export interface BotPageProps {
  bot: BotProfile;
  /** Every Bot of its machine; this one may be among them. */
  bots: readonly BotProfile[];
  places: readonly BotPlace[];
  /** What its memory is about, by topic; none, and there is no row for it. */
  remembers?: readonly string[];
  /** Stores what changed. Each callback that returns a promise rejects with an Error whose message says why it failed. */
  onSave: (patch: Partial<BotProfileInput>) => Promise<void> | void;
  onOpenMemory?: () => void;
  /** Asks first. */
  onArchive: () => Promise<void> | void;
}

/** Who a Bot is and how it works. Everything is changed where it stands and applies at once; there is no Save. */
export function BotPage(props: BotPageProps) {
  // Another Bot is another page: no typed text or open picker goes along.
  return <Page key={props.bot.id} {...props} />;
}

function Page({ bot: stored, bots, places, remembers = [], onSave, onOpenMemory, onArchive }: BotPageProps) {
  const connectionId = entityConnectionId(stored.id);
  const { bot, problems, change } = useBotChanges(stored, onSave);
  const others = React.useMemo(() => bots.filter((other) => other.id !== stored.id && other.archivedAt === null), [bots, stored.id]);
  const [facing, setFacing] = React.useState(false);
  const problem = (key: ChangeKey) => problems[key] && <p className="bot-surface__error" role="alert">{problems[key]}</p>;

  return (
    <BotSurface label={bot.name}>
      <div className="bot-page__who">
        {bot.builtin ? <BotFace seed={bot.seed} hue={bot.hue} builtin size={96} /> : (
          <HoverTip label="Change its face">
            <button type="button" className="bot-page__face" aria-label="Change its face" aria-expanded={facing} onClick={() => setFacing((open) => !open)}>
              <BotFace seed={bot.seed} hue={bot.hue} size={96} />
            </button>
          </HoverTip>
        )}
        {facing && !bot.builtin && <PageFaces bot={bot} others={others} onChange={change} />}
        <div className="bot-page__words">
          {bot.builtin ? <h1 className="bot-page__name" data-fixed="">{bot.name}</h1> : (
            <BotPageField label="Name" className="bot-page__name" value={stored.name} problemOf={(text) => nameProblem(text, others)} onSave={(name) => onSave({ name })} />
          )}
          <BotPageField label="What it looks after" placeholder="What does it look after?" className="bot-page__charter" multiline
            value={stored.charter} problemOf={charterProblem} onSave={(charter) => onSave({ charter })} />
        </div>
      </div>
      {problem('seed')}
      {problem('hue')}

      <div className="bot-surface__rows">
        <WhereRow bot={bot} others={others} places={places} onChange={(scope) => change({ scope })}>{problem('scope')}</WhereRow>
        <BotModelRow connectionId={connectionId} runtime={bot.runtime} onChange={(runtime) => change({ runtime })} error={problems.runtime} />
        <PermissionsRow connectionId={connectionId} runtimeId={bot.runtime.runtimeId} tier={bot.permissionTier} onChange={(permissionTier) => change({ permissionTier })}>
          {problem('permissionTier')}
        </PermissionsRow>
        {remembers.length > 0 && onOpenMemory && (
          <SettingsNavRow label="Memory" value={<span className="bot-page__topics">{remembers.join(', ')}</span>} onOpen={onOpenMemory} />
        )}
      </div>
      {!bot.builtin && <div className="bot-surface__rows"><ArchiveRow name={stored.name} onArchive={onArchive} /></div>}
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
    <BotFacePicker faces={faces.map((face) => ({ seed: face.seed, hue: bot.hue }))} seed={bot.seed} hue={bot.hue}
      onFace={(face) => onChange({ seed: face.seed })} onHue={(hue) => onChange({ hue })} onShuffle={() => setPage((at) => at + 1)} />
  );
}

/** Where it works, by name; the places to pick from open under it. */
function WhereRow({ bot, others, places, onChange, children }: {
  bot: BotProfile;
  others: readonly BotProfile[];
  places: readonly BotPlace[];
  onChange: (scope: BotProfile['scope']) => void;
  children?: React.ReactNode;
}) {
  const id = React.useId();
  const [open, setOpen] = React.useState(false);
  // A Bot nobody put anywhere works in every project.
  const where: BotProfile['scope'] = bot.scope.length ? bot.scope : [{ workspaceId: null }];
  return (
    <SettingsRow label="Where" labelId={`${id}-label`}
      control={(
        <Button className="bot-page__where" aria-labelledby={`${id}-label ${id}-now`} aria-expanded={open} onClick={() => setOpen((was) => !was)}>
          {where[0].workspaceId === null ? <FoldersIcon /> : <FolderIcon />}
          <span id={`${id}-now`} className="bot-place__name">{where.map((item) => placeName(item, places)).join(', ')}</span>
          <ChevronDownIcon size="sm" />
        </Button>
      )}>
      {open && <BotPlaces labelledBy={`${id}-label`} places={places} bots={others} scope={bot.scope} onChange={onChange} />}
      {children}
    </SettingsRow>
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
    <SettingsRow label={`Archive ${name}`} control={<Button aria-label={`Archive ${name}`} disabled={busy} onClick={() => { void archive(); }}>Archive</Button>}>
      {problem && <p className="bot-surface__error" role="alert">{problem}</p>}
    </SettingsRow>
  );
}
