import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewSourceRef } from 'michi-shared';
import { fetchReviewFile, fetchReviewSource, ReviewApiError } from './review';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('./backendRequest', () => ({ backendFetch: request }));
vi.mock('../../config/backendConnections', () => ({
  backendApiBase: () => '/api',
  workspaceBackendApiBase: (workspaceId: string) => (workspaceId.startsWith('remote:') ? '/remote/build/api' : '/api'),
}));
vi.mock('../../config/backendIdentity', () => ({ serverEntityId: (id: string) => id.replace(/^remote:build:/, '') }));

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const refOf = (url: string) => JSON.parse(new URL(url, 'http://x').searchParams.get('ref')!);

beforeEach(() => request.mockReset());

describe('review client', () => {
  it('reads a local source from its workspace\'s backend with that backend\'s workspace id, and returns the caller\'s ref', async () => {
    const ref: ReviewSourceRef = { kind: 'worktree', workspaceId: 'remote:build:ws-7', against: 'HEAD' };
    request.mockResolvedValueOnce(ok({ ref: { ...ref, workspaceId: 'ws-7' }, files: [], threads: [] }));
    const source = await fetchReviewSource(ref);
    const [url, init, options] = request.mock.calls[0];
    expect(url.startsWith('/remote/build/api/review/source?ref=')).toBe(true);
    expect(refOf(url)).toEqual({ kind: 'worktree', workspaceId: 'ws-7', against: 'HEAD' });
    expect(init).toBeUndefined();
    expect(options).toEqual({ mapPayload: false });
    expect(source.ref).toBe(ref);
  });

  it('reads a CR from this machine\'s backend, and a file with its path', async () => {
    const ref: ReviewSourceRef = { kind: 'cr', crId: 'CR-12', pair: { from: 'base', to: 3 } };
    const signal = new AbortController().signal;
    request.mockResolvedValueOnce(ok({ path: 'Pkg/a b.ts', lines: [], fullContext: true }));
    await expect(fetchReviewFile(ref, 'Pkg/a b.ts', signal)).resolves.toEqual({ path: 'Pkg/a b.ts', lines: [], fullContext: true });
    const [url, init] = request.mock.calls[0];
    expect(url.startsWith('/api/review/file?ref=')).toBe(true);
    expect(url.endsWith('&path=Pkg%2Fa%20b.ts')).toBe(true);
    expect(refOf(url)).toEqual(ref);
    expect(init).toEqual({ signal });
  });

  it('asks for a CR without its pair as base..latest and takes the pair the backend read', async () => {
    request.mockResolvedValueOnce(ok({ ref: { kind: 'cr', crId: 'CR-12', pair: { from: 'base', to: 4 } }, files: [], threads: [] }));
    const source = await fetchReviewSource({ kind: 'cr', crId: 'CR-12' });
    expect(refOf(request.mock.calls[0][0])).toEqual({ kind: 'cr', crId: 'CR-12' });
    expect(source.ref).toEqual({ kind: 'cr', crId: 'CR-12', pair: { from: 'base', to: 4 } });
    request.mockResolvedValueOnce(ok({ ref: { kind: 'cr', crId: 'CR-99', pair: { from: 'base', to: 4 } }, files: [], threads: [] }));
    expect(((await fetchReviewSource({ kind: 'cr', crId: 'CR-12' }).catch((error: unknown) => error)) as ReviewApiError).code).toBe('internal');
  });

  it('keeps the backend\'s error code; a backend without the route is unsupported', async () => {
    const ref: ReviewSourceRef = { kind: 'cr', crId: 'CR-12', pair: { from: 'base', to: 3 } };
    request.mockResolvedValueOnce({ ok: false, status: 424, json: async () => ({ error: 'Authentication session expired — refresh your credentials', code: 'auth_expired' }) });
    const expired = await fetchReviewSource(ref).catch((error: unknown) => error);
    expect(expired).toBeInstanceOf(ReviewApiError);
    expect((expired as ReviewApiError).code).toBe('auth_expired');
    expect((expired as ReviewApiError).message).toBe('Authentication session expired — refresh your credentials');
    request.mockResolvedValueOnce({ ok: false, status: 404, json: async () => { throw new SyntaxError('html'); } });
    expect(((await fetchReviewSource(ref).catch((error: unknown) => error)) as ReviewApiError).code).toBe('unsupported');
    request.mockResolvedValueOnce(ok({ unexpected: true }));
    expect(((await fetchReviewSource(ref).catch((error: unknown) => error)) as ReviewApiError).code).toBe('internal');
  });
});
