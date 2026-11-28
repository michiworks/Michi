import { describe, expect, it } from 'vitest';
import { invisibleSlot, CAPABILITY_KEYS, type CapabilityDescriptor } from 'michi-shared';
import { runtimeHarnessFor, runtimeModesSupported } from './runtimeOptions';

const descriptor = (note: string) => Object.fromEntries(CAPABILITY_KEYS.map((key) => [key, invisibleSlot(note)])) as CapabilityDescriptor;
const own = descriptor('own');
const global = descriptor('global');
const status = {
  runtime: 'kiro', capabilities: { modes: true } as never, capabilityDescriptor: global,
  availableRuntimes: [
    { id: 'kiro', label: 'Kiro', available: true },
    { id: 'claude', label: 'Claude', available: true, harness: own, modes: false },
    { id: 'codex', label: 'Codex', available: true },
  ],
};

describe('runtimeHarnessFor', () => {
  it('prefers the runtime\'s own harness, then the default\'s for the default runtime, else nothing', () => {
    expect(runtimeHarnessFor(status, 'claude')).toBe(own);
    expect(runtimeHarnessFor(status, 'kiro')).toBe(global);
    expect(runtimeHarnessFor(status, 'codex')).toBeUndefined();
    expect(runtimeHarnessFor(status, undefined)).toBeUndefined();
    expect(runtimeHarnessFor(null, 'kiro')).toBeUndefined();
  });
});

describe('runtimeModesSupported', () => {
  it('reads the option, then the loaded catalog, then the default runtime\'s capabilities for itself', () => {
    expect(runtimeModesSupported(status, 'claude', true)).toBe(false);
    expect(runtimeModesSupported(status, 'codex', true)).toBe(true);
    expect(runtimeModesSupported(status, 'kiro')).toBe(true);
    expect(runtimeModesSupported(status, 'codex')).toBeUndefined();
    expect(runtimeModesSupported(null, 'kiro')).toBeUndefined();
  });
});
