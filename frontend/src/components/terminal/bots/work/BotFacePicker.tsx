import React from 'react';
import { BOT_HUES, type FaceIdentity } from 'michi-shared';
import { HoverTip } from '../../../ui/Popover';
import { ShuffleIcon } from '../../icons';
import { BotFace } from './BotFace';

/** What the five hues look like, in every palette (tokens.ts BOT_HUES). */
const HUE_NAMES = ['Violet', 'Blue', 'Green', 'Sand', 'Pink'];

/**
 * Six faces, six more, five hues. Two native radio groups: Tab goes from the
 * faces to Shuffle to the hues, arrows move inside a group.
 */
export function BotFacePicker({ faces, seed, hue, onFace, onShuffle, onHue }: {
  faces: readonly FaceIdentity[];
  /** The face in use; it may be on another page. */
  seed: string;
  /** The hue in use. */
  hue: number;
  onFace: (face: FaceIdentity) => void;
  onShuffle: () => void;
  onHue: (hue: number) => void;
}) {
  const id = React.useId();
  return (
    <div className="bot-faces">
      <div className="bot-faces__row">
        <div role="radiogroup" aria-label="Face" className="bot-faces__group">
          {faces.map((face, i) => (
            <label key={face.seed} className="bot-faces__face">
              <input type="radio" name={`${id}-face`} aria-label={`Face ${i + 1}`} checked={face.seed === seed} onChange={() => onFace(face)} />
              <BotFace seed={face.seed} hue={face.hue} size={40} />
            </label>
          ))}
        </div>
        <HoverTip label="Six more">
          <button type="button" className="t-icon-btn bot-surface__icon" aria-label="Six more" onClick={onShuffle}><ShuffleIcon size="lg" /></button>
        </HoverTip>
      </div>
      <div role="radiogroup" aria-label="Color" className="bot-faces__group">
        {Array.from({ length: BOT_HUES }, (_, i) => (
          <label key={i} className="bot-faces__hue" data-hue={i}>
            <input type="radio" name={`${id}-hue`} aria-label={HUE_NAMES[i]} checked={i === hue} onChange={() => onHue(i)} />
            <span className="bot-faces__swatch" />
          </label>
        ))}
      </div>
    </div>
  );
}
