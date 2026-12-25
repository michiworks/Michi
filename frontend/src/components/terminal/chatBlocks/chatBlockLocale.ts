/**
 * A chat card's own words (its chrome: Send, Skip, Submitted…). They are
 * English like the rest of Michi's UI, whatever language the agent wrote the
 * card in (the owner's decision, 2026-11-18); only what the agent wrote,
 * the title, labels, options and prompt, follows the conversation.
 */
export interface ChatBlockStrings {
  submit: string;
  vote: string;
  skip: string;
  sending: string;
  skipping: string;
  /** Read before the time an answer was submitted at; not drawn. */
  submitted: string;
  skipped: string;
  answeredInChat: string;
  /** The link a card answered by a message in the chat shows; it scrolls to that message. */
  answeredInChatLink: string;
  /** What the waiting mark before a card's title says to assistive tech; the workflow card's chip draws it. */
  needsYou: string;
  /** Said to assistive tech of options several of which can be picked; their square boxes say it on screen. */
  pickAny: string;
  /** On an option the agent marked "(Recommended)". */
  recommended: string;
  /** Under a card shown where it cannot be answered (a preview). */
  cantAnswer: string;
  /** The stored answer did not go out; Send again sends it. */
  sendFailed: string;
  sendAgain: string;
  /** Storing the answer failed, so nothing was sent; the controls stay. */
  saveFailed: string;
  skipFailed: string;
  /** Nothing was stored and the thread would not take the message. */
  sendFailedUnsaved: string;
  /** What a poll or choice card's footer says it sends. */
  sendsPick: string;
  sendsPicks: string;
  /** The sentence a pick sends in the person's name. */
  pickSentence: (question: string, picks: readonly string[]) => string;
  yes: string;
  no: string;
  choose: string;
  /** A select's last entry, which opens a box for the person's own answer. */
  ownEntry: string;
  /** The own answer's box: its name for assistive tech, and what it says while empty. */
  ownLabel: string;
  ownPlaceholder: string;
  /** What a select's own box says while empty: its entry already says Other. */
  ownBoxPlaceholder: string;
  datePlaceholder: string;
  timePlaceholder: string;
  badNumber: string;
  badTime: string;
  /** An actions card's name for assistive tech: it has no title of its own. */
  actions: string;
  /** The transcript line of a message that answered a card. */
  answered: (title: string) => string;
  answeredUntitled: string;
}

export const CHAT_BLOCK_STRINGS: ChatBlockStrings = {
  submit: 'Send',
  vote: 'Vote',
  skip: 'Skip',
  sending: 'Sending…',
  skipping: 'Skipping…',
  submitted: 'Submitted',
  skipped: 'Skipped',
  answeredInChat: 'Answered in chat',
  answeredInChatLink: 'Answered in chat ↓',
  needsYou: 'Needs you',
  pickAny: 'Pick any',
  recommended: 'Recommended',
  cantAnswer: 'Can’t answer here',
  sendFailed: 'Couldn’t send. Your answer is saved.',
  sendAgain: 'Send again',
  saveFailed: 'Couldn’t save your answer, so it wasn’t sent. Try again.',
  skipFailed: 'Couldn’t skip. Try again.',
  sendFailedUnsaved: 'Couldn’t send. Try again.',
  sendsPick: 'Sends your pick',
  sendsPicks: 'Sends your picks',
  pickSentence: (question, picks) => `For “${question}” I pick: ${picks.join(', ')}`,
  yes: 'Yes',
  no: 'No',
  choose: 'Choose',
  ownEntry: 'Other…',
  ownLabel: 'Other',
  ownPlaceholder: 'Other…',
  ownBoxPlaceholder: 'Type your own…',
  datePlaceholder: 'YYYY-MM-DD',
  timePlaceholder: 'HH:mm',
  badNumber: 'Enter a number',
  badTime: 'Use HH:mm, such as 09:30',
  actions: 'Actions',
  answered: (title) => `Answered “${title}”`,
  answeredUntitled: 'Answered a block',
};
