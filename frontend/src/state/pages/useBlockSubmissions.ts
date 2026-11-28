import { useCallback, useEffect, useMemo, useRef } from 'react';
import { blockSubmissionHostKey, blockSubmissionSignature, type BlockSubmission, type BlockSubmissionHost } from 'michi-shared';
import { createBlockSubmission, listBlockSubmissions } from '../../services/api/blockSubmissions';
import { commitResourceRead, failResourceRead, readResource, resourceKey, startResourceRead, useResource, writeResource } from './resourceCache';

export interface BlockSubmissions {
  /** The latest submission of each block id, whatever its signature. */
  byBlock: Map<string, BlockSubmission>;
  /** The host's stored submissions have loaded. */
  ready: boolean;
  /** They could not be loaded (a backend without this API, a host it does not find): blocks then behave as without submissions. */
  unavailable: boolean;
  /** The submission of a block for one signature of its content. */
  find(blockId: string, signature: string): BlockSubmission | undefined;
  /**
   * Stores a submission. Resolves with it when it was stored now; with null
   * when it was not: the block already had one for this signature (which
   * `byBlock` and `find` then hold), or the write failed.
   */
  submit(blockId: string, signature: string, value: unknown, text: string): Promise<BlockSubmission | null>;
}

const key = (blockId: string, signature: string) => `${blockId}\u0000${signature}`;
type SubmissionMap = ReadonlyMap<string, BlockSubmission>;
const EMPTY: SubmissionMap = new Map();

function withSubmissions(items: SubmissionMap, added: Iterable<BlockSubmission>) {
  const next = new Map(items);
  for (const submission of added) next.set(key(submission.blockId, submission.signature), submission);
  return next;
}

/**
 * What was submitted through the interactive blocks of one host (a page or
 * a chat message) on the backend `connectionId` names, and the way to store
 * a new submission. `host` null: no host, nothing loads or is stored.
 */
export function useBlockSubmissions(connectionId: string, workspaceId: string, host: BlockSubmissionHost | null): BlockSubmissions {
  const hostKey = host ? blockSubmissionHostKey(host) : null;
  const scope = resourceKey('block-submissions', connectionId, workspaceId, hostKey);
  const writesKey = resourceKey('block-submission-writes', connectionId, workspaceId, hostKey);
  const loaded = useResource<SubmissionMap>(scope);
  const writes = useResource<SubmissionMap>(writesKey).data ?? EMPTY;
  const hostRef = useRef(host);
  hostRef.current = host;
  useEffect(() => {
    const target = hostRef.current;
    if (!target) return;
    const generation = startResourceRead(scope);
    const before = readResource<SubmissionMap>(writesKey).data ?? EMPTY;
    listBlockSubmissions(connectionId, workspaceId, target).then((listed) => {
      const writes = readResource<SubmissionMap>(writesKey).data ?? EMPTY;
      const items = withSubmissions(EMPTY, listed);
      // The list may predate a write that landed while this read was in flight.
      for (const [id, submission] of writes) {
        if (before.get(id) !== submission) items.set(id, submission);
      }
      if (commitResourceRead(scope, generation, items) && writes.size) {
        writeResource(writesKey, EMPTY);
      }
    }, (error: unknown) => { failResourceRead(scope, generation, error); });
  }, [connectionId, workspaceId, scope, writesKey]);

  const items = useMemo(() => {
    const listed = loaded.data ?? EMPTY;
    return writes.size ? withSubmissions(listed, writes.values()) : listed;
  }, [loaded.data, writes]);

  const submit = useCallback(async (blockId: string, signature: string, value: unknown, text: string) => {
    const target = hostRef.current;
    if (!target || blockSubmissionHostKey(target) !== hostKey) return null;
    try {
      const result = await createBlockSubmission(connectionId, workspaceId, { host: target, blockId, signature, value, text });
      const current = readResource<SubmissionMap>(writesKey).data ?? EMPTY;
      writeResource(writesKey, withSubmissions(current, [result.submission]));
      return result.status === 'created' ? result.submission : null;
    } catch { return null; }
  }, [connectionId, workspaceId, writesKey, hostKey]);

  return useMemo(() => {
    const byBlock = new Map<string, BlockSubmission>();
    for (const submission of items.values()) {
      const latest = byBlock.get(submission.blockId);
      if (!latest || latest.submittedAt <= submission.submittedAt) byBlock.set(submission.blockId, submission);
    }
    return {
      byBlock,
      ready: loaded.status === 'ready',
      // A failed refresh keeps the submissions read before: only a host never read is unavailable.
      unavailable: loaded.data === null && loaded.error !== null,
      find: (blockId: string, signature: string) => items.get(key(blockId, signature)),
      submit,
    };
  }, [loaded.status, loaded.error, loaded.data, items, submit]);
}

type SubmittableBlock = { id?: unknown; type?: unknown; [key: string]: unknown };

/**
 * The block context's submission hooks (MichiBlockCtx.submissionFor and
 * recordSubmission) over one host's submissions. `canRecord` false (a
 * read-only page, an archived conversation) shows what was submitted and
 * stores nothing; so does a host whose submissions could not be loaded,
 * where blocks send as they do without submissions. A block without an id
 * has nothing to keep its submission under: it sends unrecorded.
 */
export function blockSubmissionCtx(submissions: BlockSubmissions, canRecord: boolean): {
  submissionFor: (block: SubmittableBlock) => BlockSubmission | undefined;
  recordSubmission?: (block: SubmittableBlock, signature: string, value: unknown, text: string) => Promise<boolean>;
} {
  const id = (block: SubmittableBlock) => typeof block.id === 'string' && block.id ? block.id : null;
  return {
    submissionFor: (block) => { const blockId = id(block); return blockId ? submissions.find(blockId, blockSubmissionSignature(block)) : undefined; },
    ...(canRecord && !submissions.unavailable ? {
      recordSubmission: async (block: SubmittableBlock, signature: string, value: unknown, text: string) => {
        const blockId = id(block);
        return blockId ? (await submissions.submit(blockId, signature, value, text)) !== null : true;
      },
    } : {}),
  };
}
