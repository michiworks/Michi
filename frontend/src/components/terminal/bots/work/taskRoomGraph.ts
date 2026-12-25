import { botsOf, stepsOf, type WorkTaskDto } from 'michi-shared';

/** From a row's top edge to the middle of its mark: the middle of its first line of text. */
export const NODE_Y = 20;
const EDGE = 18;

/**
 * One piece of a line inside one row. A row grows when it opens, so a line is
 * drawn row by row: `straight` pieces stretch with the row, and a `bend`
 * always lies between the row's top edge and its mark.
 */
export type RoomPiece =
  | { kind: 'straight'; x: number; part: 'above' | 'below' | 'all'; passed: boolean }
  | { kind: 'bend'; top: number; node: number; passed: boolean };

export interface RoomRow { step: WorkTaskDto; x: number; pieces: RoomPiece[] }
export interface RoomGraph {
  /** A column each, the task's owner first. */
  bots: Array<{ id: string; x: number }>;
  width: number;
  rows: RoomRow[];
}

/** A column per Bot, a row per step in the steps' own order, a line from each step to the one that waits for it. */
export function roomGraph(tasks: readonly WorkTaskDto[], topId: string): RoomGraph {
  const steps = stepsOf(tasks, topId);
  const ids = botsOf(tasks, topId);
  const pitch = ids.length > 4 ? 28 : 34;
  const bots = ids.map((id, i) => ({ id, x: EDGE + i * pitch }));
  const xOf = (step: WorkTaskDto) => bots[ids.indexOf(step.botId)].x;
  const rows = steps.map((step): RoomRow => ({ step, x: xOf(step), pieces: [] }));
  const rowOf = new Map(steps.map((step, i) => [step.id, i]));

  const add = (row: number, piece: RoomPiece) => {
    const { pieces } = rows[row];
    const same = pieces.find((other) => (piece.kind === 'straight'
      ? other.kind === 'straight' && other.x === piece.x && other.part === piece.part
      : other.kind === 'bend' && other.top === piece.top && other.node === piece.node));
    // Two lines on one path are drawn once, solid if either is.
    if (same) same.passed ||= piece.passed; else pieces.push(piece);
  };
  for (const step of steps) {
    const to = rowOf.get(step.id)!;
    const from = step.afterId ? rowOf.get(step.afterId) : undefined;
    if (from === undefined || from === to) continue;
    const passed = steps[from].outcome !== null;
    const [a, b] = [rows[from].x, rows[to].x];
    if (from < to) {
      add(from, { kind: 'straight', x: a, part: 'below', passed });
      for (let i = from + 1; i < to; i++) add(i, { kind: 'straight', x: a, part: 'all', passed });
      add(to, a === b ? { kind: 'straight', x: a, part: 'above', passed } : { kind: 'bend', top: a, node: b, passed });
    } else {
      // It waits for a step further down: the line runs up, in the waiting step's column.
      add(from, a === b ? { kind: 'straight', x: a, part: 'above', passed } : { kind: 'bend', top: b, node: a, passed });
      for (let i = from - 1; i > to; i--) add(i, { kind: 'straight', x: b, part: 'all', passed });
      add(to, { kind: 'straight', x: b, part: 'below', passed });
    }
  }
  return { bots, width: EDGE + (bots.length - 1) * pitch + EDGE + 2, rows };
}
