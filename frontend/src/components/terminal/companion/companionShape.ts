/** Michi's shape, on the glyph's 16-unit grid: the two ears and the notch, without the eyes. */
export const COMPANION_BODY_PATH = [
  'M1.6 11.4C1.6 7.6 3.6 4.6 5.6 3.3C6.6 2.7 7.6 2.8 7.95 3.6C8.3 4.5 7.6 5.6 6.9 6.5',
  'C6.2 7.4 6.4 8.4 7.1 8.7C7.8 9 8.7 8.8 9.2 7.9C9.7 7 10.1 5.4 11.1 5.2C11.9 5 12.4 5.5 12.45 6.6',
  'C12.55 8 12.2 9.4 12.6 10.6C12.9 11.4 13.5 11.9 14.35 12.2C14 13.6 12.9 14.4 11.6 14.4L4.4 14.4C2.8 14.4 1.6 13.1 1.6 11.4Z',
].join('');

/** Puts that shape on a face's 100-unit box. */
export const COMPANION_FACE_BODY = 'translate(-2 -1) scale(6.5)';

/** The eyes on that box (mocks/michi-next avatar.js `michi`): the middle between them, half the distance, and one eye's radius. */
export const COMPANION_FACE = { x: 46, y: 66, gap: 14, size: 4.6 } as const;
