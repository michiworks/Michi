import React, { lazy, Suspense, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useIsPresent } from 'motion/react';
import { useStillLayer } from '../../../motion/reducedMotion';
import { DUR, EASE } from '../../../motion/tokens';
import { LabelSwap } from '../agentBlockMotion';
import type { HomeCard } from 'michi-shared';
import { CHATS_WORKSPACE_ID, shallowArrayEqual, useChatStore, useStructuralSelector } from '../../../state/chatStore';
import type { ChatNodeState } from '../../../state/chatTypes';
import ManageComposer, { type ManageComposerHandle } from '../manage/ManageComposer';
import { HomeWorkspaceChip } from '../HomeWorkspaceChip';
import { useMinuteClock } from '../content/home/useMinuteClock';
import { isSystemWorkspace } from '../../../state/assistant/systemWorkspace';
import { isSidebarListedThread } from '../../../state/conversationVisibility';
import { useReturnFromSystemWorkspace } from '../../../state/assistant/userWorkspace';
import { entryPageForArea } from '../../../state/shellArea';
import { useHomeCards } from '../../../state/homeCards/useHomeCards';
import { HomeGreeting, TemporaryChatGreeting } from '../home/HomeGreeting';
import { HomeCardGrid, HomeCardGridSkeleton } from '../home/HomeCards';
import { useHomeRecommendations } from '../../../state/prefs';
import { ONBOARDING_CARDS } from '../home/onboardingCards';
import { HomeNow } from '../home/HomeNow';
import { navPageEvent } from '../../../state/appEvents';
import { useBackendScope } from '../../../hooks/useBackendScope';
import { LOCAL_BACKEND_CONNECTION_ID } from '../../../config/backendConnections';
import { companionIsOff, useCompanion } from '../../../state/companion/companionStore';
import { openCompanionPanel } from '../../../state/companion/companionPanel';
import { companionWaitingItems } from '../../../state/companion/companionToday';
import { homeGreetingText } from '../../../state/home/homeGreeting';
import { sameHomeRows, selectHomeSinceYouLeft, selectHomeStillGoing, type HomeNowRow } from '../../../state/home/homeNow';
import { workspacesByRecentUse } from '../../../state/home/homeWorkspaceOrder';
import { useTemporaryChatDraft } from '../../../state/temporaryChatDraft';
import { loadChatHomeDocument, loadedChatHomeDocument } from '../home/useHomePreload';
import { LoadingNote } from '../../ui/Loading';
import { useWaitingOnYouNodeIds } from '../../../state/attention/waitingNodes';

const ChatHomeDocument = lazy(loadChatHomeDocument);

function HomeBelowContent({ children }: { children: React.ReactNode }) {
  const present = useIsPresent();
  const still = useStillLayer(present);
  return <motion.div className="home-below__content" inert={!present} aria-hidden={!present || undefined} style={still?.style}
    initial={still ? false : { opacity: 0 }} animate={{ opacity: 1, transition: { duration: DUR.enter, ease: EASE.out } }}
    exit={still ? still.exit : { opacity: 0, transition: { duration: DUR.dismiss, ease: 'linear' } }}>{children}</motion.div>;
}

interface HomeProps {
  /** After a send; `nodeId` is the thread it made. */
  onSubmitted: (nodeId?: string) => void;
}

/** Where Home's larger chips stop fitting on one toolbar row, with a typical
 *  workspace name and model: first the chips drop their text, then the agent
 *  chip goes. Measured on the toolbar's border box. */
const HOME_TOOLBAR_COMPACTION = { glyphsBelow: 640, hideAgentBelow: 480 };
/** Below this toolbar width one row cannot also hold the workspace and
 *  permission chips (a phone, or a narrow pane), so they move to a tray
 *  under the composer and the toolbar keeps one row. */
const HOME_TRAY_BELOW = 480;
/** How long content that arrived after the placeholders keeps its entrance
 *  (homeCards.css): the last card's delay plus its fade, with room to spare. */
const HOME_ARRIVAL_MS = 1000;

function openSpacesHome() {
  navPageEvent.dispatch({ page: entryPageForArea('spaces', 'home') });
}

export default function TerminalHome({ onSubmitted }: HomeProps) {
  const { activeProject, projects, selectProject, hydrated, enterChatsWorkspace, activateTree, revealNode, focusedNodeId } = useChatStore();

  const liveProjects = useMemo(
    () => projects.filter((p) => !p.deletedAt && !p.archivedAt && !isSystemWorkspace(p)),
    [projects],
  );
  // Opening the assistant as a pane makes its hidden workspace the active
  // one. Home starts threads in the active workspace, so it moves back to one
  // of the user's — a thread started here must never land out of sight.
  const homeProject = activeProject && !isSystemWorkspace(activeProject) ? activeProject : null;
  useReturnFromSystemWorkspace(true, activeProject, projects, selectProject);
  // The chip presents the folder-less Chats workspace as "no workspace", the
  // state its × leads to, rather than as one more workspace to pick.
  const chipActive = homeProject?.id === CHATS_WORKSPACE_ID ? null : homeProject;
  const chipProjectsSelector = useCallback(
    (nodesMap: Record<string, ChatNodeState>) =>
      workspacesByRecentUse(liveProjects.filter((p) => p.id !== CHATS_WORKSPACE_ID), nodesMap, chipActive?.id ?? null),
    [liveProjects, chipActive?.id],
  );
  const chipProjects = useStructuralSelector(chipProjectsSelector, shallowArrayEqual);

  const hasConversationSelector = useCallback(
    (nodesMap: Record<string, ChatNodeState>) => liveProjects.some((p) => p.trees.some((t) => isSidebarListedThread(t, nodesMap[t.rootNodeId]))),
    [liveProjects],
  );
  const hasConversation = useStructuralSelector(hasConversationSelector);
  const { cards: homeCards, loaded, markUsed } = useHomeCards();
  const clock = useMinuteClock(true);

  // Michi on (Q44, Q47): on this computer's backend, with its snapshot, not paused. A remote counts as off.
  const companion = useCompanion();
  const local = useBackendScope().connectionId === LOCAL_BACKEND_CONNECTION_ID;
  const michiOn = local && companion.availability === 'available' && !!companion.snapshot && !companionIsOff(companion);
  const waitingNodes = useWaitingOnYouNodeIds();
  // What waits on the person is Today's own count; what finished unread and what still runs are listed (HomeNow), on the desktop and the phone alike.
  const waiting = michiOn && companion.snapshot ? companionWaitingItems(companion.snapshot.items, clock).length : 0;
  const sinceSelector = useCallback(
    (nodes: Record<string, ChatNodeState>) => selectHomeSinceYouLeft(liveProjects, nodes, focusedNodeId ?? null),
    [liveProjects, focusedNodeId],
  );
  const since = useStructuralSelector(sinceSelector, (a, b) => a.total === b.total && sameHomeRows(a.rows, b.rows));
  const goingSelector = useCallback(
    (nodes: Record<string, ChatNodeState>) => selectHomeStillGoing(liveProjects, nodes, waitingNodes),
    [liveProjects, waitingNodes],
  );
  const going = useStructuralSelector(goingSelector, sameHomeRows);
  const openRow = useCallback((row: HomeNowRow) => {
    if (row.projectId !== homeProject?.id) selectProject(row.projectId);
    activateTree(row.treeId, row.projectId);
    // A branch opens as its own pane; a thread's root is the pane activateTree shows.
    revealNode(row.nodeId, { workspaceId: row.projectId });
    navPageEvent.dispatch({ page: 'dashboard' });
  }, [homeProject?.id, selectProject, activateTree, revealNode]);
  const [setIndex, setSetIndex] = useState(0);
  // The topbar's switch: the chat this Home starts next is temporary.
  const temporary = useTemporaryChatDraft();

  // The clock and the cards re-render Home; the composer doesn't need to follow.
  const onSubmittedRef = useRef(onSubmitted);
  onSubmittedRef.current = onSubmitted;
  const handleSubmitted = useCallback((nodeId?: string) => onSubmittedRef.current(nodeId), []);
  const composerRef = useRef<ManageComposerHandle>(null);
  const composer = useMemo(() => (
    // Override the shared composer typography vars only on Home, so the
    // input feels like a hero element without bloating chat bubbles or
    // the workspace-page composer. MentionEditor reads both vars at
    // render time, so cascading from this wrapper is enough — no prop
    // plumbing into ManageComposer required.
    <div
      style={{
        ['--message-body-size' as string]: '17px',
        ['--message-body-leading' as string]: '1.55',
        // Open with two lines so a card's prompt doesn't start out cramped;
        // it still grows to the shared max-height cap.
        ['--composer-min-rows' as string]: '2',
        ['--composer-chrome-size' as string]: 'var(--fs-lg)',
        // Hero chips: bigger font, but tighter horizontal padding and
        // letter-spacing so the row stays compact rather than sprawling.
        // Icon-only chips track --composer-chip-height for square sizing.
        ['--composer-chip-size' as string]: 'var(--fs-lg)',
        ['--composer-chip-height' as string]: '30px',
        ['--composer-chip-h-pad' as string]: '8px',
        ['--composer-chip-gap' as string]: '5px',
        ['--composer-chip-tracking' as string]: '0',
      } as React.CSSProperties}
    >
      <ManageComposer
        ref={composerRef}
        onSubmitted={handleSubmitted}
        temporary={temporary}
        enableAgentSelect
        toolbarCompaction={HOME_TOOLBAR_COMPACTION}
        trayBelow={HOME_TRAY_BELOW}
        toolbarLeftPrefix={
          <HomeWorkspaceChip
            active={chipActive}
            liveProjects={chipProjects}
            onSelect={selectProject}
            onNewWorkspace={() =>
              window.dispatchEvent(new CustomEvent('michi:open-new-workspace'))
            }
            onClear={() => { void enterChatsWorkspace(); }}
          />
        }
      />
    </div>
  ), [handleSubmitted, temporary, chipActive, chipProjects, selectProject, enterChatsWorkspace]);

  const fill = useCallback((text: string) => { composerRef.current?.insert(text); }, []);

  const recommendations = useHomeRecommendations();
  // Until the first answer, Home shows where its greeting and cards will be.
  const pending = recommendations && !loaded;
  // What arrives after the placeholders fades in; a remembered answer shows at once.
  const [arriving, setArriving] = useState(false);
  const wasPending = useRef(pending);
  useLayoutEffect(() => {
    const arrived = wasPending.current && !pending;
    wasPending.current = pending;
    if (!arrived) return;
    setArriving(true);
    const timer = window.setTimeout(() => setArriving(false), HOME_ARRIVAL_MS);
    return () => window.clearTimeout(timer);
  }, [pending]);
  const contentMode = recommendations ? homeCards.contentMode ?? 'default' : 'default';
  // A chunk the shell loaded ahead renders at once; decided per mount, so it never remounts.
  const [PreloadedDocument] = useState(() => loadedChatHomeDocument()?.default ?? null);
  // Only the cards the user chose (edit_home): what Pages upkeep wrote before the unification stays unread (D13).
  const sets = homeCards.cardsCustomized ? homeCards.sets : [];
  const shownSet = sets.length > 0 ? sets[setIndex % sets.length]! : null;
  const pickCard = (card: HomeCard) => {
    if (card.workspaceId && card.workspaceId !== homeProject?.id && liveProjects.some((p) => p.id === card.workspaceId)) {
      selectProject(card.workspaceId);
    }
    fill(card.prompt);
    markUsed(card);
  };

  // A new user gets the getting-started cards; otherwise the cards the user chose, or what waits, what finished unread and what still runs.
  const onboarding = loaded && hydrated && !hasConversation && !homeCards.cardsCustomized;
  let grid: React.ReactNode = null;
  if (onboarding) {
    grid = (
      <HomeCardGrid
        cards={ONBOARDING_CARDS}
        canShuffle={false}
        onShuffle={() => {}}
        onOpenSpacesHome={openSpacesHome}
        onPick={(id) => {
          const action = ONBOARDING_CARDS.find((card) => card.id === id)?.action;
          if (action?.type === 'compose') fill(action.prompt);
          else if (action?.type === 'mention') composerRef.current?.startMention();
          else if (action?.type === 'spaces') openSpacesHome();
        }}
      />
    );
  } else if (homeCards.cardsCustomized) {
    if (shownSet) grid = (
      <HomeCardGrid
        cards={shownSet.cards}
        canShuffle={sets.length > 1}
        onShuffle={() => setSetIndex((index) => (index + 1) % sets.length)}
        onOpenSpacesHome={openSpacesHome}
        onPick={(id) => {
          const card = shownSet.cards.find((entry) => entry.id === id);
          if (card) pickCard(card);
        }}
      />
    );
  } else if (loaded && hydrated) {
    // Owner 2026-12-23, the same on the desktop and the phone: what waits, what finished unread and what still runs, each a plain row.
    grid = (
      <div className="home-default">
        <HomeNow waiting={waiting} since={since} going={going} now={clock} onOpenToday={() => openCompanionPanel({ tab: 'today' })} onOpen={openRow} />
      </div>
    );
  }

  // The original hero when Home shows no recommendations (nothing pending then, and no content of
  // its own). The composer stays in the same position in the React tree so loading cannot lose a
  // draft, and the head above it keeps one height so it stays in place on screen too. A temporary
  // chat's Home says what that chat will and won't do instead, with nothing under the composer.
  const defaultLayout = !temporary && !recommendations;
  // The greeting the user chose (edit_home) stands; otherwise Michi's latest line while it is on and still true, else the time of day.
  const greeting = homeCards.greetingCustomized ? homeCards.greeting
    : { text: homeGreetingText(clock, michiOn ? companion.snapshot?.headline ?? null : null, companion.snapshot?.items), detail: null };

  return (
    <div
      className="home-scroll"
      style={{
        flex: 1,
        minHeight: 0,
        overflow: 'auto',
        fontFamily: 'var(--ui-font)',
        color: 'var(--term-fg)',
        background: 'var(--term-surface)',
      }}
    >
      <div className="home-page" aria-busy={pending || undefined} data-arriving={arriving || undefined}>
        <div className="home-head">
          <LabelSwap k={temporary ? 'temporary' : 'regular'} as="div">
            {temporary ? <TemporaryChatGreeting /> : defaultLayout ? (
              <h1 className="home-default-headline">
                Another road diverged in a yellow wood.
              </h1>
            ) : <HomeGreeting greeting={greeting} pending={pending} />}
          </LabelSwap>
        </div>
        <div className="home-compose">
          {composer}
        </div>
        {/* The placeholders fade out under what replaces them. */}
        <div className="home-below">
          <AnimatePresence initial={false}>{!temporary && <HomeBelowContent>
            {(pending || arriving) && <HomeCardGridSkeleton count={3} leaving={!pending} />}
            {pending ? null : contentMode === 'default' ? (recommendations ? grid : null) : contentMode === 'page' ? (
              homeCards.contentPage ? PreloadedDocument ? <PreloadedDocument key={homeCards.contentPage.id} page={homeCards.contentPage} />
                : <Suspense fallback={<LoadingNote label="Loading Home content…" />}>
                  <ChatHomeDocument key={homeCards.contentPage.id} page={homeCards.contentPage} />
                </Suspense> : <p role="status">Your Home page is unavailable. Ask the agent to choose another page or restore the default Home.</p>
            ) : null}
          </HomeBelowContent>}</AnimatePresence>
        </div>
      </div>
    </div>
  );
}
