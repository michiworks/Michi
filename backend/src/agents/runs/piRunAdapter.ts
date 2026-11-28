import type { AgentRuntime } from '../types';
import { PI_RUN } from '../pi/piDescriptor';
import type { NativeToolMode, ReadOnlyIsolation, RuntimeRunAdapter, SteeringStrategy } from './runtimeRunAdapter';

/**
 * Run behavior comes from the Pi descriptor's run facet. A read-only Run is
 * held by its broker (readOnlyIsolation `host_guard`): Pi's tool_call handler
 * sends it every call, and Pi's file tools keep to the cwd besides.
 */
export class PiRunAdapter implements RuntimeRunAdapter {
  readonly runtimeId = 'pi';
  readonly supportsNativeResume = PI_RUN.supportsNativeResume;
  readonly nativeToolMode: NativeToolMode = PI_RUN.toolMode;
  readonly steering: SteeringStrategy = PI_RUN.steering;
  readonly immediateSteering = PI_RUN.immediateSteering;
  readonly readOnlyIsolation: ReadOnlyIsolation = 'host_guard';

  assertCompatible(runtime: AgentRuntime): void {
    if (runtime.id !== this.runtimeId) throw new Error(`Pi Run adapter cannot execute runtime ${runtime.id}`);
    if (!runtime.capabilities.models || !runtime.capabilities.reasoning) {
      throw new Error('Pi runtime does not expose the model/reasoning capabilities required by Agent Runs');
    }
  }
}
