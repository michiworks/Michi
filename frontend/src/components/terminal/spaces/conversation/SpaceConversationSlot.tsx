import React from 'react';
import {
  registerSpaceScope,
  useSpaceConversationState,
  type SpaceConversationScope,
} from '../../../../state/spaceConversations/store';
import { NewChatSheet } from './NewChatSheet';
import './conversation.css';

/** Makes this page the one the topbar's "Start a task" opens the sheet on, while it is mounted. */
function useRegisteredScope(scope: SpaceConversationScope): number | null {
  const [id, setId] = React.useState<number | null>(null);
  const handleRef = React.useRef<ReturnType<typeof registerSpaceScope> | null>(null);
  const scopeRef = React.useRef(scope);
  scopeRef.current = scope;
  React.useEffect(() => {
    const handle = registerSpaceScope(scopeRef.current);
    handleRef.current = handle;
    setId(handle.id);
    return () => { handle.release(); handleRef.current = null; };
  }, []);
  const { backendConnectionId, pageId, workspaceId, workspaceName, pageTitle } = scope;
  React.useEffect(() => {
    handleRef.current?.update({ backendConnectionId, pageId, workspaceId, workspaceName, pageTitle });
  }, [backendConnectionId, pageId, pageTitle, workspaceId, workspaceName]);
  return id;
}

/** Where the new-chat sheet opens on this page: place it at the top of the page. */
export function NewChatSheetSlot({ scope }: { scope: SpaceConversationScope }) {
  const id = useRegisteredScope(scope);
  const { sheet } = useSpaceConversationState();
  if (id === null || !sheet || sheet.scopeId !== id) return null;
  return <NewChatSheet sheet={sheet} scope={scope} />;
}
