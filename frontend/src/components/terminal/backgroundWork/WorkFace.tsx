import { useMemo } from 'react';
import { faceSpec } from 'michi-shared';
import { BotFace, type BotMood } from '../bots/work/BotFace';
import { ForkIcon, TerminalIcon, WorkflowIcon, type IconComponent } from '../icons';
import type { WorkKind, WorkState } from './workItems';

const MOOD: Record<WorkState, BotMood> = { running: 'working', waiting: 'needs', done: 'done', failed: 'failed', stopped: 'asleep' };
const ICON: Record<Exclude<WorkKind, 'agent'>, IconComponent> = { workflow: WorkflowIcon, multi: ForkIcon, command: TerminalIcon };

/** The face of a Run, drawn from its id: wherever the Run, or the chat it was opened as, is named. */
export function AgentFace({ seed, size, mood }: { seed: string; size: number; mood?: BotMood }) {
  const hue = useMemo(() => faceSpec(seed).hue, [seed]);
  return <BotFace seed={seed} hue={hue} size={size} mood={mood} />;
}

/** What stands before an item's name: an agent's face, drawn from its id, or a grey tile with the kind's icon. */
export function WorkFace({ kind, seed, state, size }: { kind: WorkKind; seed: string; state: WorkState; size: number }) {
  if (kind === 'agent') return <span className="bgw-face" data-state={state}><AgentFace seed={seed} size={size} mood={MOOD[state]} /></span>;
  const Icon = ICON[kind];
  return <span aria-hidden className="bgw-tile" style={{ width: size, height: size }}><Icon size={size >= 40 ? 'lg' : 'md'} /></span>;
}
