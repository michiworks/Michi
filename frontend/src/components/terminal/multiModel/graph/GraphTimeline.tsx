import React from 'react';
import { createPortal } from 'react-dom';
import type { GraphSegment, GraphSegmentKind, MultiModelGraphView, WorkflowRunDtoV1 } from 'michi-shared';
import { usePhoneLayout } from '../../../../hooks/usePhoneLayout';
import { useNow } from '../../../../hooks/useNow';
import { formatDuration } from '../../../../lib/duration';
import { DrawerShell } from '../../../ui/DrawerShell';
import { ModelGlyph } from '../MultiModelModelPicker';
import { runtimeGlyph } from '../multiModelPresentation';
import { graphViewOf, stepName } from './graphPresentation';
import './graph.css';

/**
 * A workflow plan's run over time: a swimlane per lane, its steps drawn on
 * one axis from the backend's segments (the run's start to its end, or to
 * now while it runs). Active time is solid in the lane's color; time spent
 * waiting on the user, for a slot or in a pause is hatched; a dashed line
 * joins a lane's steps in their order. On a phone the lanes stack, each
 * name over its track, and the tracks scroll sideways together.
 */

const DRAWER_WIDTH = 640;

/** Each kind's words, in a step's summary and the key. */
const KIND_TEXT: Record<GraphSegmentKind, string> = {
  active: 'running',
  approval: 'waiting for your approval',
  question: 'waiting for your answer',
  admission: 'waiting for a slot',
  paused: 'paused',
  queued: 'starting',
};

interface Span {
  stepId: string;
  from: number;
  to: number;
  segments: Array<{ k: GraphSegmentKind; from: number; to: number }>;
}

/** The segments with an end: an open one lasts to `end`. */
function closed(segments: readonly GraphSegment[], end: number): Span['segments'] {
  return segments.map((segment) => ({ k: segment.k, from: segment.from, to: Math.max(segment.from, segment.to ?? end) }));
}

/** The lane's steps that have run, in plan order (the lane's order). */
function laneSpans(view: MultiModelGraphView, laneKey: string, end: number): Span[] {
  return view.steps.flatMap((step): Span[] => {
    if (step.lane !== laneKey || step.segments.length === 0) return [];
    const segments = closed(step.segments, end);
    return [{ stepId: step.id, from: Math.min(...segments.map((s) => s.from)), to: Math.max(...segments.map((s) => s.to)), segments }];
  });
}

/** "review-c: running 4m 10s, waiting for your approval 6m". */
function spanText(name: string, span: Span): string {
  const totals = new Map<GraphSegmentKind, number>();
  for (const segment of span.segments) totals.set(segment.k, (totals.get(segment.k) ?? 0) + segment.to - segment.from);
  return `${name}: ${[...totals].map(([kind, ms]) => `${KIND_TEXT[kind]} ${formatDuration(ms, { live: true })}`).join(', ')}`;
}

const pct = (value: number) => `${value * 100}%`;

/** The run's timeline; before any step has run, a line that says so. */
export function GraphTimeline({ view }: { view: MultiModelGraphView }) {
  const phone = usePhoneLayout();
  const live = view.phase === 'running' || view.phase === 'paused';
  const now = useNow(1_000, live);
  const all = view.steps.flatMap((step) => step.segments);
  if (all.length === 0) return <p className="gtl-none" data-testid="graph-timeline">No step has started yet.</p>;
  const start = view.startedAt ?? Math.min(...all.map((segment) => segment.from));
  // An ended run's axis ends where its last segment does.
  const end = live ? now : Math.max(start, ...all.map((segment) => segment.to ?? segment.from), ...view.steps.map((step) => step.endedAt ?? start));
  const length = Math.max(1, end - start);
  const at = (time: number) => Math.min(1, Math.max(0, (time - start) / length));
  return (
    <div className="gtl term-scrollbar" data-testid="graph-timeline" data-phone={phone || undefined} role="group" aria-label="Timeline">
      <div className="gtl-rows">
        {view.lanes.map((lane) => {
          const spans = laneSpans(view, lane.key, end);
          return (
            <div key={lane.key} className="gtl-lane" role="group" aria-label={lane.label} data-testid="graph-timeline-lane" data-lane={lane.key}>
              <span className="gtl-ln" title={lane.label}>
                <ModelGlyph runtimeId={lane.runtimeId} label={lane.runtimeLabel} />
                <span className="ellip">{lane.label}</span>
              </span>
              <div className="gtl-track" style={{ '--gtl-c': runtimeGlyph(lane.runtimeId, lane.runtimeLabel).color } as React.CSSProperties}>
                {spans.slice(1).map((span, index) => {
                  const from = at(spans[index].to);
                  return <i key={`link-${span.stepId}`} aria-hidden className="gtl-link" data-testid="graph-timeline-link" style={{ left: pct(from), width: pct(Math.max(0, at(span.from) - from)) }} />;
                })}
                {spans.map((span) => {
                  const name = stepName(view, span.stepId);
                  const width = Math.max(1, span.to - span.from);
                  return (
                    <span
                      key={span.stepId}
                      className="gtl-step"
                      role="img"
                      aria-label={spanText(name, span)}
                      title={spanText(name, span)}
                      data-testid="graph-timeline-step"
                      data-step={span.stepId}
                      style={{ left: pct(at(span.from)), width: pct(at(span.to) - at(span.from)) }}
                    >
                      <span aria-hidden className="gtl-name">{name}</span>
                      <span aria-hidden className="gtl-bar">
                        {span.segments.map((segment) => (
                          <i
                            key={`${segment.k}-${segment.from}`}
                            className={`gtl-seg ${segment.k}`}
                            data-testid="graph-timeline-segment"
                            data-kind={segment.k}
                            style={{ left: pct((segment.from - span.from) / width), width: pct((segment.to - segment.from) / width) }}
                          />
                        ))}
                      </span>
                    </span>
                  );
                })}
              </div>
            </div>
          );
        })}
        <div className="gtl-lane gtl-axis" aria-hidden>
          <span />
          <span className="gtl-ticks">
            <span>0s</span>
            <span>{formatDuration(length / 2, { live: true })}</span>
            <span>{formatDuration(length, { live: true })}</span>
          </span>
        </div>
      </div>
      <p className="gtl-key">
        <span><i aria-hidden className="gtl-seg active" />Running</span>
        <span><i aria-hidden className="gtl-seg approval" />Waiting on you</span>
        <span><i aria-hidden className="gtl-seg admission" />Waiting for a slot, or paused</span>
      </p>
    </div>
  );
}

/** The run's timeline in a drawer of its own, opened from its progress card; nothing without the plan view. */
export function GraphTimelineDrawer({ run, open, onClose }: {
  run: WorkflowRunDtoV1;
  open: boolean;
  onClose: () => void;
}) {
  const view = graphViewOf(run);
  if (!view) return null;
  // In <body>, as StepDrawer is: a pane ancestor's focus dim (`filter`) would hold a fixed drawer inside the pane.
  return createPortal(
    <DrawerShell open={open} onClose={onClose} title="Timeline" width={DRAWER_WIDTH}>
      <div className="gtl-body term-scrollbar">
        <h3 className="gtl-title">{view.title}</h3>
        <GraphTimeline view={view} />
      </div>
    </DrawerShell>,
    document.body,
  );
}
