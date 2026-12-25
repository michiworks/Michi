import type { MichiDbColumn, MichiDbColumnLines, MichiDbColumnType } from 'michi-shared';

// How a table shares its width among its columns. Every column has a width of
// its own, so long text never pushes the columns after it out of view.

export const COLUMN_MIN_WIDTH = 64;
export const COLUMN_MAX_WIDTH = 1000;
/** The last column, `+`. */
export const ADD_COLUMN_WIDTH = 40;

const TITLE_WIDTH = 260;
/** Room for a value of the type; options are measured by their names instead. */
const TYPE_WIDTH: Record<MichiDbColumnType, number> = {
  text: 240,
  number: 80,
  date: 110,
  select: 80,
  multi: 160,
  checkbox: 64,
  url: 145,
  progress: 130,
  app: 80,
  image: 64,
  threads: 220,
};
const MAX_FIT_WIDTH = 200;
/** A header's icon and padding; an option's own padding inside its cell's. */
const HEADER_ROOM = 52;
const OPTION_ROOM = 46;

/** About how wide a short text draws at the table's size. */
const textWidth = (text: string): number => [...text].reduce((sum, ch) => sum + (ch.codePointAt(0)! > 0x2e7f ? 12.5 : 7), 0);

/** Wide enough for its name and its longest option, so short columns leave their room to the text. */
export function defaultColumnWidth(column: MichiDbColumn, titleId: string | undefined): number {
  if (column.id === titleId) return TITLE_WIDTH;
  const option = Math.max(0, ...(column.options ?? []).map((o) => textWidth(o.label ?? o.value)));
  return Math.round(Math.max(TYPE_WIDTH[column.type], Math.min(MAX_FIT_WIDTH, Math.max(HEADER_ROOM + textWidth(column.name), option && OPTION_ROOM + option))));
}

export const clampColumnWidth = (width: number): number => Math.round(Math.min(COLUMN_MAX_WIDTH, Math.max(COLUMN_MIN_WIDTH, width)));

/** How many lines of a text cell the table shows; two until someone picks. */
export const columnLines = (column: Pick<MichiDbColumn, 'lines'>): MichiDbColumnLines => column.lines ?? 2;

export interface TableLayout {
  widths: ReadonlyMap<string, number>;
  /** The column that also takes the room the others leave; null leaves it after the last one. */
  fill: string | null;
}

/** Text no one has sized takes the spare room; the title does not, so a table of short columns stays together. */
export function tableLayout(columns: readonly MichiDbColumn[], titleId: string | undefined): TableLayout {
  const fill = columns.filter((c) => c.type === 'text' && c.id !== titleId && c.width === undefined).pop();
  return {
    widths: new Map(columns.map((c) => [c.id, c.width ?? defaultColumnWidth(c, titleId)])),
    fill: fill?.id ?? null,
  };
}

/** The narrowest the table gets before it scrolls, without its check column. */
export const layoutWidth = (layout: TableLayout): number => [...layout.widths.values()].reduce((sum, w) => sum + w, ADD_COLUMN_WIDTH);
