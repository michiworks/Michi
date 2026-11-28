import type { AgentStatus, CapabilityDescriptor } from 'michi-shared';

type RuntimeStatus = Pick<AgentStatus, 'runtime' | 'capabilities' | 'availableRuntimes' | 'capabilityDescriptor'>;

/**
 * A runtime's own harness descriptor: its option's, else the default runtime's
 * when it is that one (an older gateway lists no per-runtime harness). Absent
 * means unknown, which callers treat as "queue".
 */
export function runtimeHarnessFor(status: RuntimeStatus | null | undefined, runtimeId: string | undefined): CapabilityDescriptor | undefined {
  if (!status || !runtimeId) return undefined;
  const own = status.availableRuntimes.find((option) => option.id === runtimeId)?.harness;
  if (own) return own;
  return runtimeId === status.runtime ? status.capabilityDescriptor : undefined;
}

/**
 * Whether a runtime lists session modes, from what the gateway reports for it:
 * its option, else the runtime's catalog capabilities, else the default
 * runtime's capabilities when it is that one. Undefined: not known (yet).
 */
export function runtimeModesSupported(
  status: RuntimeStatus | null | undefined,
  runtimeId: string | undefined,
  catalogModes?: boolean,
): boolean | undefined {
  if (!status || !runtimeId) return undefined;
  const own = status.availableRuntimes.find((option) => option.id === runtimeId)?.modes;
  if (own !== undefined) return own;
  if (catalogModes !== undefined) return catalogModes;
  return runtimeId === status.runtime ? status.capabilities.modes : undefined;
}

/** False when the gateway says this runtime has no compact command, so the / menu leaves /compact out. Unknown lists it. */
export function runtimeCompactCommand(status: RuntimeStatus | null | undefined, runtimeId: string | undefined): boolean {
  if (!status || !runtimeId) return true;
  return status.availableRuntimes.find((option) => option.id === runtimeId)?.compactCommand !== false;
}
