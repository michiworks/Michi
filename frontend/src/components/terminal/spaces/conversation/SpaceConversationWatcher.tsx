import { useSpaceConversationRunner } from '../../../../state/spaceConversations/runner';

/** Mounted once by the terminal shell so a queued start survives leaving its page. */
export function SpaceConversationWatcher() {
  useSpaceConversationRunner();
  return null;
}
