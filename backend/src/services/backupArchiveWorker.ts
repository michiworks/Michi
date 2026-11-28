/**
 * One backup read (backupArchiveRunner.ts) per worker: the picker's sizes, or
 * a streamed export, on a read-only connection inside one read transaction,
 * so the server's event loop never waits on it and every line comes from one
 * snapshot. Export chunks leave as gzip, a few at a time: each waits for the
 * host's ack, so a slow download holds the worker rather than its memory.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { once } from 'node:events';
import { createGzip } from 'node:zlib';
// First: the modules below find this thread's read-only connection open.
import { database } from './backupArchiveConnection';
import { AgentRunContractError } from 'michi-shared';
import { backupContents, backupStreamLines, BackupSelectionError } from './backupArchive';
import type { BackupArchiveReply, BackupArchiveRequest } from './backupArchiveRunner';

if (!parentPort) throw new Error('Backup reads must run in a worker');
const port = parentPort;

const IN_FLIGHT = 8;
const reply = (message: BackupArchiveReply, transfer?: ArrayBuffer[]) => port.postMessage(message, transfer);
let credit = IN_FLIGHT;
const waiting: Array<() => void> = [];
port.on('message', (message: { type?: string }) => {
  if (message.type !== 'ack') return;
  credit++;
  waiting.shift()?.();
});

async function exportArchive(request: Extract<BackupArchiveRequest, { kind: 'export' }>): Promise<void> {
  const gzip = createGzip();
  gzip.on('data', (chunk: Buffer) => {
    credit--;
    const data = new Uint8Array(chunk);
    reply({ type: 'chunk', data }, [data.buffer]);
  });
  const done = once(gzip, 'end');
  for (const line of backupStreamLines(request.selection, request.ownerUserId, request.userId)) {
    if (!gzip.write(line)) await once(gzip, 'drain');
    while (credit <= 0) await new Promise<void>((resolve) => waiting.push(resolve));
  }
  gzip.end();
  await done;
}

async function run(request: BackupArchiveRequest): Promise<void> {
  try {
    database.exec('BEGIN');
    if (request.kind === 'contents') reply({ type: 'result', result: backupContents(request.ownerUserId, request.userId) });
    else await exportArchive(request);
    database.exec('COMMIT');
    reply({ type: 'end' });
  } catch (error) {
    try { database.exec('ROLLBACK'); } catch { /* BEGIN may have failed */ }
    const status = error instanceof BackupSelectionError ? 404 : error instanceof AgentRunContractError ? 400 : 500;
    reply({ type: 'error', status, message: error instanceof Error ? error.message : String(error) });
  }
}

void run(workerData.request as BackupArchiveRequest);
