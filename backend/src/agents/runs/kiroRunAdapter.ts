import type { AgentRuntime } from '../types';
import { KIRO_RUN } from 'michi-runtime/internal/adapters/kiro/kiroDescriptor';
import type { NativeToolMode, ReadOnlyIsolation, RuntimeRunAdapter, SteeringStrategy } from './runtimeRunAdapter';

/**
 * Kiro Run adapter. The values come from the Kiro descriptor's run facet.
 *
 * - **nativeToolMode `runtime_default`**: Kiro provides its own native tool
 *   set (shell, filesystem, search, etc.) and Michi injects only the
 *   per-session MCP slot tools (including `submit_agent_result` for
 *   `agent_run` owners). Michi does not enumerate Kiro's native tools.
 *
 * - **steering `native`**: `_session/steer` queues input at the next agent
 *   boundary without cancelling the current prompt.
 *
 * - **supportsNativeResume `true`**: Kiro can resume from a persisted ACP
 *   session id.
 *
 * - **readOnlyIsolation `host_guard`**: a read-only Run runs on a copy of
 *   its Kiro agent that pre-approves no reads (kiroGuardedAgent.ts), so
 *   each read reaches the Run's permission broker as an ACP permission
 *   request.
 */
export class KiroRunAdapter implements RuntimeRunAdapter {
  readonly runtimeId = 'kiro';
  readonly supportsNativeResume = KIRO_RUN.supportsNativeResume;
  readonly nativeToolMode: NativeToolMode = KIRO_RUN.toolMode;
  readonly steering: SteeringStrategy = KIRO_RUN.steering;
  readonly immediateSteering = KIRO_RUN.immediateSteering;
  readonly readOnlyIsolation: ReadOnlyIsolation = 'host_guard';

  assertCompatible(runtime: AgentRuntime): void {
    if (runtime.id !== this.runtimeId) {
      throw new Error(`Kiro Run adapter cannot execute runtime ${runtime.id}`);
    }
    if (!runtime.capabilities.nativeResume) {
      throw new Error('Kiro runtime is incompatible: native-resume capability is required by Agent Runs');
    }
  }
}
