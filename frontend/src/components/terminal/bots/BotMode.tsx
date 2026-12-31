import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { botPageKey, botRouteHasList, botRouteZoomed, type BotRouteState, type BotSidePage } from '../../../state/bots/botRoute';
import { PaneShownContext, createPaneShownStore, setPaneHidden, type PaneShownStore } from '../../../hooks/paneShown';
import { usePanelWidth } from '../../../state/prefs';
import ResizeHandle from '../../ResizeHandle';
import { useNoticeCornerBeside } from '../noticeCorner';
import { paneEntrance } from '../paneMotion';
import { useElementWidth } from '../review/useElementWidth';
import './botMode.css';

/** What Bot mode shows (botModeSlots.tsx); BotMode decides where each goes and which are on screen. */
export interface BotModeSlots {
  /** The first page on a phone. A desktop has it in the shell's sidebar. */
  list: ReactNode;
  /** A Bot's conversation under its caption. */
  main: (botId: string) => ReactNode;
  side: (page: BotSidePage) => ReactNode;
  newBot: ReactNode;
  /** A desktop's main area while there is no Bot to show. */
  empty: ReactNode;
}

interface BotModeProps {
  route: BotRouteState;
  /** One page at a time (usePhoneLayout). */
  phone: boolean;
  reduceMotion: boolean;
  slots: BotModeSlots;
}

/** The narrowest the right column and the main column get beside one another (botMode.css has the same two). */
const SIDE_MIN = 360;
const MAIN_MIN = 400;

/**
 * Bot mode's main area. Desktop: the Bot's conversation, and on its right the
 * last page opened; zoomed, a list of its details stands beside the page
 * opened from it. Phone: one page at a time; Back is the shell's.
 */
export function BotMode(props: BotModeProps) {
  return props.phone ? <BotModePhone {...props} /> : <BotModeDesktop {...props} />;
}

function BotModeDesktop({ route, slots, reduceMotion }: BotModeProps) {
  const { botId, making, side } = route;
  const root = useRef<HTMLDivElement>(null);
  const sideRef = useRef<HTMLElement>(null);
  const pages = making || !botId ? [] : side.map((page) => ({ id: botPageKey(page), kind: page.kind, content: slots.side(page) }));
  const open = pages.length > 0;
  // One width for whatever is on the right, so the line between the two stays put as pages change.
  const saved = usePanelWidth('bot-side');
  const room = useElementWidth(root, open);
  // Zoomed, or with no room for two, the page lies over the main column, which stays laid out under it.
  const solo = open && room > 0 && room < SIDE_MIN + MAIN_MIN;
  const zoomed = botRouteZoomed(route);
  const covers = open && (solo || zoomed);
  const split = zoomed && !solo && side.length > 1 && botRouteHasList(route);
  const mainRef = useRef<HTMLElement>(null);
  const [mainShown] = useState(createPaneShownStore);
  useLayoutEffect(() => {
    setPaneHidden(mainShown, covers, true, !!mainRef.current?.contains(document.activeElement));
  }, [covers, mainShown]);
  useEntrances(root, reduceMotion);
  // The shell's notices sit left of the column, not over its head. One that fills the area has nothing on its left.
  useNoticeCornerBeside(sideRef, open && !covers);
  return (
    <div ref={root} className="bot-mode chat-bubbles" data-layout="desktop" data-side={covers ? (solo ? 'solo' : 'zoomed') : undefined}>
      {making ? <div className="bot-mode__fill" data-bot-entry="new">{slots.newBot}</div>
        : !botId ? <div className="bot-mode__empty">{slots.empty}</div> : (
          <>
            <section ref={mainRef} className="bot-mode__main" data-bot-pane="main" aria-label="Main chat" inert={covers || undefined}>
              <PaneShownContext.Provider value={mainShown}>
                <div key={botId} className="bot-mode__fill" data-bot-entry={`bot:${botId}`}>{slots.main(botId)}</div>
              </PaneShownContext.Provider>
            </section>
            {open && (
              <aside ref={sideRef} className="bot-mode__side" aria-label="Details" data-split={split || undefined} style={covers || !saved?.width ? undefined : { width: saved.width }}>
                <PageStack pages={pages} split={split} />
                {saved && !covers && (
                  <ResizeHandle paneRef={sideRef} side="left" label="Resize details" min={SIDE_MIN} max={() => (root.current?.clientWidth ?? 0) - MAIN_MIN}
                    onResize={(width) => saved.set(Math.min(width, Math.max(SIDE_MIN, (root.current?.clientWidth ?? width + MAIN_MIN) - MAIN_MIN)))}
                    onReset={saved.reset} />
                )}
              </aside>
            )}
          </>
        )}
    </div>
  );
}

function BotModePhone({ route: { botId, inside, making, side }, slots, reduceMotion }: BotModeProps) {
  const root = useRef<HTMLDivElement>(null);
  useEntrances(root, reduceMotion);
  const pages: StackPage[] = [{ id: 'list', kind: 'list', content: slots.list }];
  if (botId && inside) {
    pages.push({ id: `bot:${botId}`, kind: 'chat', content: slots.main(botId) });
    for (const page of side) pages.push({ id: botPageKey(page), kind: page.kind, content: slots.side(page) });
  }
  if (making) pages.push({ id: 'new', kind: 'new', content: slots.newBot });
  return <div ref={root} className="bot-mode chat-bubbles" data-layout="phone"><PageStack pages={pages} phone /></div>;
}

interface StackPage { id: string; kind: string; content: ReactNode }

/**
 * Pages over one another, the last one showing. Those under it stay mounted
 * and hidden, so Back finds each as it was left: its scroll, its draft, what
 * it had open. A hidden page's conversation stops its work and does not count
 * as shown (hooks/paneShown.ts, state/bots/botModeShown.ts). `split`: the
 * first one shows too, beside the last.
 */
function PageStack({ pages, phone = false, split = false }: { pages: readonly StackPage[]; phone?: boolean; split?: boolean }) {
  const elements = useRef(new Map<string, HTMLElement>());
  const shown = useRef(new Map<string, PaneShownStore>());
  const storeOf = (id: string): PaneShownStore => {
    let store = shown.current.get(id);
    if (!store) shown.current.set(id, store = createPaneShownStore());
    return store;
  };
  const top = pages[pages.length - 1]?.id;
  const list = split ? pages[0]?.id : undefined;
  const ids = pages.map((page) => page.id).join('\n');
  useLayoutEffect(() => {
    const live = new Set(ids.split('\n'));
    for (const [id, store] of shown.current) {
      if (!live.has(id)) shown.current.delete(id);
      else setPaneHidden(store, id !== top && id !== list, true, !!elements.current.get(id)?.contains(document.activeElement));
    }
  }, [ids, top, list]);
  return pages.map(({ id, kind, content }) => (
    <div
      key={id}
      ref={(element) => { if (element) elements.current.set(id, element); else elements.current.delete(id); }}
      className="bot-mode__page"
      data-bot-entry={id}
      // Where the window looks for a conversation Bot mode has up (state/attention/targetVisibility.ts).
      {...{ [phone ? 'data-bot-page' : 'data-bot-panel']: kind }}
      data-shown={id === top || id === list || undefined}
      aria-hidden={(id !== top && id !== list) || undefined}
      inert={(id !== top && id !== list) || undefined}
    >
      <PaneShownContext.Provider value={storeOf(id)}>{content}</PaneShownContext.Provider>
    </div>
  ));
}

/** What arrives after the first render fades in without moving (paneMotion.ts); what is there at mount is settled. */
function useEntrances(root: RefObject<HTMLElement | null>, reduceMotion: boolean) {
  const known = useRef<ReadonlySet<string> | null>(null);
  useLayoutEffect(() => {
    const before = known.current;
    const entries = [...root.current?.querySelectorAll<HTMLElement>('[data-bot-entry]') ?? []];
    known.current = new Set(entries.map((entry) => entry.dataset.botEntry ?? ''));
    if (!before || reduceMotion) return;
    for (const entry of entries) {
      if (before.has(entry.dataset.botEntry ?? '') || typeof entry.animate !== 'function') continue;
      const { frames, duration, easing } = paneEntrance();
      entry.animate(frames, { duration, easing });
    }
  });
}
