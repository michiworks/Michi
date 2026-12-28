import React from 'react';
import type { BlockProps } from '../blockTypes';
import { list, num, objects, str } from '../michiPageModel';
import { needYou } from '../../../../../lib/needYou';
import { BlockTitle } from './text';

const TONES = new Set(['info', 'success', 'warn', 'danger']);
const toneOf = (value: unknown): string | undefined => (typeof value === 'string' && TONES.has(value) ? value : undefined);
const DAY_MS = 86_400_000;

/** A calendar day as YYYY-MM-DD in the reader's time zone. */
function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Whole days from `at` (epoch ms or an ISO date) to today; null when it holds no date. */
function daysSince(at: unknown, now: number): number | null {
  const ms = typeof at === 'number' ? at : typeof at === 'string' ? Date.parse(at.length === 10 ? `${at}T00:00` : at) : NaN;
  if (!Number.isFinite(ms)) return null;
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const then = new Date(ms); then.setHours(0, 0, 0, 0);
  return Math.max(0, Math.round((start.getTime() - then.getTime()) / DAY_MS));
}

const ago = (days: number | null): string => (days === null ? '' : days === 0 ? 'Today' : days === 1 ? 'Yesterday' : `${days}d ago`);

/** Opens a page of this workspace from a card or tile; without a host that can, the card is plain. */
function Openable({ pageId, open, className, label, children }: {
  pageId: string; open: ((pageId: string) => void) | undefined; className: string; label: string; children: React.ReactNode;
}) {
  if (!pageId || !open) return <div className={className}>{children}</div>;
  return <button type="button" className={className} data-openable="true" aria-label={label} onClick={() => open(pageId)}>{children}</button>;
}

/** Columns of short cards side by side, one per party who acts next. */
export function LanesBlock({ block, ctx }: BlockProps) {
  const now = ctx.now ?? Date.now();
  const lanes = objects(block.lanes).filter((lane) => str(lane.title).trim());
  return (
    <div data-michi-block="lanes">
      <BlockTitle text={str(block.title)} />
      <div className="michi-doc-lanes" style={{ '--lanes': lanes.length } as React.CSSProperties}>
        {lanes.map((lane, i) => {
          const items = objects(lane.items).filter((item) => str(item.text).trim());
          return (
            <section key={i} className="michi-doc-lane" data-tone={toneOf(lane.tone)} aria-label={`${str(lane.title)}, ${items.length}`}>
              <h4 className="michi-doc-lane__head">
                <span className="michi-doc-dot" aria-hidden="true" />
                <span className="michi-doc-lane__title">{str(lane.title)}</span>
                <span className="michi-doc-lane__count">{items.length}</span>
              </h4>
              {items.length === 0 ? <p className="michi-doc-lane__empty">Nothing here</p> : (
                <ul className="michi-doc-lane__cards">
                  {items.map((item, j) => {
                    const when = ago(daysSince(item.at, now));
                    const tag = str(item.tag).trim();
                    return (
                      <li key={j}>
                        <Openable pageId={str(item.pageId)} open={ctx.openPage} className="michi-doc-lane__card" label={`${str(item.text)}, open its page`}>
                          <span className="michi-doc-lane__text">{str(item.text)}</span>
                          {str(item.note).trim() && <span className="michi-doc-lane__note">{str(item.note)}</span>}
                          {(tag || when) && (
                            <span className="michi-doc-lane__meta">
                              {tag && <span className="michi-doc-lane__tag">{tag}</span>}
                              {when && <span className="michi-doc-lane__when">{when}</span>}
                            </span>
                          )}
                        </Openable>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}

const STRIP_DAYS = 14;
const STALE_DAYS = 7;

/** Tiles for a workspace's subjects: state with its tone, one line, what waits, the last two weeks' activity and the topic page. */
export function TopicMapBlock({ block, ctx }: BlockProps) {
  const now = ctx.now ?? Date.now();
  const days = Array.from({ length: STRIP_DAYS }, (_, i) => dayKey(now - (STRIP_DAYS - 1 - i) * DAY_MS));
  const today = days[days.length - 1];
  const topics = objects(block.topics).filter((topic) => str(topic.title).trim());
  return (
    <div data-michi-block="topic-map">
      <BlockTitle text={str(block.title)} />
      <ul className="michi-doc-topics">
        {topics.map((topic, i) => {
          const active = new Set(list(topic.activity).filter((day): day is string => typeof day === 'string'));
          const latest = [...active].sort().pop();
          const since = daysSince(topic.at ?? latest, now);
          const open = Math.max(0, Math.floor(num(topic.open) ?? 0));
          const stale = since !== null && since >= STALE_DAYS;
          return (
            <li key={i}>
              <Openable pageId={str(topic.pageId)} open={ctx.openPage} className="michi-doc-topic" label={`${str(topic.title)}: ${str(topic.state)}, open its page`}>
                <span className="michi-doc-topic__body" data-tone={toneOf(topic.tone)} data-stale={stale ? 'true' : undefined}>
                  <span className="michi-doc-topic__head">
                    <span className="michi-doc-dot" aria-hidden="true" />
                    <span className="michi-doc-topic__title">{str(topic.title)}</span>
                    {open > 0 && <span className="michi-doc-topic__open" aria-label={`${open} ${needYou(open)}`}>{open}</span>}
                  </span>
                  {str(topic.state).trim() && <span className="michi-doc-topic__state">{str(topic.state)}</span>}
                  {str(topic.line).trim() && <span className="michi-doc-topic__line">{str(topic.line)}</span>}
                  <span className="michi-doc-topic__foot">
                    <span className="michi-doc-topic__strip" aria-label={`Active ${days.filter((day) => active.has(day)).length} of the last ${STRIP_DAYS} days`} role="img">
                      {days.map((day) => <i key={day} data-on={active.has(day) ? 'true' : undefined} data-today={day === today ? 'true' : undefined} />)}
                    </span>
                    {since !== null && <span className="michi-doc-topic__when">{ago(since)}</span>}
                  </span>
                </span>
              </Openable>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
