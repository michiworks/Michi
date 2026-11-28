import { describe, expect, it } from 'vitest';
import { backendApiBase } from '../config/backendConnections';
import { agentResourceKey, backendConnectionIdFromApiBase } from './agentIdentity';

describe('Agent composite identities', () => {
  it('isolates equal resource IDs returned by different Backends', () => {
    const a = agentResourceKey({ backendConnectionId: 'remote-a', id: 'same-id' });
    const b = agentResourceKey({ backendConnectionId: 'remote-b', id: 'same-id' });
    expect(a).not.toBe(b);
  });

  it('derives proxy connection identities', () => {
    expect(backendConnectionIdFromApiBase(backendApiBase('remote-a'))).toBe('remote-a');
    expect(backendConnectionIdFromApiBase(backendApiBase('local'))).toBe('local');
  });
});
