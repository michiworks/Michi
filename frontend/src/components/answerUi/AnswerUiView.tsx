import React, { createContext, useContext, useRef, useState } from 'react';
import {
  ANSWER_UI_GAPS,
  ANSWER_UI_TEXT_SIZES,
  ANSWER_UI_TONES,
  isAnswerUiHandlerRef,
  type AnswerUiElement,
  type AnswerUiNode,
  type AnswerUiProp,
  type AnswerUiValue,
} from 'michi-shared';
import type { AnswerUiProgram } from '../../lib/answerUi/sandboxBridge';
import { Button, Switch } from '../ui/controls';
import { Segmented, SEGMENTED_MAX } from '../ui/Segmented';
import type { MichiBlockCtx } from '../terminal/content/page/blockTypes';
import { BlockBoundary, RichChart } from '../terminal/content/page/richBlock';
import { useArrivals } from './arrivals';
import '../terminal/content/page/michiPage.css';
import '../terminal/ChatBlocksView.css';
import './answerUi.css';

/** The reader used a control: the handler's number from the tree, and what it reports. */
export type AnswerUiSend = (handler: number, args: AnswerUiValue[]) => void;

type Props = AnswerUiElement['p'];

// Every prop is read by its kind; nothing from the sandbox is spread onto an element.
const str = (p: Props, key: string): string | undefined => {
  const v = p[key];
  return typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : undefined;
};
const num = (p: Props, key: string): number | undefined => {
  const v = p[key];
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
};
const bool = (p: Props, key: string): boolean => p[key] === true;
const oneOf = <T extends string>(p: Props, key: string, allowed: readonly T[]): T | undefined => {
  const v = p[key];
  return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? v as T : undefined;
};
const handler = (p: Props, key: string): number | undefined => {
  const v: AnswerUiProp | undefined = p[key];
  return isAnswerUiHandlerRef(v) ? v.$fn : undefined;
};
const cellText = (v: AnswerUiValue | undefined): string =>
  typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? v.toLocaleString() : typeof v === 'boolean' ? (v ? '✓' : '—') : '';
const textOf = (nodes: readonly AnswerUiNode[]): string =>
  nodes.map((n) => typeof n === 'string' ? n : textOf(n.c)).join('');
const isNumeric = (v: AnswerUiValue | undefined) =>
  typeof v === 'number' || (typeof v === 'string' && /^[\s$¥€£+−-]*[\d.,]+\s*(%|[a-zA-Z°]{0,4})?$/.test(v));

const tone = (p: Props) => oneOf(p, 'tone', ANSWER_UI_TONES);
const gap = (p: Props) => oneOf(p, 'gap', ANSWER_UI_GAPS);

const CHART_CTX: MichiBlockCtx = { depth: 0 };

/** Whether the tree answers everything the reader did (AnswerUiProgramSnapshot.settled). */
const SettledContext = createContext(true);

/**
 * One value the reader sets: shown at once and kept while the program has not
 * answered their last move or key, so an earlier answer never takes a newer
 * one back; then the tree's value, whatever the program made of it.
 */
function useEcho<T>(value: T): [T, (next: T) => void] {
  const settled = useContext(SettledContext);
  const [edit, setEdit] = useState<{ value: T } | null>(null);
  if (settled && edit) setEdit(null);
  return [edit && !settled ? edit.value : value, (next) => setEdit({ value: next })];
}

function SliderControl({ p, send }: { p: Props; send: AnswerUiSend }) {
  const min = num(p, 'min') ?? 0;
  const max = Math.max(num(p, 'max') ?? 100, min);
  // Between whole numbers a slider moves in whole steps, as an HTML range does by default,
  // so a program that indexes a list with it never gets 2.5.
  const step = num(p, 'step') ?? (Number.isInteger(min) && Number.isInteger(max) && max - min >= 2 ? 1 : undefined);
  const unit = str(p, 'unit');
  const label = str(p, 'label');
  const fn = handler(p, 'onChange');
  const [value, setValue] = useEcho(Math.min(max, Math.max(min, num(p, 'value') ?? min)));
  const id = React.useId();
  const pct = max > min ? ((value - min) / (max - min)) * 100 : 0;
  // The program may name the value itself ("June" for 6). Its name stays while the program
  // answers a move, a frame later, so the label never flips to the bare number and back.
  const display = str(p, 'display');
  const shown = display !== undefined ? display : `${Number.isInteger(value) ? value.toLocaleString() : value.toLocaleString(undefined, { maximumFractionDigits: 4 })}${unit ? ` ${unit}` : ''}`;
  return (
    <div className="aui-field">
      {label && <label className="aui-field__label" htmlFor={id}>{label}</label>}
      <div className="t-cb-slider">
        <input id={id} type="range" className="t-cb-range" min={min} max={max} step={step ?? 'any'} value={value}
          aria-label={label ? undefined : 'Value'} disabled={fn === undefined}
          style={{ '--pct': `${pct}%` } as React.CSSProperties}
          onChange={(event) => {
            const next = Number(event.currentTarget.value);
            setValue(next);
            if (fn !== undefined) send(fn, [next]);
          }} />
        <output htmlFor={id}>{shown}</output>
      </div>
    </div>
  );
}

function ToggleControl({ p, send }: { p: Props; send: AnswerUiSend }) {
  const fn = handler(p, 'onChange');
  const [on, setOn] = useEcho(bool(p, 'checked'));
  const label = str(p, 'label');
  return (
    <label className="aui-toggle">
      <Switch on={on} disabled={fn === undefined} aria-label={label ?? 'Toggle'}
        onChange={(next: boolean) => { setOn(next); if (fn !== undefined) send(fn, [next]); }} />
      {label && <span>{label}</span>}
    </label>
  );
}

function optionsOf(p: Props): { value: string; label: string }[] {
  const raw = p.options;
  if (!Array.isArray(raw)) return [];
  return (raw as readonly AnswerUiValue[]).flatMap((item) => {
    if (typeof item === 'string' || typeof item === 'number') return [{ value: String(item), label: String(item) }];
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const o = item as { readonly [k: string]: AnswerUiValue };
      const value = cellText(o.value);
      return value ? [{ value, label: cellText(o.label) || value }] : [];
    }
    return [];
  }).slice(0, 12);
}

function SegmentedControl({ p, send }: { p: Props; send: AnswerUiSend }) {
  const options = optionsOf(p);
  const fn = handler(p, 'onChange');
  const label = str(p, 'label');
  const id = React.useId();
  const [value, setValue] = useEcho(str(p, 'value') ?? options[0]?.value ?? '');
  if (!options.length) return null;
  const pick = (next: string) => { setValue(next); if (fn !== undefined) send(fn, [next]); };
  const control = options.length > SEGMENTED_MAX
    ? (
      <select id={id} className="ui-select aui-select" value={value} disabled={fn === undefined} aria-label={label ? undefined : 'Choice'}
        onChange={(event) => pick(event.currentTarget.value)}>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    )
    : <div className="t-cb-seg aui-seg"><Segmented opts={options} value={value} onChange={pick} label={label ?? 'Choice'} disabled={fn === undefined} /></div>;
  if (!label) return control;
  return (
    <div className="aui-field">
      {options.length > SEGMENTED_MAX ? <label className="aui-field__label" htmlFor={id}>{label}</label> : <span className="aui-field__label" aria-hidden="true">{label}</span>}
      {control}
    </div>
  );
}

function InputControl({ p, send }: { p: Props; send: AnswerUiSend }) {
  const fn = handler(p, 'onChange');
  const [value, setValue] = useEcho(str(p, 'value') ?? '');
  const label = str(p, 'label');
  const id = React.useId();
  return (
    <div className="aui-field">
      {label && <label className="aui-field__label" htmlFor={id}>{label}</label>}
      <input id={id} className="ui-input aui-input" value={value} placeholder={str(p, 'placeholder')} maxLength={400}
        aria-label={label ? undefined : (str(p, 'placeholder') ?? 'Text')} readOnly={fn === undefined}
        onChange={(event) => { const next = event.currentTarget.value; setValue(next); if (fn !== undefined) send(fn, [next]); }} />
    </div>
  );
}

function TableView({ p }: { p: Props }) {
  const columns = Array.isArray(p.columns) ? (p.columns as readonly AnswerUiValue[]).map(cellText).slice(0, 12) : [];
  const rows = Array.isArray(p.rows)
    ? (p.rows as readonly AnswerUiValue[]).filter(Array.isArray).slice(0, 200) as (readonly AnswerUiValue[])[]
    : [];
  const width = Math.max(columns.length, ...rows.map((r) => r.length), 0);
  if (!width) return null;
  // A column whose filled cells are all numbers aligns to the right.
  const numeric = Array.from({ length: width }, (_, i) => {
    const cells = rows.map((r) => r[i]).filter((v) => v !== undefined && v !== null && v !== '');
    return cells.length > 0 && cells.every(isNumeric);
  });
  return (
    <div className="aui-table term-scrollbar">
      <table>
        {columns.length > 0 && <thead><tr>{columns.map((c, i) => <th key={i} data-num={numeric[i] || undefined}>{c}</th>)}</tr></thead>}
        <tbody>
          {rows.map((r, ri) => (
            <tr key={ri}>{Array.from({ length: width }, (_, ci) => <td key={ci} data-num={numeric[ci] || undefined}>{cellText(r[ci])}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Rows of {label, value} draw one series; numeric keys besides label draw one series each (up to three). */
function ChartView({ p }: { p: Props }) {
  const rows = Array.isArray(p.data)
    ? (p.data as readonly AnswerUiValue[]).filter((r): r is { readonly [k: string]: AnswerUiValue } => !!r && typeof r === 'object' && !Array.isArray(r)).slice(0, 60)
    : [];
  if (!rows.length) return null;
  const keys: string[] = [];
  for (const row of rows) for (const [k, v] of Object.entries(row)) {
    if (k !== 'label' && typeof v === 'number' && Number.isFinite(v) && !keys.includes(k)) keys.push(k);
  }
  const series = keys.slice(0, 3).map((k) => ({ label: k === 'value' ? (str(p, 'unit') ?? 'Value') : k, values: rows.map((r) => (typeof r[k] === 'number' ? r[k] as number : 0)) }));
  if (!series.length) return null;
  const unit = str(p, 'unit');
  // The unit reads with the title, not on a line of its own under the legend.
  const title = str(p, 'title') && unit ? `${str(p, 'title')} (${unit})` : str(p, 'title');
  const block = {
    type: 'chart',
    // Names the chart for a screen reader and its data table; shown only when the program gave it.
    title: title ?? 'Chart',
    kind: oneOf(p, 'kind', ['bar', 'line'] as const) ?? 'bar',
    labels: rows.map((r) => cellText(r.label)),
    series,
  };
  return (
    <div className="aui-chart" data-titled={title ? '' : undefined}>
      <BlockBoundary block={block}><RichChart block={block} ctx={CHART_CTX} /></BlockBoundary>
    </div>
  );
}

/** Shapes take the status colours themselves; the -text variants are for a Label's letters. */
const SVG_TONE: Record<string, string> = {
  default: 'var(--term-fg)', muted: 'var(--term-muted)', accent: 'var(--term-accent)',
  ok: 'var(--term-digest)', warn: 'var(--term-waiting, var(--term-select))', danger: 'var(--term-danger)',
};
const SVG_TEXT_TONE: Record<string, string> = { ...SVG_TONE, warn: 'var(--term-waiting-text)', danger: 'var(--term-danger-text)' };

function svgShape(el: AnswerUiElement, key: React.Key): React.ReactNode {
  const p = el.p;
  const color = SVG_TONE[tone(p) ?? 'muted'];
  const filled = bool(p, 'filled');
  const paint = { stroke: color, fill: filled ? color : 'none', strokeWidth: 1.5, vectorEffect: 'non-scaling-stroke' as const };
  const dash = bool(p, 'dashed') ? '4 4' : undefined;
  switch (el.t) {
    case 'Line': return <line key={key} x1={num(p, 'x1') ?? 0} y1={num(p, 'y1') ?? 0} x2={num(p, 'x2') ?? 0} y2={num(p, 'y2') ?? 0} {...paint} strokeDasharray={dash} />;
    case 'Circle': return <circle key={key} cx={num(p, 'cx') ?? 0} cy={num(p, 'cy') ?? 0} r={Math.max(0, num(p, 'r') ?? 4)} {...paint} />;
    case 'Rect': return <rect key={key} x={num(p, 'x') ?? 0} y={num(p, 'y') ?? 0} width={Math.max(0, num(p, 'width') ?? 0)} height={Math.max(0, num(p, 'height') ?? 0)} rx={3} {...paint} fillOpacity={filled ? 0.85 : undefined} />;
    case 'Path': {
      const d = str(p, 'd') ?? '';
      // Path data is numbers and command letters only.
      return /^[\sMmLlHhVvCcSsQqTtAaZz0-9.,eE+-]*$/.test(d) && d.length <= 4000
        ? <path key={key} d={d} {...paint} strokeDasharray={dash} strokeLinejoin="round" strokeLinecap="round" />
        : null;
    }
    case 'Label': {
      const size = oneOf(p, 'size', ANSWER_UI_TEXT_SIZES) ?? 'sm';
      return <text key={key} x={num(p, 'x') ?? 0} y={num(p, 'y') ?? 0} textAnchor={oneOf(p, 'anchor', ['start', 'middle', 'end'] as const) ?? 'start'}
        className="aui-svg-label" data-size={size} fill={SVG_TEXT_TONE[tone(p) ?? 'default']}>{textOf(el.c)}</text>;
    }
    default: return null;
  }
}

function SvgView({ el }: { el: AnswerUiElement }) {
  const w = Math.min(Math.max(num(el.p, 'width') ?? 320, 10), 2000);
  const h = Math.min(Math.max(num(el.p, 'height') ?? 180, 10), 2000);
  const shapes = el.c.flatMap((c, i) => typeof c === 'string' ? [] : [svgShape(c, `${c.t}:${i}`)]);
  return (
    <div className="aui-svg" style={{ maxWidth: w }}>
      <svg viewBox={`0 0 ${w} ${h}`} width="100%" role="img" aria-label={el.c.filter((c): c is AnswerUiElement => typeof c !== 'string' && c.t === 'Label').map((c) => textOf(c.c)).join(', ') || 'Diagram'}>
        {shapes}
      </svg>
    </div>
  );
}

function ElementView({ el, send }: { el: AnswerUiElement; send: AnswerUiSend }) {
  const p = el.p;
  const kids = () => renderNodes(el.c, send);
  switch (el.t) {
    case 'Stack': return <div className="aui-stack" data-gap={gap(p)}>{kids()}</div>;
    case 'Row': return <div className="aui-row" data-gap={gap(p)} data-align={oneOf(p, 'align', ['start', 'center', 'end', 'baseline'] as const)} data-justify={oneOf(p, 'justify', ['start', 'between', 'end'] as const)}>{kids()}</div>;
    case 'Grid': {
      const columns = Math.min(Math.max(Math.round(num(p, 'columns') ?? 2), 1), 6);
      return <div className="aui-grid" data-gap={gap(p)} data-cols={columns} style={{ '--aui-want': columns } as React.CSSProperties}>{kids()}</div>;
    }
    case 'Card': {
      const title = str(p, 'title');
      return <section className="aui-card">{title && <h4 className="aui-card__title">{title}</h4>}{kids()}</section>;
    }
    case 'Divider': return <hr className="aui-divider" />;
    case 'Text': return <div className="aui-text" data-size={oneOf(p, 'size', ANSWER_UI_TEXT_SIZES)} data-tone={tone(p)} data-weight={oneOf(p, 'weight', ['normal', 'medium', 'bold'] as const)} data-mono={bool(p, 'mono') || undefined}>{kids()}</div>;
    case 'Badge': return <span className="aui-badge" data-tone={tone(p) ?? 'default'}>{textOf(el.c)}</span>;
    case 'Stat': {
      const delta = str(p, 'delta');
      return (
        <div className="aui-stat" data-tone={tone(p)}>
          <span className="aui-stat__label">{str(p, 'label')}</span>
          <span className="aui-stat__value">{str(p, 'value')}</span>
          {delta && <span className="aui-stat__delta">{delta}</span>}
        </div>
      );
    }
    case 'Table': return <TableView p={p} />;
    case 'Progress': {
      const max = Math.max(num(p, 'max') ?? 100, 0);
      const value = Math.min(Math.max(num(p, 'value') ?? 0, 0), max || 0);
      const label = str(p, 'label');
      return (
        <div className="aui-progress" data-tone={tone(p)}>
          {label && <div className="aui-progress__head"><span>{label}</span><span>{max === 100 ? `${Math.round(value)}%` : `${value.toLocaleString()} / ${max.toLocaleString()}`}</span></div>}
          <div className="aui-progress__track" role="progressbar" aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} aria-label={label ?? 'Progress'}>
            <span style={{ transform: `scaleX(${max > 0 ? value / max : 0})` }} />
          </div>
        </div>
      );
    }
    case 'Chart': return <ChartView p={p} />;
    case 'Button': {
      const fn = handler(p, 'onClick');
      return <Button variant={oneOf(p, 'variant', ['primary', 'secondary'] as const) ?? 'secondary'} size="sm" className="aui-button" disabled={fn === undefined}
        onClick={() => { if (fn !== undefined) send(fn, []); }}>{textOf(el.c) || 'Continue'}</Button>;
    }
    case 'Slider': return <SliderControl p={p} send={send} />;
    case 'Toggle': return <ToggleControl p={p} send={send} />;
    case 'Segmented': return <SegmentedControl p={p} send={send} />;
    case 'Input': return <InputControl p={p} send={send} />;
    case 'Svg': return <SvgView el={el} />;
    // Diagram shapes outside an Svg draw nothing.
    default: return null;
  }
}

/** Index keys: a streaming program only grows at its end, so every node keeps its place and its control state. */
export function renderNodes(nodes: readonly AnswerUiNode[], send: AnswerUiSend): React.ReactNode[] {
  return nodes.map((node, i) => typeof node === 'string'
    ? <React.Fragment key={`s:${i}`}>{node}</React.Fragment>
    : <ElementView key={`${node.t}:${i}`} el={node} send={send} />);
}

export function AnswerUiView({ nodes, send, settled = true, program }: {
  nodes: readonly AnswerUiNode[];
  send: AnswerUiSend;
  /** The tree answers everything the reader did (AnswerUiProgramSnapshot.settled). */
  settled?: boolean;
  /** Whose parts come in as the answer is written; without it they are just there. */
  program?: Pick<AnswerUiProgram, 'arrivals' | 'arriving'>;
}) {
  const root = useRef<HTMLDivElement>(null);
  useArrivals(root, program);
  // Top-level text reads as a paragraph of the interface.
  return <SettledContext.Provider value={settled}><div ref={root} className="aui-root not-prose">{nodes.map((node, i) => typeof node === 'string'
    ? (node.trim() ? <div key={`s:${i}`} className="aui-text">{node}</div> : null)
    : <ElementView key={`${node.t}:${i}`} el={node} send={send} />)}</div></SettledContext.Provider>;
}

/** For tests: the first element of a kind, depth first. */
export function findAnswerUiElement(nodes: readonly AnswerUiNode[], t: string): AnswerUiElement | undefined {
  for (const node of nodes) {
    if (typeof node === 'string') continue;
    if (node.t === t) return node;
    const inner = findAnswerUiElement(node.c, t);
    if (inner) return inner;
  }
  return undefined;
}
