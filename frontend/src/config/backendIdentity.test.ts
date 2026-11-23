import { describe, expect, it } from 'vitest';
import { isLocalConnectionId, LOCAL_BACKEND_CONNECTION_ID, mapBackendPayload, namesRemoteEntity } from './backendIdentity';

describe('isLocalConnectionId', () => {
  it('counts a missing id as Local', () => {
    expect(isLocalConnectionId(undefined)).toBe(true);
    expect(isLocalConnectionId(null)).toBe(true);
    expect(isLocalConnectionId('')).toBe(true);
    expect(isLocalConnectionId(LOCAL_BACKEND_CONNECTION_ID)).toBe(true);
    expect(isLocalConnectionId('x')).toBe(false);
  });
});

describe('namesRemoteEntity', () => {
  it('treats any remote prefix as remote, a malformed one too', () => {
    expect(namesRemoteEntity('remote:c1:n1')).toBe(true);
    expect(namesRemoteEntity('remote:x')).toBe(true);
    expect(namesRemoteEntity('remote:local:n1')).toBe(true);
    expect(namesRemoteEntity('n1')).toBe(false);
  });
});

describe('mapBackendPayload', () => {
  it("maps the chats and pages a stored message mentions, never an artifact's @name", () => {
    const mentions = [
      { kind: 'node', refId: 'n1', label: 'Plan' },
      { kind: 'page', refId: 'pg-ctx-c1', label: 'Launch review' },
      { kind: 'context', refId: 'notes', label: 'notes' },
    ];
    const row = { metadata: JSON.stringify({ mentions }) };
    const renderer = mapBackendPayload(row, 'host', 'renderer');
    expect(JSON.parse(renderer.metadata).mentions.map((mention: { refId: string }) => mention.refId))
      .toEqual(['remote:host:n1', 'remote:host:pg-ctx-c1', 'notes']);
    expect(JSON.parse(mapBackendPayload(renderer, 'host', 'server').metadata).mentions).toEqual(mentions);
  });
});
