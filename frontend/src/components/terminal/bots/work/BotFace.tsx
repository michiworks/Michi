import React from 'react';
import { BOT_HUES, faceShape, faceSpec, type FacePart, type FaceShape } from 'michi-shared';
import { useReducedMotion } from '../../../../hooks/useReducedMotion';
import { CompanionGlyph } from '../../companion/CompanionGlyph';
import { COMPANION_BODY_PATH, COMPANION_FACE, COMPANION_FACE_BODY } from '../../companion/companionShape';
import './botFace.css';

export type BotMood = 'idle' | 'working' | 'needs' | 'done' | 'failed' | 'asleep';

/** In the face's lower right corner, in the shapes of WorkGlyph: what is open with its Bot. */
export type BotMark = 'needs' | 'working' | 'waiting';

export interface BotFaceProps {
  /** What the face is drawn from (shared botFace.ts). */
  seed: string;
  /** 0 to 4: the five Bot hues (tokens.ts BOT_HUES). */
  hue: number;
  /** Michi keeps its own shape: the glyph, or a face with moods where one is given and there is room for it. */
  builtin?: boolean;
  /** CSS pixels, square. */
  size?: number;
  mood?: BotMood;
  mark?: BotMark | null;
}

/** Below this the eyes are drawn larger, so that they stay open. */
const SMALL_BELOW = 20;
/** Below this nothing moves: a blink is a flicker there. */
const STILL_BELOW = 24;
/** Where a mark is, in the face's 100-unit box. */
const MARK_X = 87;
const MARK_Y = 85;

/** What is drawn: a body with its parts, and where the eyes go. */
interface Drawing {
  body: string;
  bodyAt?: string;
  parts: readonly FacePart[];
  eyes: FaceShape['eyes'];
  /** How far the eyes rise when it needs you. */
  lift: number;
  phase: number;
}

/** Its eyes stay under the notch between the ears. */
const MICHI: Drawing = { body: COMPANION_BODY_PATH, bodyAt: COMPANION_FACE_BODY, parts: [], eyes: COMPANION_FACE, lift: 1, phase: 0.5 };

function drawingOf(seed: string): Drawing {
  const spec = faceSpec(seed);
  return { ...faceShape(spec), lift: 6, phase: spec.phase };
}

/** A Bot's face. Decorative: its name is always beside it, or the caller labels it. */
export function BotFace({ seed, hue, builtin = false, size = 20, mood, mark = null }: BotFaceProps) {
  if (builtin && (mood === undefined || size < STILL_BELOW)) {
    return <span className="bot-face" data-mood={mood ?? 'idle'} aria-hidden="true"><CompanionGlyph size={size} /></span>;
  }
  return <DrawnFace seed={builtin ? null : seed} hue={hue} size={size} mood={mood ?? 'idle'} mark={mark} />;
}

function DrawnFace({ seed, hue, size, mood, mark }: { seed: string | null; hue: number; size: number; mood: BotMood; mark: BotMark | null }) {
  // The eyes are holes, so whatever is behind the face shows through: a pane, a hovered row, a picked chip.
  const holes = `bot-face-${React.useId().replace(/[^\w-]/g, '')}`;
  const { body, bodyAt, parts, eyes, lift, phase } = React.useMemo(() => (seed === null ? MICHI : drawingOf(seed)), [seed]);
  const act = useEyeAct(size >= STILL_BELOW, mood, phase);
  return (
    <svg className="bot-face" data-hue={seed === null ? undefined : hue % BOT_HUES} data-mood={mood} data-act={act ?? undefined}
      width={size} height={size} viewBox="0 0 100 100" aria-hidden="true" focusable="false">
      <mask id={holes} maskUnits="userSpaceOnUse" x="-20" y="-20" width="140" height="140">
        <rect x="-20" y="-20" width="140" height="140" fill="white" />
        <g className="bot-face__eyes"><Eyes eyes={eyes} lift={lift} mood={mood} small={size < SMALL_BELOW} /></g>
        {mark && <circle cx={MARK_X} cy={MARK_Y} r="21" fill="black" />}
      </mask>
      {/* One that failed sits a little flat. */}
      <g transform={mood === 'failed' ? 'translate(50 93) scale(1.05 .88) translate(-50 -93)' : undefined}>
        <g mask={`url(#${holes})`} fill="currentColor">
          <path d={body} transform={bodyAt} />
          {parts.map((part, i) => <Part key={i} part={part} />)}
        </g>
      </g>
      {mark && <Mark mark={mark} />}
    </svg>
  );
}

/** A filled dot for what needs you, an arc that turns, a dashed ring for what waits: told apart by shape, not by color alone. */
function Mark({ mark }: { mark: BotMark }) {
  return <circle className="bot-face__mark" data-mark={mark} cx={MARK_X} cy={MARK_Y} r={mark === 'needs' ? 13 : 12} />;
}

function Part({ part }: { part: FacePart }) {
  switch (part.kind) {
    case 'ellipse':
      return <ellipse cx={part.cx} cy={part.cy} rx={part.rx} ry={part.ry} transform={part.rotate ? `rotate(${part.rotate} ${part.cx} ${part.cy})` : undefined} />;
    case 'cap':
      return <path d={`M${part.from.join(' ')}L${part.to.join(' ')}`} fill="none" stroke="currentColor" strokeWidth={part.radius * 2} strokeLinecap="round" />;
    case 'triangle':
      return <path d={`M${part.points.map((point) => point.join(' ')).join('L')}Z`} stroke="currentColor" strokeWidth={part.radius * 2} strokeLinejoin="round" />;
  }
}

function Eyes({ eyes, lift, mood, small }: { eyes: FaceShape['eyes']; lift: number; mood: BotMood; small: boolean }) {
  const gap = small ? Math.max(eyes.gap, 13) * 1.05 : eyes.gap;
  const size = eyes.size * (small ? 1.75 : 1);
  const y = mood === 'needs' ? eyes.y - lift : eyes.y;
  return ([-1, 1] as const).map((side) => {
    const x = eyes.x + side * gap;
    if (mood === 'done' || mood === 'asleep') {
      return <path key={side} className="bot-face__lid" strokeWidth={size * 0.95} d={`M${x - size} ${y}q${size} ${size * (mood === 'done' ? -1.5 : 1.5)} ${size * 2} 0`} />;
    }
    if (mood === 'failed') {
      const tilt = side * size * 0.42;
      return <path key={side} className="bot-face__lid" strokeWidth={size * 0.95} d={`M${x - size} ${y - tilt}L${x + size} ${y + tilt}`} />;
    }
    const open = mood === 'needs' ? 1.5 : 1;
    return <ellipse key={side} className="bot-face__eye" cx={x} cy={y} rx={size * 0.86 * open} ry={size * 1.14 * open} />;
  });
}

type EyeAct = 'blink' | 'left' | 'right';
const BLINK_MS = 200;
const GLANCE_MS = 900;

/**
 * A blink or a glance now and then, each one a single act on its own timer:
 * a face at rest runs no loop. None under reduced motion or in a hidden page.
 */
function useEyeAct(big: boolean, mood: BotMood, phase: number): EyeAct | null {
  const still = useReducedMotion();
  const [act, setAct] = React.useState<EyeAct | null>(null);
  const moves = big && !still && (mood === 'idle' || mood === 'working' || mood === 'needs');
  React.useEffect(() => {
    if (!moves) return;
    let timer = 0;
    const wait = (ms: number, then: () => void) => { timer = window.setTimeout(then, ms); };
    function rest() {
      setAct(null);
      wait(mood === 'working' ? 1_500 + Math.random() * 2_500 : 6_000 + Math.random() * 8_000, begin);
    }
    function begin() {
      if (document.hidden) return rest();
      const next: EyeAct = Math.random() < (mood === 'working' ? 0.2 : 0.75) ? 'blink' : Math.random() < 0.5 ? 'left' : 'right';
      setAct(next);
      wait(next === 'blink' ? BLINK_MS : GLANCE_MS, rest);
    }
    wait(1_500 + phase * 6_000, begin);
    return () => { window.clearTimeout(timer); setAct(null); };
  }, [moves, mood, phase]);
  return moves ? act : null;
}
