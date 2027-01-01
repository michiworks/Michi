import React from 'react';
import { faceChoices, type BotProfile, type BotProfileInput, type BotRuntimeProfile, type BotScope, type FaceIdentity } from 'michi-shared';
import { entityConnectionId, LOCAL_BACKEND_CONNECTION_ID } from '../../../../config/backendIdentity';
import { isPhoneLayout } from '../../../../hooks/usePhoneLayout';
import { isImeComposing } from '../../../../lib/ime';
import type { BotMachine } from '../../../../state/bots/botMachines';
import { Button } from '../../../ui/controls';
import { CloudIcon, LaptopIcon } from '../../icons';
import { SettingsRow } from '../../pages/settings/SettingsSection';
import { useBotRuntime } from '../useBotRuntime';
import { BotFace } from './BotFace';
import { BotFacePicker } from './BotFacePicker';
import { BotModelRow } from './BotModelRow';
import { BotPlaces } from './BotPlaces';
import type { BotPlace } from './botScope';
import { BotSurface } from './BotSurface';
import { charterProblem, nameProblem, reasonOf } from './botWords';

export interface NewBotProps {
  /** Every Bot there is: a new one takes no face of theirs, nor a name of its own machine's. */
  bots: readonly BotProfile[];
  /** The machines it can live on; with only one there is nothing to choose. */
  machines?: readonly Pick<BotMachine, 'connectionId' | 'name' | 'remote'>[];
  connectionId?: string;
  onMachine?: (connectionId: string) => void;
  /** That machine's. */
  places: readonly BotPlace[];
  /** Rejects with an Error whose message says, in plain words, why it was not created. */
  onCreate: (input: BotProfileInput) => Promise<void> | void;
  onClose: () => void;
}

const FACES = 6;

/**
 * New Bot. Only the name is required. Its face is made from the name and
 * follows it until the person picks one; then it stays, whatever they type.
 */
export function NewBot({ bots, machines = [], connectionId = LOCAL_BACKEND_CONNECTION_ID, onMachine, places, onCreate, onClose }: NewBotProps) {
  const id = React.useId();
  const { defaultRuntime } = useBotRuntime(connectionId);
  const [name, setName] = React.useState('');
  const [charter, setCharter] = React.useState('');
  const [page, setPage] = React.useState(0);
  /** A picked face, with the name its page of choices was made from, so that the page stays too. */
  const [picked, setPicked] = React.useState<{ seed: string; from: string } | null>(null);
  const [hue, setHue] = React.useState<number | null>(null);
  const [scope, setScope] = React.useState<BotScope[]>([]);
  const [runtime, setRuntime] = React.useState<BotRuntimeProfile | null>(null);
  const [problem, setProblem] = React.useState<{ at: 'name' | 'charter' | 'send'; text: string } | null>(null);
  const [creating, setCreating] = React.useState(false);
  const nameField = React.useRef<HTMLInputElement>(null);
  const charterField = React.useRef<HTMLTextAreaElement>(null);

  // A phone's keyboard would cover the faces, so there the name waits for a tap.
  React.useEffect(() => { if (!isPhoneLayout()) nameField.current?.focus(); }, []);

  const live = React.useMemo(() => bots.filter((bot) => bot.archivedAt === null), [bots]);
  const housemates = live.filter((bot) => entityConnectionId(bot.id) === connectionId);
  const facesOf = React.useCallback((from: string, at: number): FaceIdentity[] =>
    faceChoices(from, live.filter((bot) => !bot.builtin), FACES, at), [live]);
  const from = picked?.from ?? (name.trim() || 'new');
  // Six faces take a few tens of milliseconds: the letters come first.
  const drawnFrom = React.useDeferredValue(from);
  const made = React.useMemo(() => facesOf(drawnFrom, page), [facesOf, drawnFrom, page]);
  const faceIn = (faces: readonly FaceIdentity[]) => {
    const face = faces.find((item) => item.seed === picked?.seed) ?? faces[0];
    return { seed: face.seed, hue: hue ?? face.hue };
  };
  const face = faceIn(made);

  const moveTo = (next: string) => {
    if (next === connectionId) return;
    // Projects and models are the machine's own.
    setScope([]);
    setRuntime(null);
    setProblem(null);
    onMachine?.(next);
  };
  const fail = (at: 'name' | 'charter', text: string) => {
    setProblem({ at, text });
    (at === 'name' ? nameField : charterField).current?.focus();
  };
  const create = async () => {
    if (creating) return;
    const badName = nameProblem(name, housemates);
    if (badName) return fail('name', badName);
    const badCharter = charterProblem(charter);
    if (badCharter) return fail('charter', badCharter);
    const profile = runtime ?? defaultRuntime;
    setProblem(null);
    setCreating(true);
    try {
      await onCreate({
        name: name.trim(),
        // Of the name as it is now: the one on screen may still be a letter behind.
        ...faceIn(drawnFrom === from ? made : facesOf(from, page)),
        ...(charter.trim() && { charter: charter.trim() }),
        ...(scope.length > 0 && { scope }),
        ...(profile.runtimeId && profile.modelId && { runtime: profile }),
      });
    } catch (reason) {
      setProblem({ at: 'send', text: reasonOf(reason, 'Couldn’t create it.') });
    } finally {
      setCreating(false);
    }
  };
  const described = (at: 'name' | 'charter') => (problem?.at === at ? { 'aria-invalid': true, 'aria-describedby': `${id}-problem` } : {});
  const problemAt = (at: 'name' | 'charter' | 'send') => problem?.at === at
    && <p id={`${id}-problem`} className="bot-surface__error" role="alert">{problem.text}</p>;

  return (
    <form className="bot-surface-form" noValidate
      onSubmit={(event) => { event.preventDefault(); if (event.target === event.currentTarget) void create(); }}
      onKeyDown={(event) => {
        // The model picker's keys reach here through its portal; Esc there closes only the picker.
        if (event.key !== 'Escape' || event.defaultPrevented || isImeComposing(event) || !event.currentTarget.contains(event.target as Node)) return;
        event.stopPropagation();
        if (!creating) onClose();
      }}>
      <BotSurface label="New Bot" title="New Bot" onClose={onClose} footer={<>
        {problemAt('send')}
        <Button type="submit" variant="primary" className="new-bot__create" busy={creating} busyLabel="Creating…">
          <span className="new-bot__create-name">Create{name.trim() && ` ${name.trim()}`}</span>
        </Button>
      </>}>
        <div className="new-bot">
          <BotFace seed={face.seed} hue={face.hue} size={96} mood={name.trim() ? 'done' : 'idle'} />
          <BotFacePicker faces={made.map((item) => ({ seed: item.seed, hue: hue ?? item.hue }))} seed={face.seed} hue={face.hue}
            onFace={(item) => setPicked({ seed: item.seed, from: drawnFrom })} onHue={setHue}
            onShuffle={() => { setPicked(null); setPage((at) => at + 1); }} />
        </div>
        <div className="new-bot__name"><input ref={nameField} className="bot-field" value={name} placeholder="Name" aria-label="Name" autoComplete="off" spellCheck={false} {...described('name')}
          onChange={(event) => { setName(event.target.value); if (problem?.at !== 'charter') setProblem(null); }} /></div>
        {problemAt('name')}
        <div className="new-bot__charter"><textarea ref={charterField} className="bot-field" rows={1} value={charter} placeholder="What does it look after?" aria-label="What does it look after?" {...described('charter')}
          onChange={(event) => { setCharter(event.target.value); if (problem?.at === 'charter') setProblem(null); }} /></div>
        {problemAt('charter')}
        <div className="bot-surface__rows">
          {machines.length > 1 && (
            <SettingsRow label="Runs on" labelId={`${id}-machine`}>
              <div role="group" aria-labelledby={`${id}-machine`} className="bot-places__row">
                {machines.map((machine) => (
                  <button key={machine.connectionId} type="button" className="bot-place" aria-pressed={machine.connectionId === connectionId} disabled={creating}
                    onClick={() => moveTo(machine.connectionId)}>
                    {machine.remote ? <CloudIcon /> : <LaptopIcon />}
                    <span className="bot-place__name">{machine.name}</span>
                  </button>
                ))}
              </div>
            </SettingsRow>
          )}
          <SettingsRow label="Where" labelId={`${id}-where`}>
            <BotPlaces key={connectionId} labelledBy={`${id}-where`} places={places} bots={housemates} scope={scope} onChange={setScope} />
          </SettingsRow>
          <BotModelRow key={connectionId} connectionId={connectionId} runtime={runtime ?? defaultRuntime} onChange={setRuntime} />
        </div>
      </BotSurface>
    </form>
  );
}
