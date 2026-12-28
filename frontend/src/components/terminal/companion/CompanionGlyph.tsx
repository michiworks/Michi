import { iconPx, type IconSize } from '../icons';
import { COMPANION_BODY_PATH, COMPANION_FACE, COMPANION_FACE_BODY } from './companionShape';

/**
 * The agent's glyph: the shape of the menu-bar / notification-area icon
 * (assets/icons/tray-glyph.png, DESIGN-v2 §1.2, §5.1), drawn in currentColor
 * on a 16-unit grid (the 1024px art at 1/64): the tall ear on the left, the
 * shorter one on the right, the notch low on the right side, and the eyes
 * cut out (F1a-review #13).
 */
const COMPANION_GLYPH_PATH = [
  COMPANION_BODY_PATH,
  // The eyes, cut out of the shape (evenodd); a little larger than the art's
  // so they stay open at 11–17px, as wide as the ghost's beside it.
  'M5.08 9.4a.7.7 0 1 0 0 1.4a.7.7 0 1 0 0-1.4Z',
  'M9.45 9.4a.7.7 0 1 0 0 1.4a.7.7 0 1 0 0-1.4Z',
].join('');

export function CompanionGlyph({ size }: { size?: IconSize }) {
  const px = iconPx(size);
  return (
    <svg width={px} height={px} viewBox="0 0 16 16" aria-hidden="true" focusable="false" data-companion-glyph="">
      <path fill="currentColor" fillRule="evenodd" d={COMPANION_GLYPH_PATH} />
    </svg>
  );
}

/** What the face in the panel's header says: at rest, checking in, a source it can't reach, turned off. */
export type CompanionFaceState = 'idle' | 'working' | 'failed' | 'off';

const FACE_EYE = COMPANION_FACE.size;
const FACE_EYES: ReadonlyArray<readonly [number, -1 | 1]> = [[COMPANION_FACE.x - COMPANION_FACE.gap, -1], [COMPANION_FACE.x + COMPANION_FACE.gap, 1]];

/**
 * The agent's glyph with a face that says its state (owner 2026-12-23,
 * mocks/michi-k #p2): the panel header's mark. The body is the glyph's shape;
 * the eyes are drawn over it in the ground's colour instead of cut out, so
 * they can move. At rest they are still; while it works they look left and
 * right; when it can't reach a source they are shut and the body sits a
 * little flat; off, it is faint. companion.css holds the motion, which
 * reduced motion stills.
 */
export function CompanionFace({ state = 'idle', size = 26 }: { state?: CompanionFaceState; size?: number }) {
  return (
    <svg className="companion-face" data-state={state} width={size} height={size} viewBox="0 0 100 100" aria-hidden="true" focusable="false">
      <g className="companion-face__body">
        <path fill="currentColor" transform={COMPANION_FACE_BODY} d={COMPANION_BODY_PATH} />
        <g className="companion-face__eyes">
          {FACE_EYES.map(([x, side]) => (state === 'failed'
            ? <path key={x} className="companion-face__lid" d={`M${x - FACE_EYE} ${COMPANION_FACE.y - side * FACE_EYE * 0.42}L${x + FACE_EYE} ${COMPANION_FACE.y + side * FACE_EYE * 0.42}`} />
            : <ellipse key={x} className="companion-face__eye" cx={x} cy={COMPANION_FACE.y} rx={FACE_EYE * 0.86} ry={FACE_EYE * 1.14} />))}
        </g>
      </g>
    </svg>
  );
}
