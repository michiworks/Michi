import React, { useMemo } from 'react';
import type { ToolCallState, SubagentInfo } from '../../state/chatTypes';
import { LineToolGroup } from './AgentLineBlocks';
import { handsToAnotherMachine } from './toolCallGrouping';
import { visibleGroupTools, withConversationTone } from './subagents/subagentPresentation';
import { useDelegationTone } from './subagents/useDelegationTone';

interface Props {
  tools: ToolCallState[];
  subagents?: readonly SubagentInfo[];
  /** The group is the newest content of a streaming turn: it stays live
   *  between its calls ("Working…") instead of settling. */
  live?: boolean;
}

function ToolCallGroupInner({ tools, subagents, live = false }: Props) {
  const ownTools = useMemo(() => visibleGroupTools(tools, subagents), [tools, subagents]);
  // A lone delegation's status as its conversation presents the agent: the
  // line's status and failure agree with it.
  const tone = useDelegationTone(ownTools, subagents);
  const visibleTools = useMemo(() => withConversationTone(ownTools, tone), [ownTools, tone]);
  const parts = useMemo(() => handoffParts(visibleTools), [visibleTools]);
  if (visibleTools.length === 0) return null;
  if (parts.length === 1) return <LineToolGroup tools={visibleTools} subagents={subagents} live={live} />;
  // Only the newest part of a live group waits for the next call.
  return <>{parts.map((part, i) => <LineToolGroup key={part[0].id} tools={part} subagents={subagents} live={live && i === parts.length - 1} />)}</>;
}

/**
 * A call that hands work to another machine is a line of its own ("Handed to
 * devbox · Agent Run in michi-dev"), set once it starts, as cross-machine H1
 * draws it: two handoffs never merge into one sentence, nor into the calls
 * around them. The calls between handoffs stay one group.
 */
function handoffParts(tools: readonly ToolCallState[]): ToolCallState[][] {
  const parts: ToolCallState[][] = [];
  let open: ToolCallState[] | null = null;
  for (const tool of tools) {
    if (handsToAnotherMachine(tool)) {
      parts.push([tool]);
      open = null;
    } else {
      if (!open) parts.push((open = []));
      open.push(tool);
    }
  }
  return parts;
}

function sameTools(a: ToolCallState[], b: ToolCallState[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export const ToolCallGroup = React.memo(ToolCallGroupInner, (prev, next) =>
  prev.live === next.live &&
  sameTools(prev.tools, next.tools) &&
  prev.subagents === next.subagents,
);
