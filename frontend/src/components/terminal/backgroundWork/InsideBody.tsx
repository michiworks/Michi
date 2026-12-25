import React, { useEffect, useLayoutEffect, useRef } from 'react';
import type { WorkKind, WorkState } from './workItems';
import { WorkFace } from './WorkFace';

/** Close enough to the end to follow it. */
const AT_END_PX = 40;

/**
 * One item's page: its scrolled content over the bar that asks, when it
 * asks. `follow`: while the item runs the page stays at its end, until the
 * person scrolls away from it. `memory`: where it was scrolled to, for the way back.
 */
export function InsideBody({ follow = false, memory, bar, children, testId }: { follow?: boolean; memory?: { scrollTop: number }; bar?: React.ReactNode; children: React.ReactNode; testId: string }) {
  const scroll = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const following = useRef(follow);
  following.current = follow;
  useLayoutEffect(() => {
    const box = scroll.current;
    if (!box) return;
    if (following.current) box.scrollTop = box.scrollHeight;
    else if (memory) box.scrollTop = memory.scrollTop;
  }, [memory]);
  useEffect(() => {
    const box = scroll.current;
    if (!box || !content.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => { if (following.current && atEnd.current) box.scrollTop = box.scrollHeight; });
    observer.observe(content.current);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  return (
    <>
      <div ref={scroll} className="bgw-scroll term-scrollbar" data-testid={testId}
        onScroll={(event) => { const box = event.currentTarget; if (memory) memory.scrollTop = box.scrollTop; atEnd.current = box.scrollHeight - box.scrollTop - box.clientHeight < AT_END_PX; }}>
        <div ref={content} className="bgw-inside">{children}</div>
      </div>
      {bar}
    </>
  );
}

/** What it is and how it stands. `status` is one short line: "Running, 3m 28s". */
export function InsideHead({ kind, seed, state, title, status }: { kind: WorkKind; seed: string; state: WorkState; title: string; status: React.ReactNode }) {
  return (
    <header className="bgw-head" data-testid="background-work-head" data-state={state}>
      <WorkFace kind={kind} seed={seed} state={state} size={40} />
      <div className="bgw-head__text">
        <h2 className="bgw-head__title">{title}</h2>
        <p className="bgw-head__status">{status}</p>
      </div>
    </header>
  );
}

const STATUS_WORD: Record<WorkState, string> = { running: 'Running', waiting: 'Waiting for you', done: 'Done', failed: 'Failed', stopped: 'Stopped' };

/** "Running, 3m 28s"; the word alone when no time is known. */
export function StatusLine({ state, word = STATUS_WORD[state], time }: { state: WorkState; word?: string; time?: React.ReactNode }) {
  return <>{word}{time && <>, {time}</>}</>;
}
