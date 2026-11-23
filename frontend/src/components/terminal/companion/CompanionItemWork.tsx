import React, { createContext, useContext, useId, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import {
  companionIntentOf,
  companionYourStep,
  type CompanionIntent,
  type CompanionItemDto,
  type CompanionItemWorkDto,
} from 'michi-shared';
import { Button } from '../../ui/controls';
import { isImeComposing } from '../../../lib/ime';
import { useCompanionName } from '../../../state/companion/companionName';
import { CompanionGlyph } from './CompanionGlyph';
import { CompanionVisibleText } from './CompanionVisibleText';
import { HandIcon, SpinnerIcon, WarningIcon } from '../icons';

/**
 * Handing a Today item to Michi (owner, 2026-11-23): what the rows share to
 * start an item's intent and to follow it. CompanionToday provides it; a row
 * without it offers no ✦.
 */
export interface CompanionWorkActions {
  /** The workspaces a conversation may start in, and the one an item's would start in. */
  workspaces: ReadonlyArray<{ id: string; name: string }>;
  defaultWorkspace(item: CompanionItemDto): string | null;
  /** Starts the intent with the user's message; rejects with a user-safe message. */
  start(item: CompanionItemDto, intent: CompanionIntent, text: string, workspaceId: string | null): Promise<void>;
  /** Opens the conversation the item's work started. */
  openWork(item: CompanionItemDto): void;
}

const WorkContext = createContext<CompanionWorkActions | null>(null);
export const CompanionWorkProvider = WorkContext.Provider;
export const useCompanionWork = (): CompanionWorkActions | null => useContext(WorkContext);

/** An item's work that still has a say on its row: running, waiting, or with a result. */
export const workRuns = (work: CompanionItemWorkDto | null | undefined): boolean => work?.state === 'running' || work?.state === 'waiting';

/** What the row's work line says (WorkLine), in words. */
export function companionWorkWords(item: CompanionItemDto, work: CompanionItemWorkDto): string {
  switch (work.state) {
    case 'running':
      return companionIntentOf(item, work.intent)?.doing ?? `${work.label}…`;
    case 'waiting':
      return work.summary ?? 'Needs you';
    case 'done':
      return work.summary ?? 'Done';
    case 'failed':
      return work.summary ?? 'Couldn’t finish';
  }
}

/**
 * The line under a row's words for its work: Michi's glyph and the result,
 * a spinner while it runs, a hand while it waits on the user, a warning when
 * it failed. A press opens the conversation, above the row's own click.
 */
export function WorkLine({ item }: { item: CompanionItemDto }) {
  const work = item.work;
  const actions = useCompanionWork();
  const name = useCompanionName();
  if (!work) return null;
  const words = companionWorkWords(item, work);
  const icon = work.state === 'running' ? <SpinnerIcon size="sm" className="motion-safe:animate-spin" />
    : work.state === 'waiting' ? <HandIcon size="sm" />
      : work.state === 'failed' ? <WarningIcon size="sm" />
        : <CompanionGlyph size="sm" />;
  return (
    <button type="button" className="companion-work" data-state={work.state} data-stale={work.stale ? '' : undefined}
      title={work.stale ? `${words} · from before the latest change` : words}
      aria-label={`${name}: ${words}. Open the conversation`}
      onClick={(event) => { event.stopPropagation(); actions?.openWork(item); }}>
      {icon}
      <span className="companion-work__text"><CompanionVisibleText text={words} /></span>
      {work.stale && <span className="companion-work__stale">Older</span>}
    </button>
  );
}

/**
 * The first message of an intent, which the user reads and may change
 * before it goes (Q4), with the workspace it starts in. ↵ starts it, ⇧↵ is
 * a new line, Esc leaves it.
 */
export function IntentComposer({ item, intent, onDone, autoFocus = true }: {
  item: CompanionItemDto;
  intent: CompanionIntent;
  onDone(): void;
  autoFocus?: boolean;
}) {
  const actions = useCompanionWork();
  const [text, setText] = useState(intent.prompt);
  const [workspaceId, setWorkspaceId] = useState<string | null>(() => actions?.defaultWorkspace(item) ?? null);
  const [busy, setBusy] = useState(false);
  const yours = companionYourStep(item);
  const id = useId();
  if (!actions) return null;
  const submit = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      await actions.start(item, intent, text, workspaceId);
      onDone();
    } catch (error) {
      toast.error(`Couldn’t start: ${error instanceof Error && error.message ? error.message : 'unknown error'}`);
      setBusy(false);
    }
  };
  const listed = actions.workspaces.some((workspace) => workspace.id === workspaceId);
  return (
    <form className="companion-intent" aria-labelledby={`${id}-title`} onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <div className="companion-intent__head">
        <CompanionGlyph size="sm" />
        <span id={`${id}-title`} className="companion-intent__title">{intent.label}</span>
        {actions.workspaces.length > 0 && (
          <select className="ui-input companion-intent__where" aria-label="Workspace" value={workspaceId ?? ''}
            onChange={(event) => setWorkspaceId(event.target.value || null)}>
            {!listed && <option value={workspaceId ?? ''}>Default workspace</option>}
            {actions.workspaces.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
          </select>
        )}
      </div>
      <textarea className="ui-input companion-intent__text" value={text} aria-label="Message to Michi" rows={5} autoFocus={autoFocus}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (isImeComposing(event)) return;
          if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void submit(); }
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onDone(); }
        }} />
      <div className="companion-intent__foot">
        {yours && <span className="companion-intent__yours"><HandIcon size="sm" aria-hidden="true" />{yours} stays yours</span>}
        <Button size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
        <Button size="sm" variant="primary" type="submit" busy={busy} busyLabel="Starting…" disabled={!text.trim()}>Start</Button>
      </div>
    </form>
  );
}

/** Where a surface hung over a row goes: `place` gives its top-left from the row's box and its own size. */
function useOverRow(anchor: HTMLElement | null, place: (rect: DOMRect, size: { width: number; height: number }) => { left: number; top: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const placeRef = useRef(place);
  placeRef.current = place;
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  React.useLayoutEffect(() => {
    if (!anchor) return undefined;
    const update = () => {
      const surface = ref.current;
      if (!surface) return;
      const next = placeRef.current(anchor.getBoundingClientRect(), { width: surface.offsetWidth, height: surface.offsetHeight });
      setPos((current) => (current && current.left === next.left && current.top === next.top ? current : next));
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(anchor);
    if (ref.current) observer?.observe(ref.current);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
      observer?.disconnect();
    };
  }, [anchor]);
  return { ref, style: pos ? { left: pos.left, top: pos.top } : { visibility: 'hidden' as const, left: 0, top: 0 } };
}

/** How far the bar sits into the row it belongs to, so a pointer moving up from the row reaches it without leaving. */
const BAR_OVERLAP = 9;

/**
 * The bar a pointer brings up over a row (owner, 2026-11-23, Q1): it sits on
 * the row's top edge, over the row above, so the row's own words and time
 * stay in view. Portaled, so a card's clipped corners and the list's scroll
 * never cut it.
 */
export function HoverBar({ anchor, onPointerEnter, onPointerLeave, children }: {
  anchor: HTMLElement;
  onPointerEnter(): void;
  onPointerLeave(event: React.PointerEvent): void;
  children: React.ReactNode;
}) {
  const { ref, style } = useOverRow(anchor, (rect, size) => ({
    left: Math.max(8, rect.right - size.width - 8),
    top: Math.max(4, rect.top - size.height + BAR_OVERLAP),
  }));
  return createPortal(
    <div ref={ref} className="companion-bar" role="toolbar" aria-label="Actions" style={style}
      onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave}>
      {children}
    </div>,
    document.body,
  );
}

/** How many intent messages are open under a row: while one is, no row brings up its bar. */
let openComposers = 0;
const composerListeners = new Set<() => void>();
const subscribeComposers = (notify: () => void) => { composerListeners.add(notify); return () => { composerListeners.delete(notify); }; };
const tellComposers = (delta: number) => { openComposers += delta; for (const notify of [...composerListeners]) notify(); };
export const useComposerOpen = (): boolean => useSyncExternalStore(subscribeComposers, () => openComposers > 0, () => false);

/** The intent composer hung under its row (desktop); Esc and a press outside leave it. */
export function IntentPopover({ anchor, item, intent, onClose }: {
  anchor: HTMLElement;
  item: CompanionItemDto;
  intent: CompanionIntent;
  onClose(): void;
}) {
  const { ref, style } = useOverRow(anchor, (rect, size) => {
    const left = Math.max(8, Math.min(window.innerWidth - size.width - 8, rect.right - size.width));
    const below = rect.bottom + 4;
    const top = below + size.height > window.innerHeight - 8 && rect.top - 4 - size.height >= 8 ? rect.top - 4 - size.height : below;
    return { left, top };
  });
  React.useEffect(() => {
    tellComposers(1);
    return () => tellComposers(-1);
  }, []);
  React.useEffect(() => {
    const onDown = (event: PointerEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose();
    };
    // A press that opened it is over by now; the next one outside closes it.
    const timer = window.setTimeout(() => document.addEventListener('pointerdown', onDown, true), 0);
    return () => { window.clearTimeout(timer); document.removeEventListener('pointerdown', onDown, true); };
  }, [onClose, ref]);
  return createPortal(
    <div ref={ref} className="companion-intent-pop" data-escape-layer="over" style={style}>
      <IntentComposer item={item} intent={intent} onDone={onClose} />
    </div>,
    document.body,
  );
}
