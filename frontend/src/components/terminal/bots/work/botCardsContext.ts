import { createContext } from 'react';
import type { ToolCallState } from '../../../../state/chatTypes';
import type { RevealRow } from '../../agentBlockMotion';

/** Draws the cards of a reply's calls under it (TurnReceipts), in the talk with a Bot; anywhere else there is none. */
export const BotCardsContext = createContext<((tools: readonly ToolCallState[]) => RevealRow[]) | null>(null);
