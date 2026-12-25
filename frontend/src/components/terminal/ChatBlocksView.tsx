import React, { Component, createContext, memo, useContext, useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { isChatInteractiveBlockType, type BlockSubmissionHost, type MichiPageBlock } from 'michi-shared';
import type { AssistantBlock } from '../../state/chatTypes';
import { useBlockSubmissions, type BlockSubmissions } from '../../state/pages/useBlockSubmissions';
import { DUR, EASE } from '../../motion/tokens';
import './WorkRow.css';
import { MichiBlock } from './content/page/MichiBlock';
import { asRichBlock, UnknownBlock } from './content/page/richBlock';
import { list, str } from './content/page/michiPageModel';
import type { MichiBlockCtx } from './content/page/blockTypes';
import type { ChatBlockFollowUps } from './chatBlocks/chatBlockFollowUps';
import type { ChatBlockSend, ChatCardHost } from './chatBlocks/useChatBlockAnswer';
import { ChatFormCard } from './chatBlocks/ChatFormCard';
import { ChatChoiceCard } from './chatBlocks/ChatChoiceCard';
import { ChatActionsCard } from './chatBlocks/ChatActionsCard';
import { ChatStats } from './chatBlocks/ChatStats';
import './ChatBlocksView.css';
import './chatBlocks/displayBlocks.css';

/**
 * What a chat pane gives the blocks its replies show (show_blocks): where an
 * answer goes, where the thread's block submissions live, and what followed
 * each reply. TPane provides it around its transcript; without it, or with
 * no `send` (a read-only or archived thread), the cards are previews that
 * record nothing.
 */
export interface ChatBlocksHost {
  nodeId: string;
  /** The thread's workspace and the backend it is on; without them submissions are neither shown nor stored. */
  workspaceId?: string;
  connectionId?: string;
  /**
   * Sends `text` as the user's message in this thread, through the pane's
   * own send path (queued while the thread answers), marked as the answer
   * to `answer`'s block so the transcript draws it as one line. False when it
   * did not go; `onRejected` when the thread refused it after taking it
   * (ChatBlockSend).
   */
  send?: ChatBlockSend;
  /** What followed each reply in the transcript (chatBlockFollowUps): a card whose reply the person wrote after was answered in the chat. */
  followUps?: ChatBlockFollowUps;
}

export const ChatBlocksHostContext = createContext<ChatBlocksHost | null>(null);

type ShownBlocks = Extract<AssistantBlock, { kind: 'blocks' }>;

const isBlock = (value: unknown): value is MichiPageBlock =>
  !!value && typeof value === 'object' && !Array.isArray(value) && typeof (value as { type?: unknown }).type === 'string';

type Item =
  | { kind: 'card'; block: MichiPageBlock }
  | { kind: 'stats'; blocks: MichiPageBlock[] }
  | { kind: 'display'; block: MichiPageBlock };

/**
 * Cards one by one: a block a person answers (shared isChatInteractiveBlockType,
 * the list show_blocks and the backend's Waiting on you read too) is a card of
 * its own. Stats that come in a row side by side; every other block by the
 * page's renderer, on a ground of its own (NO_GROUND: those without).
 */
function itemsOf(blocks: readonly MichiPageBlock[]): Item[] {
  const items: Item[] = [];
  for (const block of blocks) {
    const last = items[items.length - 1];
    if (isChatInteractiveBlockType(block.type)) items.push({ kind: 'card', block });
    else if (block.type === 'stat' && last?.kind === 'stats') last.blocks.push(block);
    else if (block.type === 'stat') items.push({ kind: 'stats', blocks: [block] });
    else items.push({ kind: 'display', block });
  }
  return items;
}

/** A card whose drawing throws shows the block's one-line label; the rest of the reply goes on. */
class CardBoundary extends Component<{ block: MichiPageBlock; children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <UnknownBlock block={this.props.block} /> : this.props.children; }
}

/** One interactive block as its chat card, read as the page renderers read it, so a stored answer keeps its key. */
function ChatCard({ block, host }: { block: MichiPageBlock; host: ChatCardHost }) {
  if (block.type === 'choice') {
    const question = str(block.question).trim();
    const options = list(block.options).map(str).filter((option) => option.trim());
    if (!question || options.length === 0) return <UnknownBlock block={block} />;
    return <ChatChoiceCard kind="choice" block={block} question={question} options={options} multi={false}
      preset={typeof block.selected === 'number' ? block.selected : undefined} host={host} />;
  }
  const read = asRichBlock(block, 0);
  if (read?.type === 'form') return <ChatFormCard form={read} host={host} />;
  if (read?.type === 'poll') {
    return <ChatChoiceCard kind="poll" block={read} question={read.question} options={read.options}
      multi={!!read.multi} host={host} />;
  }
  if (read?.type === 'actions') return <ChatActionsCard actions={read} host={host} />;
  return <UnknownBlock block={block} />;
}

/**
 * The block sets a reply has had on screen, by id (ShownBlocks.id): those it
 * held when its body was first drawn, and each set drawn since. The body
 * keeps it (MessageBlock's BlockAssistantBody) and is drawn before a set can
 * come, so a set tells arriving from being drawn again.
 */
export type DrawnBlockSets = Set<string>;

/** The sets `blocks` holds now: none of them is arriving any more. */
export const heldBlockSets = (blocks: readonly AssistantBlock[] | undefined): DrawnBlockSets =>
  new Set((blocks ?? []).flatMap((b) => (b.kind === 'blocks' ? [b.id] : [])));

/**
 * Whether a block set plays its entrance (MO-01): only when it arrives while
 * its reply streams on screen, and once. A set the reply held when it was
 * drawn (a reload, a thread opened while its turn runs, a remount) and one
 * drawn again (the turn's fold) are settled.
 */
function useEnters(id: string, live: boolean, drawn: DrawnBlockSets): boolean {
  const [enters] = useState(() => live && !drawn.has(id));
  useEffect(() => { drawn.add(id); }, [drawn, id]);
  return enters;
}

// Display blocks take the page's renderers at the top level, in the conversation's look: they send nothing, and a reply has no page to save picks to.
const DISPLAY_CTX: MichiBlockCtx = { depth: 0, conversation: true };

/**
 * Display blocks with no ground under them: a chart stands in the reply like
 * its stats, and the rest are a surface of their own (code, a picture, a
 * card that is a link), a line, or hold other blocks.
 */
const NO_GROUND: ReadonlySet<string> = new Set([
  'chart', 'code', 'diff', 'image', 'before-after', 'carousel', 'gallery', 'embed', 'link', 'tags', 'divider',
  'heading', 'markdown', 'text', 'metrics', 'table', 'database', 'columns', 'grid', 'tabs', 'toggle',
]);

/** One show_blocks call: its cards and display blocks in the reply's flow. Its title names the set; the agent's lead-in heads it. */
const ShownBlockSet = memo(function ShownBlockSet({ shown, messageId, nodeId, send, submissions, followUps, live, drawn }: {
  shown: ShownBlocks;
  /** The reply the blocks are in, which an answer names (BlockAnswerSource). */
  messageId?: string;
  /** The thread the reply is in (where a card answered in the chat finds that message). */
  nodeId?: string;
  send: ChatBlocksHost['send'];
  /** Null where the reply has no host to keep submissions under: its cards send unrecorded. */
  submissions: BlockSubmissions | null;
  followUps?: ChatBlockFollowUps;
  live: boolean;
  drawn: DrawnBlockSets;
}) {
  const enters = useEnters(shown.id, live, drawn);
  const items = useMemo(() => itemsOf(shown.blocks.filter(isBlock)), [shown.blocks]);
  const host = useMemo<ChatCardHost>(() => ({
    messageId, nodeId, send, submissions,
    reply: messageId ? followUps?.replies.get(messageId) : undefined,
    streaming: followUps?.streaming ?? false,
  }), [followUps, messageId, nodeId, send, submissions]);
  if (items.length === 0) return null;
  const title = shown.title?.trim();
  return (
    <motion.section
      className="t-chat-blocks"
      data-chat-blocks={shown.id}
      aria-label={title || 'Blocks'}
      initial={enters ? { opacity: 0, y: 6 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: DUR.decay, ease: EASE.out }}
    >
      {items.map((item, index) => {
        if (item.kind === 'stats') return <ChatStats key={index} blocks={item.blocks} />;
        const id = typeof item.block.id === 'string' ? item.block.id : undefined;
        if (item.kind === 'card') {
          return (
            <div key={id ?? index} className="t-chat-blocks__card" data-block-id={id}>
              <CardBoundary block={item.block}><ChatCard block={item.block} host={host} /></CardBoundary>
            </div>
          );
        }
        return (
          <div key={id ?? index} className={NO_GROUND.has(item.block.type) ? 't-chat-blocks__item' : 't-chat-blocks__item chat-ground'} data-block-id={id}>
            <MichiBlock block={item.block} ctx={DISPLAY_CTX} />
          </div>
        );
      })}
    </motion.section>
  );
});

/**
 * A run of `blocks` entries in the reply `messageId`, in order. `live`: the
 * reply is streaming. `drawn`: the reply's record of the sets it has drawn
 * (DrawnBlockSets); without one, the sets this view holds when it is first
 * drawn count as drawn, and only a set added after that enters.
 */
export function ChatBlocksView({ blocks, messageId, live = false, drawn }: {
  blocks: readonly AssistantBlock[];
  messageId?: string;
  live?: boolean;
  drawn?: DrawnBlockSets;
}) {
  const [own] = useState(() => heldBlockSets(blocks));
  const host = useContext(ChatBlocksHostContext);
  const submissionHost = useMemo<BlockSubmissionHost | null>(
    () => (host?.workspaceId && host.connectionId && messageId ? { kind: 'chat', nodeId: host.nodeId, messageId } : null),
    [host?.workspaceId, host?.connectionId, host?.nodeId, messageId],
  );
  const submissions = useBlockSubmissions(host?.connectionId ?? '', host?.workspaceId ?? '', submissionHost);
  return (
    <>
      {blocks.filter((b): b is ShownBlocks => b.kind === 'blocks').map((shown) => (
        <ShownBlockSet key={shown.id} shown={shown} messageId={messageId} nodeId={host?.nodeId} send={host?.send} submissions={submissionHost ? submissions : null}
          followUps={host?.followUps} live={live} drawn={drawn ?? own} />
      ))}
    </>
  );
}
