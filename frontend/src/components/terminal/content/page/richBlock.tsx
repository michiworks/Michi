import React, { Component, useId } from 'react';
import type { MichiPageBlock } from 'michi-shared';
import type { BlockProps } from './blockTypes';
import type { PageBlockWithSources } from './vendor-blocks/shared/desk-blocks';
import { validateBlock } from './vendor-blocks/shared/desk-catalog/index';
import { ChartBlock } from './vendor-blocks/src/desk/blocks/catalog/chart/ChartBlock';
import { MichiMantine } from './mantine/MichiMantine';
import { ChartBlock as NativeChartFallback } from './blocks/chart';
import { clipWords, looseTitle, typeLabel } from './michiPageModel';
import './richCss/chart.css';

/*
 * What a page's blocks share with an answer's interface (AnswerUiView), which
 * MarkdownContent loads: nothing here may import a block that draws Markdown.
 */

/** One line saying what a block is, for types Michi does not draw. */
export function UnknownBlock({ block }: { block: MichiPageBlock }) {
  const loose = looseTitle(block);
  const kind = typeLabel(typeof block.type === 'string' ? block.type : '');
  return (
    <p className="michi-doc-unknown" data-michi-block="unknown" data-type={block.type}>
      {loose ? `${kind} · ${clipWords(loose, 80)}` : kind}
    </p>
  );
}

/** A block whose drawing throws shows its one-line label; the rest of the page goes on. */
export class BlockBoundary extends Component<{ block: MichiPageBlock; children: React.ReactNode }, { block: MichiPageBlock; failed: boolean }> {
  state = { block: this.props.block, failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  static getDerivedStateFromProps(props: { block: MichiPageBlock }, state: { block: MichiPageBlock; failed: boolean }) {
    return props.block === state.block ? null : { block: props.block, failed: false };
  }

  render() {
    return this.state.failed ? <UnknownBlock block={this.props.block} /> : this.props.children;
  }
}

/** The vendor catalog supplies display defaults for copied renderers. Native
 * write validation remains authoritative; this conversion never writes a page. */
const read = new WeakMap<MichiPageBlock, Map<number, PageBlockWithSources | null>>();
/** The block as Desk's catalog reads it at `depth`, or null; it keeps the page's own id, as Michi's page links name it. */
export function asRichBlock(block: MichiPageBlock, depth: number): PageBlockWithSources | null {
  let byDepth = read.get(block);
  if (!byDepth) read.set(block, (byDepth = new Map()));
  if (!byDepth.has(depth)) {
    let input = block;
    // Existing native charts keep their stored labels/values, units and revisions.
    if (block.type === 'chart' && Array.isArray(block.labels) && Array.isArray(block.series)) {
      const labels = block.labels;
      input = { ...block, title: typeof block.title === 'string' && block.title.trim() ? block.title : 'Chart', series: (block.series as Array<{ label: string; values: number[] }>).map((series) => ({ label: series.label, points: series.values.map((y, i) => ({ x: labels[i], y })) })) };
    }
    const desk = validateBlock(input, depth);
    byDepth.set(depth, desk && { ...desk, id: typeof block.id === 'string' ? block.id : desk.id });
  }
  return byDepth.get(depth) ?? null;
}

/** A chart, drawn with Desk's code on Mantine. Its h2 gets an id of its own, as Desk's block shell hands one down. */
export function RichChart({ block, ctx }: BlockProps) {
  const hid = useId();
  // Repeated native labels are positional, while the rich chart groups by label.
  if (Array.isArray(block.labels) && new Set(block.labels).size !== block.labels.length) return <NativeChartFallback block={block} ctx={ctx} />;
  const desk = asRichBlock(block, ctx.depth);
  if (desk?.type !== 'chart') return <UnknownBlock block={block} />;
  return <MichiMantine><div data-michi-block="chart">
    <ChartBlock block={desk} ctx={ctx} hid={hid} />
    {typeof block.unit === 'string' && <span className="michi-doc-label">{block.unit}</span>}
  </div></MichiMantine>;
}
