/**
 * Settings asks for a chat with words waiting in its composer (Delegation's
 * "with agent"): the shell owns Settings and the panes, so TerminalShell
 * answers. It opens the chat, or starts one in the active workspace, adds the
 * words on a line of their own and closes Settings.
 */
const CHAT_DRAFT_EVENT = 'michi:chat-draft';

export interface ChatDraftRequest {
  text: string;
  /** A chat of the active workspace; absent to start a new one there. */
  nodeId?: string | null;
}

export function requestChatDraft(request: ChatDraftRequest): void {
  window.dispatchEvent(new CustomEvent<ChatDraftRequest>(CHAT_DRAFT_EVENT, { detail: request }));
}

export function onChatDraftRequest(handler: (request: ChatDraftRequest) => void): () => void {
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<ChatDraftRequest>).detail;
    if (detail?.text) handler(detail);
  };
  window.addEventListener(CHAT_DRAFT_EVENT, listener);
  return () => window.removeEventListener(CHAT_DRAFT_EVENT, listener);
}

/**
 * Settings asks Michi to do something in its own conversation (Code reviews ›
 * Rules where the background model cannot turn a sentence into a rule, Kiro
 * or Crew): TerminalShell closes Settings and opens the Michi panel, which
 * sends the words as the user's message (openCompanionPanel's send).
 */
const MICHI_SEND_EVENT = 'michi:michi-send';

export function requestMichiSend(text: string): void {
  window.dispatchEvent(new CustomEvent<string>(MICHI_SEND_EVENT, { detail: text }));
}

export function onMichiSendRequest(handler: (text: string) => void): () => void {
  const listener = (event: Event) => {
    const text = (event as CustomEvent<string>).detail;
    if (typeof text === 'string' && text.trim()) handler(text);
  };
  window.addEventListener(MICHI_SEND_EVENT, listener);
  return () => window.removeEventListener(MICHI_SEND_EVENT, listener);
}
