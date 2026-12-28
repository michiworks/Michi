import { iconPx, type IconSize } from '../icons';

/**
 * The agent's glyph: the shape of the menu-bar / notification-area icon
 * (assets/icons/tray-glyph.png, DESIGN-v2 §1.2, §5.1), drawn in currentColor
 * on a 16-unit grid (the 1024px art at 1/64): the tall ear on the left, the
 * shorter one on the right, the notch low on the right side, and the eyes
 * cut out (F1a-review #13).
 */
const COMPANION_BODY_PATH = [
  'M1.6 11.4C1.6 7.6 3.6 4.6 5.6 3.3C6.6 2.7 7.6 2.8 7.95 3.6C8.3 4.5 7.6 5.6 6.9 6.5',
  'C6.2 7.4 6.4 8.4 7.1 8.7C7.8 9 8.7 8.8 9.2 7.9C9.7 7 10.1 5.4 11.1 5.2C11.9 5 12.4 5.5 12.45 6.6',
  'C12.55 8 12.2 9.4 12.6 10.6C12.9 11.4 13.5 11.9 14.35 12.2C14 13.6 12.9 14.4 11.6 14.4L4.4 14.4C2.8 14.4 1.6 13.1 1.6 11.4Z',
].join('');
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

// The face's eyes on a 100-unit box (mocks/michi-next avatar.js `michi`): two
// ovals 14 either side of x=46, at y=66.
const FACE_EYE = 4.6;
const FACE_EYES: ReadonlyArray<readonly [number, -1 | 1]> = [[32, -1], [60, 1]];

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
        <path fill="currentColor" transform="translate(-2 -1) scale(6.5)" d={COMPANION_BODY_PATH} />
        <g className="companion-face__eyes">
          {FACE_EYES.map(([x, side]) => (state === 'failed'
            ? <path key={x} className="companion-face__lid" d={`M${x - FACE_EYE} ${66 - side * FACE_EYE * 0.42}L${x + FACE_EYE} ${66 + side * FACE_EYE * 0.42}`} />
            : <ellipse key={x} className="companion-face__eye" cx={x} cy={66} rx={FACE_EYE * 0.86} ry={FACE_EYE * 1.14} />))}
        </g>
      </g>
    </svg>
  );
}
