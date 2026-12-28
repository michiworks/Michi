import React from 'react';
import { BOT_HUES, faceShape, faceSpec, type FacePart, type FaceShape } from 'michi-shared';
import { useReducedMotion } from '../../../../hooks/useReducedMotion';
import { CompanionGlyph } from '../../companion/CompanionGlyph';
import './botFace.css';

export type BotMood = 'idle' | 'working' | 'needs' | 'done' | 'failed' | 'asleep';

export interface BotFaceProps {
  /** What the face is drawn from (shared botFace.ts). */
  seed: string;
  /** 0 to 4: the five Bot hues (tokens.ts BOT_HUES). */
  hue: number;
  /** Michi keeps its own mark. */
  builtin?: boolean;
  /** CSS pixels, square. */
  size?: number;
  mood?: BotMood;
}

/** Below this the eyes are drawn larger, so that they stay open. */
const SMALL_BELOW = 20;
/** Below this nothing moves: a blink is a flicker there. */
const STILL_BELOW = 24;

/** A Bot's face. Decorative: its name is always beside it, or the caller labels it. */
export function BotFace({ seed, hue, builtin = false, size = 20, mood = 'idle' }: BotFaceProps) {
  if (builtin) return <span className="bot-face" data-mood={mood} aria-hidden="true"><CompanionGlyph size={size} /></span>;
  return <DrawnFace seed={seed} hue={hue} size={size} mood={mood} />;
}

function DrawnFace({ seed, hue, size, mood }: Required<Omit<BotFaceProps, 'builtin'>>) {
  // The eyes are holes, so whatever is behind the face shows through: a pane, a hovered row, a picked chip.
  const holes = `bot-face-${React.useId().replace(/[^\w-]/g, '')}`;
  const { shape, phase } = React.useMemo(() => {
    const spec = faceSpec(seed);
    return { shape: faceShape(spec), phase: spec.phase };
  }, [seed]);
  const act = useEyeAct(size >= STILL_BELOW, mood, phase);
  return (
    <svg className="bot-face" data-hue={hue % BOT_HUES} data-mood={mood} data-act={act ?? undefined}
      width={size} height={size} viewBox="0 0 100 100" aria-hidden="true" focusable="false">
      <mask id={holes} maskUnits="userSpaceOnUse" x="-20" y="-20" width="140" height="140">
        <rect x="-20" y="-20" width="140" height="140" fill="white" />
        <g className="bot-face__eyes"><Eyes eyes={shape.eyes} mood={mood} small={size < SMALL_BELOW} /></g>
      </mask>
      {/* One that failed sits a little flat. */}
      <g transform={mood === 'failed' ? 'translate(50 93) scale(1.05 .88) translate(-50 -93)' : undefined}>
        <g mask={`url(#${holes})`} fill="currentColor">
          <path d={shape.body} />
          {shape.parts.map((part, i) => <Part key={i} part={part} />)}
        </g>
      </g>
    </svg>
  );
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

function Eyes({ eyes, mood, small }: { eyes: FaceShape['eyes']; mood: BotMood; small: boolean }) {
  const gap = small ? Math.max(eyes.gap, 13) * 1.05 : eyes.gap;
  const size = eyes.size * (small ? 1.75 : 1);
  const y = mood === 'needs' ? eyes.y - 6 : eyes.y;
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
