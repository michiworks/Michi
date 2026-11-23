import { randomUUID } from "node:crypto";
import { chatBlocksFallbackText, checkChatBlocks, isChatInteractiveBlockType, type ChatStreamPayloads } from "michi-shared";

export type ShowBlocksResult =
    | { ok: true; payload: ChatStreamPayloads["blocks"]; text: string }
    | { ok: false; error: string };

/**
 * The turn a show_blocks call runs in: `session` is an object that lives as
 * long as the agent's session (its MCP slot, Pi's tool options), and
 * `turnId` is absent outside a chat turn.
 */
export interface ShowBlocksTurn {
    session: object;
    turnId?: string | null;
}

/**
 * Each session's latest turn whose reply shows a block to answer. A later
 * call in that turn may not show another (checkChatBlocks' replyAsks): two
 * calls, parallel ones too, would put two cards to answer in one reply, and
 * answering one would close the other. The check and the record run in one
 * synchronous step, so of two parallel calls the second is refused.
 */
const askingTurns = new WeakMap<object, string>();

/**
 * A show_blocks call as the reply's `blocks` event, or why not. Each block
 * gets an id of its own here, once, so a live window, a replay and a reload
 * name it the same (submissions are kept by it); the fallback text is built
 * here too, for windows that do not draw blocks. `text` is what the agent is
 * told.
 */
export function prepareShowBlocks(args: { blocks?: unknown; title?: unknown }, turn?: ShowBlocksTurn): ShowBlocksResult {
    const replyAsks = turn?.turnId ? askingTurns.get(turn.session) === turn.turnId : false;
    const checked = checkChatBlocks(args, { replyAsks });
    if (!checked.ok) return { ok: false, error: `show_blocks failed: ${checked.problem}` };
    const blocks = checked.blocks.map((block) => ({ ...block, id: `cb-${randomUUID()}` }));
    const fallbackText = chatBlocksFallbackText(blocks, checked.title);
    const answered = blocks.some((block) => isChatInteractiveBlockType(block.type));
    if (answered && turn?.turnId) askingTurns.set(turn.session, turn.turnId);
    const count = `${blocks.length} block${blocks.length === 1 ? "" : "s"}`;
    return {
        ok: true,
        payload: { blocks, ...(checked.title ? { title: checked.title } : {}), fallbackText },
        text: answered
            ? `Showed ${count} to the user. Their answer arrives as their next message; end your turn and wait for it.`
            : `Showed ${count} to the user.`,
    };
}
