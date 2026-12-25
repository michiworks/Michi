import { useEffect, useState } from 'react';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import { prefersReducedMotion } from '../../../hooks/useReducedMotion';
import { registerBotNodeParents } from '../../../state/bots/botDestination';
import { botPageKey, dispatchBotRoute, getBotRoute, useBotRoute, type BotSidePage } from '../../../state/bots/botRoute';
import { useBotProfiles, useMadeGone, useTaskTree, useWorkOpen, useWorkStatus } from '../../../state/bots/workHooks';
import { useNodesSelector, useOptionalChatNodeReader } from '../../../state/chatStore';
import { usePrefs } from '../../../state/prefs';
import { useStructureComplete } from '../../../state/structureCompleteness';
import { useNoticeCornerBelow } from '../noticeCorner';
import { BotMode } from './BotMode';
import { BOT_MODE_SLOTS } from './botModeSlots';

export { BotSidebar as BotModeSidebar } from './botModeSlots';

/**
 * Bot mode keeps a row of controls under the topbar, where the shell's notice
 * corner sits (ShellNotices, index.css): a caption with an action at its
 * right end. The notices and toasts start below that row.
 */
const NOTICES_CLEAR_PX = { desktop: 44, phone: 48 };

/** The Bots area's main column: Bot mode on this window's route. */
export default function BotModeContent() {
  useWorkOpen();
  const route = useBotRoute();
  const phone = usePhoneLayout();
  const { prefs } = usePrefs();
  const status = useWorkStatus();
  const bots = useBotProfiles();
  const readNode = useOptionalChatNodeReader();
  useNoticeCornerBelow(phone ? NOTICES_CLEAR_PX.phone : NOTICES_CLEAR_PX.desktop);
  useEffect(() => registerBotNodeParents((nodeId) => readNode?.(nodeId)?.parentNodeId), [readNode]);
  // A Bot that is gone or archived leaves; a desktop with none lands on the first.
  useEffect(() => {
    if (status !== 'ready') return;
    const live = bots.filter((bot) => bot.archivedAt === null);
    if (route.botId && !live.some((bot) => bot.id === route.botId)) dispatchBotRoute({ type: 'gone', botId: route.botId });
    else if (!route.botId && !route.making && !phone && live.length) dispatchBotRoute({ type: 'bot', botId: live[0].id });
  }, [bots, phone, route.botId, route.making, status]);
  // Only what was open before this mount: a page opened now says itself that its task is gone.
  const [restored] = useState(() => getBotRoute().side);
  return (
    <>
      {restored.filter((page) => route.side.includes(page)).map((page) => <Restored key={botPageKey(page)} page={page} />)}
      <BotMode route={route} phone={phone} reduceMotion={prefersReducedMotion(prefs.reduceMotion)} slots={BOT_MODE_SLOTS} />
    </>
  );
}

/** Closes a page that came back with the window when what it showed did not. */
function Restored({ page }: { page: BotSidePage }) {
  const structureComplete = useStructureComplete();
  const nodeGone = useNodesSelector((nodes) => page.kind === 'conversation' && (!nodes[page.nodeId] || !!nodes[page.nodeId].deletedAt));
  const madeGone = useMadeGone(page.kind === 'made' ? page.pageId : null);
  const taskGone = useTaskTree(page.kind === 'task' ? page.taskId : null).status === 'missing';
  const gone = taskGone || madeGone || (nodeGone && structureComplete);
  useEffect(() => { if (gone) dispatchBotRoute({ type: 'gone', page }); }, [gone, page]);
  return null;
}
