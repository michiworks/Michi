import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useChatStore, useChatNodesSnapshot, useChatNode, chatLabel } from '../../../state/chatStore';
import { liveDigestSources, parseDigestStructure, staleSources, visibleDigestMarkdown } from '../../../state/digest';
import { findTreeIdForNode, descendants } from '../../../state/tree';
import { threadDisplayTitle } from '../../../state/displayTitle';
import { nodeMessageCount } from '../../../state/nodeMessageCount';
import { clearRequestedDigest, useRequestedDigest } from '../../../state/digestFocus';
import MarkdownContent from '../../MarkdownContent';
import { TERM_PROSE_CLASS } from '../../markdownProse';
import DigestGenerationStatus from '../DigestGenerationStatus';
import { DisclosureChevron, Dot, Tag } from '../primitives';
import type { PageId } from '../../../state/commands';
import ManageComposer from '../manage/ManageComposer';
import { Button } from '../../ui/controls';
import { exportPanelEvent } from '../../../state/appEvents';
import { isImeComposing } from '../../../lib/ime';
import { smoothScrollBehavior } from '../../../hooks/useReducedMotion';
import { formatDigestAge } from '../content/michiFormat';
import { kbd } from '../../../lib/platform';

/** Wash behind the outline's current item. Accent, like every other "current"
 *  marker and the page's buttons — this page carries no digest-hued chrome. */
const OUTLINE_ACTIVE_FILL = 'color-mix(in srgb, var(--term-accent) 8%, transparent)';

export default function TerminalDigest({
  onNav,
}: {
  onNav: (p: PageId) => void;
}) {
  const {
    activeProject,
    createDigest,
    refreshDigest,
    setDigestPrompt,
    markDigestViewed,
    revealNode,
    createChildChat,
  } = useChatStore();
  const nodesSnapshot = useChatNodesSnapshot();
  // A pane opened while this page is up stays out of sight: go to the Dashboard.
  const openSource = (nodeId: string) => {
    if (revealNode(nodeId, { workspaceId: activeProject?.id })) onNav('dashboard');
  };

  const [requestedDigestId, setRequestedDigestId] = useState<string | null>(null);
  const [createPrompt, setCreatePrompt] = useState('');
  const [creating, setCreating] = useState(false);
  const [promptOpen, setPromptOpen] = useState(false);

  const activeTree = activeProject?.trees.find((tree) => tree.id === activeProject.activeTreeId) ?? null;
  const threadState = useMemo(() => {
    if (!activeProject || !activeTree) return null;
    const isAliveChat = (id: string) => {
      const node = nodesSnapshot[id];
      return !!node && node.kind === 'chat' && !node.deletedAt;
    };
    if (!isAliveChat(activeTree.rootNodeId)) return null;

    const chatIds = [
      activeTree.rootNodeId,
      ...descendants(activeTree.rootNodeId, activeProject.edges, (id) => {
        const node = nodesSnapshot[id];
        return !!node && !node.deletedAt;
      }),
    ].filter(isAliveChat);

    let digestId: string | null = null;
    let digestScore = -1;
    for (const id of activeProject.chatIds) {
      const node = nodesSnapshot[id];
      if (!node || node.kind !== 'digest' || node.deletedAt || !node.digest) continue;
      const belongsToActiveThread = node.digest.sources.some(
        (sourceId) => findTreeIdForNode(sourceId, activeProject) === activeTree.id,
      );
      if (!belongsToActiveThread) continue;
      const score = node.digest.generatedAt || 0;
      if (score >= digestScore) {
        digestId = id;
        digestScore = score;
      }
    }

    return {
      chatIds,
      digestId,
      messageCount: chatIds.reduce((sum, id) => {
        const node = nodesSnapshot[id];
        return sum + (node ? nodeMessageCount(node) : 0);
      }, 0),
    };
  }, [activeProject, activeTree, nodesSnapshot]);

  const focusedDigestId = requestedDigestId ?? threadState?.digestId ?? null;
  const focusedDigestNode = useChatNode(focusedDigestId ?? '');

  // A thread switch must immediately move the page to that thread's digest,
  // even if the user was watching a freshly-created digest in the prior one.
  useEffect(() => {
    setRequestedDigestId(null);
    setCreatePrompt('');
    setCreating(false);
  }, [activeProject?.id, activeProject?.activeTreeId]);
  // Declared after the reset above, so on mount the picked digest wins.
  const pickedDigestId = useRequestedDigest();
  useEffect(() => {
    if (!pickedDigestId) return;
    setRequestedDigestId(pickedDigestId);
    clearRequestedDigest();
  }, [pickedDigestId]);

  // Clear unread state once the user has the detail view open and the digest
  // has finished generating. We wait for `idle` so a streaming digest the user
  // happens to be staring at still surfaces as unread until it finalizes.
  useEffect(() => {
    if (!focusedDigestId) return;
    const node = focusedDigestNode;
    if (!node || node.kind !== 'digest' || !node.digest) return;
    if (node.digest.status !== 'idle') return;
    if (node.digest.generatedAt <= node.digest.viewedAt) return;
    markDigestViewed(focusedDigestId);
  }, [focusedDigestId, focusedDigestNode, markDigestViewed]);

  // Detail view's digest source-of-truth. Prefer the reactive useChatNode
  // subscription so streaming updates land without re-navigation.
  const digestNode =
    focusedDigestNode?.kind === 'digest' && focusedDigestNode.digest
      ? focusedDigestNode
      : null;

  const savedContent = digestNode?.digest?.content;
  const content = useMemo(
    () => (savedContent !== undefined ? visibleDigestMarkdown(savedContent) : undefined),
    [savedContent],
  );
  const parsed = useMemo(
    () => (content !== undefined ? parseDigestStructure(content) : null),
    [content],
  );
  const stale = useMemo(
    () => (digestNode ? staleSources(digestNode.digest!, nodesSnapshot) : []),
    [digestNode, nodesSnapshot],
  );

  // --- Scroll-tracking for OUTLINE ---
  const pageRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [activeOutlineIdx, setActiveOutlineIdx] = useState<number>(-1); // -1 = tldr, 0+ = section index

  const handleContentScroll = useCallback(() => {
    const container = scrollRef.current;
    if (!container) return;
    const sectionEls = container.querySelectorAll<HTMLElement>('[data-digest-section]');
    const tldrEl = container.querySelector<HTMLElement>('[data-digest-tldr]');
    // On narrow screens the entire page scrolls; desktop scrolls the content.
    const viewport = container.scrollHeight > container.clientHeight ? container : pageRef.current ?? container;
    const viewportTop = viewport.getBoundingClientRect().top;
    const offset = 80; // threshold from top

    let active = -1; // default to TL;DR
    sectionEls.forEach((el, i) => {
      if (el.getBoundingClientRect().top - viewportTop <= offset) {
        active = i;
      }
    });
    // If TL;DR is still mostly visible
    if (tldrEl && tldrEl.getBoundingClientRect().bottom - viewportTop > offset) {
      active = -1;
    }
    setActiveOutlineIdx(active);
  }, []);

  useEffect(() => {
    handleContentScroll();
  }, [handleContentScroll, parsed]);

  const scrollToSection = useCallback((idx: number) => {
    const container = scrollRef.current;
    if (!container) return;
    if (idx === -1) {
      const el = container.querySelector<HTMLElement>('[data-digest-tldr]');
      if (el) el.scrollIntoView({ behavior: smoothScrollBehavior(), block: 'start' });
    } else {
      const els = container.querySelectorAll<HTMLElement>('[data-digest-section]');
      if (els[idx]) els[idx].scrollIntoView({ behavior: smoothScrollBehavior(), block: 'start' });
    }
  }, []);

  // Live source list for the SOURCES rail; see liveDigestSources.
  const liveSources = useMemo(() => {
    if (!digestNode || !activeProject) return digestNode?.digest?.sources ?? [];
    return liveDigestSources(digestNode.digest!, activeProject, nodesSnapshot);
  }, [digestNode, activeProject, nodesSnapshot]);

  const createCurrentDigest = async () => {
    if (!activeProject || !threadState || creating || threadState.chatIds.length === 0) return;
    setCreating(true);
    try {
      const nodeId = await createDigest(
        activeProject.id,
        threadState.chatIds,
        createPrompt.trim() || undefined,
      );
      setRequestedDigestId(nodeId);
    } finally {
      setCreating(false);
    }
  };

  if (!activeProject) {
    return (
      <div
        style={{
          flex: 1,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: 'var(--term-muted)',
          fontSize: 'var(--fs-lg)',
        }}
      >
        No workspace
      </div>
    );
  }

  if (!activeTree || !threadState) {
    return (
      <div
        style={{
          flex: 1,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: 'var(--term-muted)',
          fontSize: 'var(--fs-lg)',
        }}
      >
        — no active thread —
      </div>
    );
  }

  if (!digestNode) {
    const threadTitle = threadDisplayTitle(activeTree, nodesSnapshot[activeTree.rootNodeId], 'Untitled thread');
    return (
      <div
        style={{
          flex: 1,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 28,
          background: 'var(--term-page-bg, var(--term-bg))',
          backgroundImage: `
            radial-gradient(ellipse 70% 50% at 10% 0%, color-mix(in srgb, var(--term-accent) 3%, transparent), transparent),
            radial-gradient(ellipse 50% 60% at 95% 90%, color-mix(in srgb, var(--term-mauve) 2%, transparent), transparent)
          `,
        }}
      >
        <div
          style={{
            width: 'min(640px, 100%)',
            border: '1px solid var(--term-line)',
            background: 'var(--term-surface)',
          }}
        >
          <div
          style={{
            padding: '24px 26px 18px',
            borderBottom: '1px solid var(--term-line)',
          }}
        >
            <div style={{ marginBottom: 10 }}>
              <span style={{
                fontFamily: 'var(--font-mono, ui-monospace, monospace)',
                fontSize: 'var(--fs-sm)',
                letterSpacing: 'var(--ls-caps-wide)',
                color: 'var(--term-muted)',
                textTransform: 'uppercase',
              }}>
                THREAD DIGEST
              </span>
            </div>
            <div style={{ color: 'var(--term-fg)', fontSize: 'var(--fs-4xl)', fontWeight: 700, marginBottom: 8 }}>
              Create this thread&rsquo;s digest
            </div>
            <div style={{ color: 'var(--term-mid)', fontSize: 'var(--fs-lg)', lineHeight: 1.6 }}>
              Summarize <strong style={{ color: 'var(--term-fg)' }}>{threadTitle}</strong> into one living digest.
              It will cover {threadState.chatIds.length} chat{threadState.chatIds.length === 1 ? '' : 's'} and update from this thread only.
            </div>
            <div style={{ marginTop: 10, display: 'flex', gap: 10, fontFamily: 'var(--font-mono, ui-monospace, monospace)', color: 'var(--term-muted)', fontSize: 'var(--fs-sm)' }}>
              <span style={{ padding: '2px 8px', background: 'var(--term-alt)', border: '1px solid var(--term-line)' }}>{threadState.messageCount} messages</span>
              <span style={{ padding: '2px 8px', background: 'var(--term-alt)', border: '1px solid var(--term-line)' }}>{threadState.chatIds.length} source{threadState.chatIds.length === 1 ? '' : 's'}</span>
            </div>
          </div>

          <div style={{ padding: '18px 20px 20px' }}>
            <label
              htmlFor="thread-digest-guidance"
              style={{
                display: 'block',
                marginBottom: 8,
                color: 'var(--term-muted)',
                fontFamily: 'var(--font-mono, ui-monospace, monospace)',
                fontSize: 'var(--fs-xs)',
                letterSpacing: 'var(--ls-caps-wide)',
              }}
            >
              OPTIONAL GUIDANCE
            </label>
            <div
              className="t-field-frame"
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 10,
                border: '1px solid var(--term-line)',
                // The palette's own well, like the custom-prompt field in the
                // detail view — not a fixed pale fill, which turned into a
                // grey slab with an unreadable placeholder on dark palettes.
                background: 'var(--term-bg)',
                borderRadius: 'var(--ui-radius-sm)',
                padding: '12px 14px',
                minHeight: 88,
              }}
            >
              {/* The prompt glyph is the accent's, as in the composer. */}
              <span aria-hidden style={{ color: 'var(--term-accent)', fontSize: 'var(--fs-lg)', paddingTop: 2 }}>›_</span>
              <textarea
                id="thread-digest-guidance"
                aria-label="Digest guidance (optional)"
                value={createPrompt}
                onChange={(event) => setCreatePrompt(event.target.value)}
                onKeyDown={(event) => {
                  if (isImeComposing(event)) return;
                  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    void createCurrentDigest();
                  }
                }}
                placeholder="e.g. Focus on decisions, unresolved questions, and next steps…"
                rows={4}
                autoFocus
                style={{
                  flex: 1,
                  minWidth: 0,
                  border: 'none',
                  resize: 'vertical',
                  background: 'transparent',
                  color: 'var(--term-fg)',
                  fontFamily: 'var(--ui-font)',
                  fontSize: 'var(--fs-xl)',
                  lineHeight: 1.55,
                  padding: 0,
                }}
              />
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 12 }}>
              <span style={{ color: 'var(--term-muted)', fontSize: 'var(--fs-sm)', fontFamily: 'var(--font-mono, ui-monospace, monospace)' }}>{kbd('mod', 'enter')} to create</span>
              <Button
                variant="primary"
                onClick={() => void createCurrentDigest()}
                disabled={creating}
                style={{ padding: '7px 14px' }}
              >
                {creating ? 'creating…' : 'Create digest'}
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const d = digestNode.digest!;
  const title = digestNode.title || 'Thread digest';

  return (
    <div ref={pageRef} onScrollCapture={handleContentScroll} className="min-w-0 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden" style={{
      flex: 1,
      display: 'flex',
      minHeight: 0,
      background: 'var(--term-page-bg, var(--term-bg))',
      // Both washes are the palette's accent — Bone's emerald and rust used to
      // be written in as fixed colours, whatever the palette.
      backgroundImage: `
        radial-gradient(ellipse 70% 50% at 10% 0%, color-mix(in srgb, var(--term-accent) 4%, transparent), transparent),
        radial-gradient(ellipse 50% 60% at 95% 90%, color-mix(in srgb, var(--term-accent) 3%, transparent), transparent)
      `,
    }}>
      <div className="flex min-w-0 shrink-0 flex-col gap-4 px-5 py-[18px] lg:min-h-0 lg:flex-1 lg:shrink">
      {/* Content card — scrolls on its own on wide screens */}
      <div ref={scrollRef} className="term-scrollbar min-w-0 lg:min-h-0 lg:flex-1 lg:overflow-y-auto" style={{ background: 'var(--term-surface)', border: '1px solid var(--term-line)' }}>
        <div
          style={{
            padding: '20px 28px 16px',
            borderBottom: '1px solid var(--term-line)',
            WebkitAppRegion: 'drag',
          } as React.CSSProperties}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
            <span
              style={{
                fontFamily: 'var(--font-mono, ui-monospace, monospace)',
                fontSize: 'var(--fs-sm)',
                letterSpacing: 'var(--ls-caps-wide)',
                color: 'var(--term-muted)',
                textTransform: 'uppercase',
              }}
            >
              THREAD DIGEST · {activeTree?.name?.trim() || 'thread'}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span
              style={{
                fontFamily: 'var(--ui-font)',
                fontSize: 'var(--fs-4xl)',
                fontWeight: 700,
                color: 'var(--term-fg)',
                letterSpacing: 'var(--ls-tight)',
              }}
            >
              {title}
            </span>
            {stale.length > 0 && <Tag color="var(--term-waiting-text)">{stale.length} stale</Tag>}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18, fontSize: 'var(--fs-sm)', color: 'var(--term-muted)' }}>
            <span><span style={{ color: 'var(--term-mid)' }}>scope</span> thread</span>
            <span>
              <span style={{ color: 'var(--term-mid)' }}>sources</span> {liveSources.length} chat
              {liveSources.length === 1 ? '' : 's'}
            </span>
            <span>
              <span style={{ color: 'var(--term-mid)' }}>updated</span>{' '}
              {d.status === 'streaming'
                ? 'streaming…'
                : formatDigestAge(d.generatedAt)}
            </span>
            <span><span style={{ color: 'var(--term-mid)' }}>tokens</span> —</span>
          </div>

          {/* Custom prompt editor — inside header area */}
          <div style={{ marginTop: 10, WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
            <button
              type="button"
              onClick={() => setPromptOpen((v) => !v)}
              aria-expanded={promptOpen}
              aria-controls={`digest-custom-prompt-${digestNode.nodeId}`}
              style={{
                padding: '6px 0',
                border: 'none',
                background: 'transparent',
                fontFamily: 'var(--ui-font)',
                fontSize: 'var(--fs-xs)',
                color: 'var(--term-muted)',
                cursor: 'pointer',
                letterSpacing: 0,
                display: 'flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <DisclosureChevron open={promptOpen} /> CUSTOM PROMPT
              {d.customPrompt && !promptOpen && (
                <span aria-hidden style={{ color: 'var(--term-accent)', fontSize: 'var(--fs-2xs)' }}>●</span>
              )}
            </button>
            {promptOpen && (
              <div id={`digest-custom-prompt-${digestNode.nodeId}`} style={{ paddingBottom: 6 }}>
                <textarea
                  aria-label="Custom digest prompt"
                  value={d.customPrompt || ''}
                  onChange={(e) => setDigestPrompt(digestNode.nodeId, e.target.value)}
                  placeholder="e.g. Focus on architecture decisions, summarize in Chinese…"
                  rows={3}
                  style={{
                    width: '100%',
                    background: 'var(--term-bg)',
                    color: 'var(--term-fg)',
                    border: '1px solid var(--term-line)',
                    borderRadius: 'var(--ui-radius-sm)',
                    padding: '6px 8px',
                    fontSize: 'var(--fs-md)',
                    fontFamily: 'var(--ui-font)',
                    resize: 'vertical',
                    boxSizing: 'border-box',
                  }}
                />
                <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--term-muted)', marginTop: 4 }}>
                  Applied on next rebuild
                </div>
              </div>
            )}
          </div>
        </div>

        {d.status !== 'idle' && (
          <div style={{ padding: '6px 28px' }}>
            <DigestGenerationStatus key={digestNode.nodeId} digest={d} />
          </div>
        )}

        {parsed?.tldr && (
          <div
            data-digest-tldr
            style={{
              padding: '18px 28px',
              borderBottom: '1px solid var(--term-line)',
            }}
          >
            <div
              style={{
                fontFamily: 'var(--font-mono, ui-monospace, monospace)',
                fontSize: 'var(--fs-xs)',
                color: 'var(--term-muted)',
                letterSpacing: 'var(--ls-caps-wide)',
                marginBottom: 6,
                textTransform: 'uppercase',
              }}
            >
              TL;DR
            </div>
            <div
              style={{
                fontFamily: 'var(--ui-font)',
                fontSize: 'var(--fs-xl)',
                color: 'var(--term-fg)',
                lineHeight: 1.6,
              }}
            >
              <MarkdownContent text={parsed.tldr} className={TERM_PROSE_CLASS} />
            </div>
          </div>
        )}

        {parsed && parsed.sections.length > 0 ? (
          <div style={{ padding: '18px 28px 24px' }}>
            {parsed.sections.map((s, i) => {
              const isStale = s.sourceId ? stale.includes(s.sourceId) : false;
              return (
                <div
                  key={i}
                  data-digest-section
                  style={{
                    padding: '14px 0',
                    ...(i > 0 ? { borderTop: '1px solid var(--term-line)' } : {}),
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
                    {/* Number and title share a baseline; the tag and the buttons centre. */}
                    <span style={{
                      alignSelf: 'baseline',
                      fontFamily: 'var(--font-mono, ui-monospace, monospace)',
                      fontSize: 'var(--fs-4xl)',
                      fontWeight: 500,
                      color: 'var(--term-faint)',
                      lineHeight: 1,
                      minWidth: 28,
                    }}>
                      {String(i + 1).padStart(2, '0')}
                    </span>
                    <span
                      style={{
                        alignSelf: 'baseline',
                        fontFamily: 'var(--ui-font)',
                        fontSize: 'var(--fs-3xl)',
                        fontWeight: 600,
                        color: 'var(--term-fg)',
                      }}
                    >
                      {s.title}
                    </span>
                    {isStale && <Tag color="var(--term-waiting-text)">stale — source changed</Tag>}
                    <div style={{ flex: 1 }} />
                    {s.sourceId && (
                      <button
                        type="button"
                        className="t-hover-accent"
                        onClick={() => openSource(s.sourceId!)}
                        style={{
                          fontSize: 'var(--fs-sm)',
                          fontFamily: 'var(--ui-font)',
                          background: 'none',
                          border: 0,
                          padding: 0,
                          cursor: 'pointer',
                        }}
                      >
                        source
                      </button>
                    )}
                  </div>
                  <div
                    style={{
                      fontFamily: 'var(--ui-font)',
                      fontSize: 'var(--fs-lg)',
                      color: 'var(--term-mid)',
                      lineHeight: 1.75,
                      marginTop: 8,
                    }}
                  >
                    <MarkdownContent text={s.body} className={TERM_PROSE_CLASS} />
                  </div>
                </div>
              );
            })}
          </div>
        ) : !parsed?.tldr && !parsed?.openThreads.length ? (
          <div
            style={{
              padding: '18px 28px 24px',
              fontFamily: 'var(--ui-font)',
              fontSize: 'var(--fs-lg)',
              color: 'var(--term-mid)',
              lineHeight: 1.65,
            }}
          >
            {content ? (
              <MarkdownContent text={content} className={TERM_PROSE_CLASS} />
            ) : d.status === 'idle' ? (
              <span>— digest is empty —</span>
            ) : null}
          </div>
        ) : null}

        {parsed && parsed.openThreads.length > 0 && (
          <div style={{ padding: '0 28px 28px' }}>
            <div
              style={{
                fontFamily: 'var(--font-mono, ui-monospace, monospace)',
                fontSize: 'var(--fs-xs)',
                color: 'var(--term-muted)',
                letterSpacing: 'var(--ls-caps-wide)',
                marginBottom: 8,
                textTransform: 'uppercase',
              }}
            >
              OPEN THREADS
            </div>
            <div
              style={{
                border: '1px solid var(--term-line)',
                background: 'var(--term-surface)',
              }}
            >
              {parsed.openThreads.map((q, i) => (
                <div
                  key={i}
                  style={{
                    padding: '10px 14px',
                    borderBottom:
                      i < parsed.openThreads.length - 1
                        ? '1px solid var(--term-line)'
                        : 'none',
                    display: 'flex',
                    gap: 10,
                    alignItems: 'flex-start',
                  }}
                >
                  <span
                    style={{
                      color: 'var(--term-accent)',
                      fontFamily: 'var(--ui-font)',
                      fontSize: 'var(--fs-sm)',
                    }}
                  >
                    ?
                  </span>
                  <span
                    style={{
                      fontFamily: 'var(--ui-font)',
                      fontSize: 'var(--fs-lg)',
                      color: 'var(--term-fg)',
                      flex: 1,
                    }}
                  >
                    {q}
                  </span>
                  <button
                    type="button"
                    onClick={() => void createChildChat(digestNode.nodeId, q).then(() => onNav('dashboard')).catch(() => {})}
                    style={{
                      fontSize: 'var(--fs-xs)',
                      color: 'var(--term-mauve)',
                      cursor: 'pointer',
                      fontFamily: 'var(--ui-font)',
                    }}
                  >
                    <span aria-hidden="true">⧉</span> explore
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

      </div>{/* end content card */}

      {/* Pane Composer — separate raised card */}
      {!activeProject.archivedAt && !activeTree.archivedAt && (
        <ManageComposer
          workspaceId={activeProject.id}
          parentNodeId={digestNode.nodeId}
          enableAgentSelect
          onSubmitted={() => onNav('dashboard')}
        />
      )}
      </div>

      <aside
        className="flex w-full shrink-0 flex-col gap-[18px] px-[14px] py-[18px] lg:sticky lg:top-0 lg:max-h-full lg:w-[280px] lg:self-start lg:overflow-y-auto"
      >
        {/* OUTLINE card */}
        <div
          style={{
            background: 'var(--term-surface)',
            border: '1px solid var(--term-line)',
          }}
        >
          <div
            style={{
              padding: '12px 14px',
              borderBottom: '1px solid var(--term-line)',
              fontFamily: 'var(--font-mono, ui-monospace, monospace)',
              fontSize: 'var(--fs-xs)',
              color: 'var(--term-muted)',
              letterSpacing: 'var(--ls-caps-wide)',
              textTransform: 'uppercase',
            }}
          >
            OUTLINE
          </div>
          <div style={{ padding: '6px 0' }}>
            {/* TL;DR item */}
            {parsed?.tldr && (
              <button
                type="button"
                className="t-row-focus"
                aria-current={activeOutlineIdx === -1 ? 'true' : undefined}
                onClick={() => scrollToSection(-1)}
                style={{
                  width: '100%',
                  textAlign: 'left',
                  padding: '7px 14px',
                  fontSize: 'var(--fs-md)',
                  color: 'var(--term-fg)',
                  fontFamily: 'var(--font-mono, ui-monospace, monospace)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  cursor: 'pointer',
                  background: activeOutlineIdx === -1 ? OUTLINE_ACTIVE_FILL : 'transparent',
                  borderLeft: activeOutlineIdx === -1 ? '2px solid var(--term-accent)' : '2px solid transparent',
                  transition: 'background var(--t-soft), border-color var(--t-soft)',
                }}
              >
                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--term-muted)' }}>tl;dr</span>
                <span style={{ fontFamily: 'var(--ui-font)', fontWeight: 500 }}>Summary</span>
              </button>
            )}
            {/* Section items */}
            {parsed?.sections.map((s, i) => (
              <button
                type="button"
                key={i}
                className="t-row-focus"
                aria-current={activeOutlineIdx === i ? 'true' : undefined}
                onClick={() => scrollToSection(i)}
                style={{
                  width: '100%',
                  textAlign: 'left',
                  padding: '7px 14px 7px 18px',
                  fontSize: 'var(--fs-md)',
                  color: activeOutlineIdx === i ? 'var(--term-fg)' : 'var(--term-mid)',
                  fontFamily: 'var(--ui-font)',
                  display: 'flex',
                  alignItems: 'baseline',
                  gap: 8,
                  cursor: 'pointer',
                  background: activeOutlineIdx === i ? OUTLINE_ACTIVE_FILL : 'transparent',
                  borderLeft: activeOutlineIdx === i ? '2px solid var(--term-accent)' : '2px solid transparent',
                  transition: 'background var(--t-soft), border-color var(--t-soft), color var(--t-soft)',
                }}
              >
                <span style={{ fontFamily: 'var(--font-mono, ui-monospace, monospace)', fontSize: 'var(--fs-xs)', color: 'var(--term-muted)', minWidth: 16 }}>
                  {String(i + 1).padStart(2, '0')}
                </span>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {s.title}
                </span>
              </button>
            ))}
          </div>
        </div>

        {/* SOURCES card */}
        <div
          style={{
            background: 'var(--term-surface)',
            border: '1px solid var(--term-line)',
          }}
        >
          <div
            style={{
              padding: '12px 14px',
              borderBottom: '1px solid var(--term-line)',
              fontFamily: 'var(--font-mono, ui-monospace, monospace)',
              fontSize: 'var(--fs-xs)',
              color: 'var(--term-muted)',
              letterSpacing: 'var(--ls-caps-wide)',
              textTransform: 'uppercase',
            }}
          >
            SOURCES · {liveSources.length}
          </div>
          <div className="term-scrollbar" style={{ maxHeight: 200, overflowY: 'auto' }}>
            {liveSources.map((id) => {
              const n = nodesSnapshot[id];
              const isStale = stale.includes(id);
              const isNew = !d.sources.includes(id);
              if (!n) {
                return (
                  <div
                    key={id}
                    style={{
                      padding: '10px 14px',
                      borderBottom: '1px solid var(--term-line)',
                      fontSize: 'var(--fs-sm)',
                      color: 'var(--term-muted)',
                    }}
                  >
                    {id} · deleted
                  </div>
                );
              }
              return (
                <button
                  type="button"
                  key={id}
                  className="t-row-focus"
                  onClick={() => openSource(id)}
                  style={{
                    width: '100%',
                    textAlign: 'left',
                    padding: '10px 14px',
                    borderBottom: '1px solid var(--term-line)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    cursor: 'pointer',
                  }}
                >
                  <Dot
                    color={
                      isNew
                        ? 'var(--term-accent)'
                        : isStale
                          ? 'var(--term-select)'
                          // In sync is the quiet state: only new / stale
                          // sources get a colour.
                          : 'var(--term-muted)'
                    }
                    size={5}
                  />
                  <span style={{ display: 'block', flex: 1, minWidth: 0 }}>
                    <span
                      style={{
                        display: 'block',
                        fontSize: 'var(--fs-sm)',
                        color: 'var(--term-fg)',
                        fontFamily: 'var(--ui-font)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {n.title || chatLabel(n) || id}
                    </span>
                    <span style={{ display: 'block', fontSize: 'var(--fs-xs)', color: 'var(--term-muted)', fontFamily: 'var(--font-mono, ui-monospace, monospace)' }}>
                      {nodeMessageCount(n)} msgs · in sync
                    </span>
                  </span>
                  {isNew ? (
                    <Tag color="var(--term-accent-text)">new</Tag>
                  ) : isStale ? (
                    <Tag color="var(--term-waiting-text)">stale</Tag>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>

        {/* DIGEST operations card */}
        <div
          style={{
            background: 'var(--term-surface)',
            border: '1px solid var(--term-line)',
            padding: '14px',
          }}
        >
          <div
            style={{
              padding: '0 0 10px',
              fontFamily: 'var(--font-mono, ui-monospace, monospace)',
              fontSize: 'var(--fs-xs)',
              color: 'var(--term-muted)',
              letterSpacing: 'var(--ls-caps-wide)',
              textTransform: 'uppercase',
            }}
          >
            DIGEST
          </div>
          <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--term-muted)', marginBottom: 12, fontFamily: 'var(--font-mono, ui-monospace, monospace)' }}>
            scope thread · updated {d.status === 'streaming' ? 'streaming…' : formatDigestAge(d.generatedAt)}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button
              variant="primary"
              onClick={() => void refreshDigest(digestNode.nodeId)}
              disabled={d.status === 'streaming'}
              style={{ flex: 1, padding: '7px 12px' }}
            >
              ↻ Rebuild
            </Button>
            <Button
              onClick={() =>
                exportPanelEvent.dispatch({ digestNodeId: digestNode.nodeId })
              }
              style={{ flex: 1, padding: '7px 12px' }}
            >
              ↓ Export
            </Button>
          </div>
        </div>
      </aside>
    </div>
  );
}
