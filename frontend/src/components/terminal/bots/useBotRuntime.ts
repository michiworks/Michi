import type { BotRuntimeProfile } from 'michi-shared';
import { LOCAL_BACKEND_CONNECTION_ID } from '../../../config/backendConnections';
import { useAgentStatusOf } from '../../../hooks/useLocalAgentStatus';
import { useOptionalChatProjects } from '../../../state/chatStore';

/** What the machine a Bot lives on runs, whichever machine's workspace is in view. */
export function useBotRuntime(connectionId: string) {
  const projects = useOptionalChatProjects();
  const inView = (projects?.agentStatusConnectionId || LOCAL_BACKEND_CONNECTION_ID) === connectionId;
  const own = useAgentStatusOf(connectionId, !inView);
  const status = inView ? projects?.agentStatus ?? null : own;
  const runtimeId = status?.runtime ?? '';
  const defaultRuntime: BotRuntimeProfile = {
    runtimeId,
    providerId: status?.providerByRuntime?.[runtimeId] ?? status?.provider ?? null,
    modelId: status?.modelByRuntime?.[runtimeId] ?? status?.model ?? '',
    reasoning: null,
  };
  return { status, defaultRuntime };
}
