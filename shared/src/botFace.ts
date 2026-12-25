/**
 * A Bot's face, drawn from a seed: one silhouette in one hue, with two eyes.
 * Pure geometry in a 100 by 100 box; BotFace.tsx draws it.
 *
 * A seed's face never changes: Bots store only the seed. Do not reorder or
 * add a random draw in `faceSpec`, or retune a number here; the golden test
 * holds the result.
 */

const FACE_BODIES = ['round', 'squircle', 'dome', 'peak', 'shield', 'clover', 'flower', 'pear', 'drop', 'penta'] as const;
export type FaceBody = (typeof FACE_BODIES)[number];
const FACE_TOPS = ['none', 'cat', 'bear', 'bunny', 'sprout', 'antenna', 'horn', 'tuft'] as const;
export type FaceTop = (typeof FACE_TOPS)[number];

/** The hues a seed draws from. Fixed with the faces: BOT_HUES may grow, a seed's own hue may not move. */
const SEED_HUES = 5;

/** What of a face two Bots can share: its seed and its hue, which the person may have changed. */
export interface FaceIdentity {
  seed: string;
  hue: number;
}

export interface FaceSpec extends FaceIdentity {
  body: FaceBody;
  top: FaceTop;
  /** Width against height. */
  wide: number;
  /** Which way an antenna or a horn leans: its sign. */
  lean: number;
  /** Half the distance between the eyes. */
  eyeGap: number;
  eyeDrop: number;
  eyeSize: number;
  earSize: number;
  /** 0 to 1: sets its blinks apart from the others'. */
  phase: number;
}

export type FacePoint = readonly [x: number, y: number];

/** The parts on top of a body. A cap is a thick line with round ends; a triangle's corners are rounded by `radius`. */
export type FacePart =
  | { kind: 'ellipse'; cx: number; cy: number; rx: number; ry: number; rotate: number }
  | { kind: 'cap'; from: FacePoint; to: FacePoint; radius: number }
  | { kind: 'triangle'; points: readonly [FacePoint, FacePoint, FacePoint]; radius: number };

export interface FaceShape {
  /** The body's outline as SVG path data. */
  body: string;
  parts: FacePart[];
  /** The middle between the eyes, half the distance between them, and one eye's radius. */
  eyes: { x: number; y: number; gap: number; size: number };
}

// ---------------------------------------------------------------- seed to face

/** FNV-1a with a final mix, so that near names land far apart. */
function hashText(text: string): number {
  let hash = 2166136261;
  for (const char of text) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619);
  hash ^= hash >>> 15;
  hash = Math.imul(hash, 2246822507);
  hash ^= hash >>> 13;
  return hash >>> 0;
}

/** mulberry32. */
function randomFrom(start: number): () => number {
  let state = start;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

export function faceSpec(seed: string): FaceSpec {
  const random = randomFrom(hashText(seed));
  const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)];
  const between = (low: number, high: number) => low + random() * (high - low);

  const body = pick(FACE_BODIES);
  let top = pick(FACE_TOPS);
  // A drop's tip is already its top.
  if (body === 'drop') top = 'none';
  // Ears get lost among petals.
  if ((body === 'flower' || body === 'clover') && (top === 'cat' || top === 'bear' || top === 'tuft')) {
    top = pick(['none', 'sprout', 'antenna'] as const);
  }
  // A bare circle reads as a missing picture.
  if (body === 'round' && top === 'none') top = 'bear';

  const hue = Math.floor(random() * SEED_HUES);
  const wide = between(0.98, 1.12);
  const lean = between(-5, 5);
  const eyeGap = between(9.5, 14.5);
  const eyeDrop = between(1, 7);
  const eyeSize = between(4, 5.2);
  const earSize = between(0.88, 1.16);
  random(); // A draw the first design used; without it every phase would move.
  return { seed, hue, body, top, wide, lean, eyeGap, eyeDrop, eyeSize, earSize, phase: random() };
}

// ---------------------------------------------------------------- geometry

const TURN = Math.PI * 2;
const UP = -Math.PI / 2;
const OUTLINE_POINTS = 72;
const CENTER_X = 50;
const FLOOR_Y = 93;
const MAX_HALF_WIDTH = 46;

/** A body's radius at an angle, 1 being the plain circle. */
const BODY_RADIUS: Record<FaceBody, (angle: number) => number> = {
  round: () => 1,
  squircle: (angle) => (Math.abs(Math.cos(angle)) ** 4 + Math.abs(Math.sin(angle)) ** 4) ** (-1 / 4) * 0.9,
  dome: (angle) => {
    const power = Math.sin(angle) > 0 ? 5 : 2;
    return (Math.abs(Math.cos(angle)) ** power + Math.abs(Math.sin(angle) * 1.02) ** power) ** (-1 / power) * 0.96;
  },
  peak: (angle) => 1 + 0.13 * Math.cos(3 * (angle - UP)),
  shield: (angle) => 1 - 0.12 * Math.cos(3 * (angle - UP)),
  clover: (angle) => 1 - 0.13 * Math.cos(4 * (angle - UP)),
  flower: (angle) => 1 + 0.075 * Math.cos(7 * (angle - UP)),
  penta: (angle) => 1 + 0.075 * Math.cos(5 * (angle - UP)),
  pear: () => 1,
  drop: (angle) => {
    const fromTip = Math.abs(((angle - UP + Math.PI * 3) % TURN) - Math.PI);
    return 0.94 + 0.3 * Math.exp(-(fromTip * fromTip) / 0.11);
  },
};

/** How tall each top is: the body shrinks to leave it room. */
const TOP_HEIGHT: Record<FaceTop, number> = { none: 0, cat: 5, bear: 5, bunny: 12, sprout: 9, antenna: 10, horn: 8, tuft: 3 };

const SIDES = [-1, 1] as const;
const tenth = (value: number) => Math.round(value * 10) / 10;

interface FaceOutline {
  points: FacePoint[];
  parts: FacePart[];
  middleY: number;
}

function outlineOf(spec: FaceSpec): FaceOutline {
  const radius = 41 - TOP_HEIGHT[spec.top] * 0.55;
  const at = (angle: number): FacePoint => {
    const reach = BODY_RADIUS[spec.body](angle) * radius;
    let x = Math.cos(angle) * reach * spec.wide;
    let y = Math.sin(angle) * reach;
    if (spec.body === 'pear') x *= 1 + 0.17 * (y / radius) - 0.03;
    if (spec.body === 'dome') y *= 0.95;
    return [x, y];
  };
  const raw = Array.from({ length: OUTLINE_POINTS }, (_, i) => at((i / OUTLINE_POINTS) * TURN));
  const squeeze = Math.min(1, MAX_HALF_WIDTH / Math.max(...raw.map(([x]) => Math.abs(x))));
  const drop = FLOOR_Y - Math.max(...raw.map(([, y]) => y));
  const place = ([x, y]: FacePoint): FacePoint => [CENTER_X + x * squeeze, drop + y];
  const points = raw.map(place);
  /** The outline at some degrees from the top, clockwise. */
  const edge = (degrees: number) => place(at((degrees - 90) * (Math.PI / 180)));
  const heights = points.map(([, y]) => y);
  return { points, parts: topParts(spec, edge), middleY: (Math.min(...heights) + Math.max(...heights)) / 2 };
}

function topParts({ top, earSize, lean }: FaceSpec, edge: (degrees: number) => FacePoint): FacePart[] {
  const ellipse = (cx: number, cy: number, rx: number, ry: number, rotate = 0): FacePart => ({ kind: 'ellipse', cx, cy, rx, ry, rotate });
  const [x, y] = edge(0);
  switch (top) {
    case 'none': return [];
    case 'cat': return SIDES.map((side) => {
      const [tipX, tipY] = edge(33 * side);
      const [innerX, innerY] = edge(9 * side);
      const [outerX, outerY] = edge(58 * side);
      return { kind: 'triangle', points: [[innerX, innerY + 6], [tipX + side * 7, tipY - 13 * earSize], [outerX - side, outerY + 5]], radius: 3.4 };
    });
    case 'bear': return SIDES.map((side) => {
      const [earX, earY] = edge(40 * side);
      return ellipse(earX + side * 1.5, earY - 1.5, 11.5 * earSize, 11.5 * earSize);
    });
    case 'bunny': return SIDES.map((side) => {
      const [earX, earY] = edge(20 * side);
      return ellipse(earX + side * 3.5, earY - 10, 7.4, 19 * earSize, 11 * side);
    });
    case 'sprout': return [
      { kind: 'cap', from: [x, y + 4], to: [x, y - 8], radius: 2.7 },
      ellipse(x - 8.5, y - 12, 9.6 * earSize, 5.6, 26),
      ellipse(x + 8.5, y - 13.5, 9.6 * earSize, 5.6, -26),
    ];
    case 'antenna': {
      const side = lean > 0 ? 1 : -1;
      return [
        { kind: 'cap', from: [x, y + 4], to: [x + 5 * side, y - 11], radius: 2.7 },
        ellipse(x + 5.5 * side, y - 14, 6.8 * earSize, 6.8 * earSize),
      ];
    }
    case 'horn': return [{
      kind: 'triangle', points: [[x - 11, y + 7], [x + (lean > 0 ? 3 : -3), y - 17 * earSize], [x + 11, y + 7]], radius: 3,
    }];
    case 'tuft': return ([[-13, 7], [0, 9.5], [13, 7]] as const).map(([degrees, size]) => {
      const [curlX, curlY] = edge(degrees);
      return ellipse(curlX, curlY + 1, size, size);
    });
  }
}

/** A closed curve through the points (Catmull-Rom, as cubic Béziers). */
function smoothPath(points: readonly FacePoint[]): string {
  const at = (i: number) => points[(i + points.length) % points.length];
  const pair = (x: number, y: number) => `${tenth(x)} ${tenth(y)}`;
  let path = `M${pair(...at(0))}`;
  for (let i = 0; i < points.length; i++) {
    const [before, from, to, after] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    path += `C${pair(from[0] + (to[0] - before[0]) / 6, from[1] + (to[1] - before[1]) / 6)}`
      + ` ${pair(to[0] - (after[0] - from[0]) / 6, to[1] - (after[1] - from[1]) / 6)} ${pair(...to)}`;
  }
  return `${path}Z`;
}

function roundPart(part: FacePart): FacePart {
  const point = ([x, y]: FacePoint): FacePoint => [tenth(x), tenth(y)];
  switch (part.kind) {
    case 'ellipse': return { ...part, cx: tenth(part.cx), cy: tenth(part.cy), rx: tenth(part.rx), ry: tenth(part.ry) };
    case 'cap': return { ...part, from: point(part.from), to: point(part.to) };
    case 'triangle': return { ...part, points: [point(part.points[0]), point(part.points[1]), point(part.points[2])] };
  }
}

/** What to draw for a face, in a 100 by 100 box. */
export function faceShape(spec: FaceSpec): FaceShape {
  const { points, parts, middleY } = outlineOf(spec);
  // Where a body is wide moves with its shape, and the eyes sit there.
  const settle = spec.body === 'drop' || spec.body === 'peak' ? 5 : spec.body === 'shield' ? -4 : 0;
  return {
    body: smoothPath(points),
    parts: parts.map(roundPart),
    eyes: { x: CENTER_X, y: middleY + spec.eyeDrop + settle, gap: spec.eyeGap, size: spec.eyeSize },
  };
}

// ---------------------------------------------------------------- telling faces apart

const GRID = 26;
const RIM_STEPS = 180;

function distanceToSegment(x: number, y: number, from: FacePoint, to: FacePoint): number {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const along = Math.max(0, Math.min(1, ((x - from[0]) * dx + (y - from[1]) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - from[0] - along * dx, y - from[1] - along * dy);
}

function insidePolygon(points: readonly FacePoint[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [ax, ay] = points[i];
    const [bx, by] = points[j];
    if ((ay > y) !== (by > y) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

function insidePart(part: FacePart, x: number, y: number): boolean {
  switch (part.kind) {
    case 'cap': return distanceToSegment(x, y, part.from, part.to) <= part.radius;
    case 'triangle': return insidePolygon(part.points, x, y)
      || part.points.some((point, i) => distanceToSegment(x, y, point, part.points[(i + 1) % 3]) <= part.radius);
    case 'ellipse': {
      const turn = (-part.rotate * Math.PI) / 180;
      const dx = x - part.cx;
      const dy = y - part.cy;
      const across = dx * Math.cos(turn) - dy * Math.sin(turn);
      const down = dx * Math.sin(turn) + dy * Math.cos(turn);
      return (across / part.rx) ** 2 + (down / part.ry) ** 2 <= 1;
    }
  }
}

/** Silhouettes by seed. Typing a name tries hundreds of seeds, so it starts over when full. */
const silhouettes = new Map<string, Uint8Array>();
const SILHOUETTES_KEPT = 2_000;

/** The cells of a coarse grid a face covers. */
function silhouetteOf(seed: string): Uint8Array {
  const known = silhouettes.get(seed);
  if (known) return known;
  const { points, parts, middleY } = outlineOf(faceSpec(seed));
  // Every body is star-shaped about its middle: a cell is inside when it is nearer than the outline at its angle.
  const step = (x: number, y: number) => Math.floor(((Math.atan2(y - middleY, x - CENTER_X) + Math.PI) / TURN) * RIM_STEPS) % RIM_STEPS;
  const rim = new Float32Array(RIM_STEPS).fill(-1);
  for (const [x, y] of points) {
    const i = step(x, y);
    rim[i] = Math.max(rim[i], Math.hypot(x - CENTER_X, y - middleY));
  }
  for (let i = 0; i < RIM_STEPS * 2; i++) {
    if (rim[i % RIM_STEPS] < 0) rim[i % RIM_STEPS] = rim[(i + RIM_STEPS - 1) % RIM_STEPS];
  }
  const cells = new Uint8Array(GRID * GRID);
  for (let row = 0; row < GRID; row++) {
    for (let column = 0; column < GRID; column++) {
      const x = ((column + 0.5) / GRID) * 100;
      const y = ((row + 0.5) / GRID) * 100;
      const inside = Math.hypot(x - CENTER_X, y - middleY) <= rim[step(x, y)] || parts.some((part) => insidePart(part, x, y));
      cells[row * GRID + column] = inside ? 1 : 0;
    }
  }
  if (silhouettes.size >= SILHOUETTES_KEPT) silhouettes.clear();
  silhouettes.set(seed, cells);
  return cells;
}

/** 0 for the same face, 1 for nothing in common: how little the silhouettes overlap, and whether the hue differs. */
export function faceDistance(a: FaceIdentity, b: FaceIdentity): number {
  const first = silhouetteOf(a.seed);
  const second = silhouetteOf(b.seed);
  let shared = 0;
  let either = 0;
  for (let i = 0; i < first.length; i++) {
    shared += first[i] & second[i];
    either += first[i] | second[i];
  }
  return Math.min(1, (1 - shared / either) * 1.6 + (a.hue === b.hue ? 0 : 0.35));
}

/** Of `count` seeds made from the text, the one whose nearest neighbour in use is farthest away. */
function farthestFace(text: string, used: readonly FaceIdentity[], count: number): FaceSpec {
  let best = faceSpec(`${text}#0`);
  let bestDistance = -1;
  for (let i = 0; i < count; i++) {
    const spec = i === 0 ? best : faceSpec(`${text}#${i}`);
    const distance = used.length ? Math.min(...used.map((other) => faceDistance(spec, other))) : 1;
    if (distance > bestDistance + 1e-9) {
      bestDistance = distance;
      best = spec;
    }
  }
  return best;
}

const NAME_SEEDS = 48;
/** Fewer for each of the picker's others: they are made on every key typed. */
const CHOICE_SEEDS = 20;

/** The face a Bot gets from its name, unlike those already in use. */
export function chooseFace(name: string, used: readonly FaceIdentity[]): FaceSpec {
  return farthestFace(name, used, NAME_SEEDS);
}

/** A page of faces to pick from, unlike each other and those in use. The first page starts with the name's own face. */
export function faceChoices(name: string, used: readonly FaceIdentity[], count: number, page: number): FaceSpec[] {
  const choices: FaceSpec[] = [];
  for (let i = 0; i < count; i++) {
    choices.push(page === 0 && i === 0 ? chooseFace(name, used)
      : farthestFace(`${name}~${page}/${i}`, [...used, ...choices], CHOICE_SEEDS));
  }
  return choices;
}
