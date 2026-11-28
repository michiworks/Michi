/**
 * Host side of backupArchiveWorker.ts: one worker per request, ended with it.
 * A download the client abandons terminates its worker.
 */
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { Response } from 'express';
import type { BackupContents, BackupSelection } from 'michi-shared';
import { BACKUP_STREAM_CONTENT_TYPE } from 'michi-shared';
import { getDbPath } from './db';
import { log } from './logger';

declare const __MICHIBUNDLE__: boolean | undefined;

export type BackupArchiveRequest =
  | { kind: 'contents'; ownerUserId: string; userId?: string }
  | { kind: 'export'; selection: BackupSelection; ownerUserId: string; userId?: string };

export type BackupArchiveReply =
  | { type: 'result'; result: BackupContents }
  | { type: 'chunk'; data: Uint8Array }
  | { type: 'end' }
  | { type: 'error'; status: number; message: string };

export class BackupArchiveError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function startWorker(request: BackupArchiveRequest): Worker {
  const bundled = typeof __MICHIBUNDLE__ !== 'undefined' && __MICHIBUNDLE__;
  return new Worker(path.join(__dirname, bundled ? 'backupArchiveWorker.js' : 'backupArchiveWorker.ts'), {
    workerData: { dbPath: getDbPath(), request },
    ...(!bundled ? { execArgv: ['--require', 'ts-node/register/transpile-only'] } : {}),
  });
}

function exited(worker: Worker, reject: (error: Error) => void): void {
  worker.once('error', (error) => reject(error));
  worker.once('exit', (code) => reject(new Error(`Backup worker exited (${code})`)));
}

/** What each Workspace's parts would weigh in an export. */
export function readBackupContents(ownerUserId: string, userId?: string): Promise<BackupContents> {
  const worker = startWorker({ kind: 'contents', ownerUserId, userId });
  return new Promise<BackupContents>((resolve, reject) => {
    let result: BackupContents | null = null;
    worker.on('message', (message: BackupArchiveReply) => {
      if (message.type === 'result') result = message.result;
      else if (message.type === 'error') reject(new BackupArchiveError(message.status, message.message));
      else if (message.type === 'end' && result) resolve(result);
    });
    exited(worker, reject);
  }).finally(() => { void worker.terminate(); });
}

/**
 * Streams the selection's archive to `res`. Errors before the first byte
 * answer as JSON; after it the connection is cut, and the archive, missing
 * its end record, is refused by an import.
 */
export function streamBackupExport(res: Response, request: Extract<BackupArchiveRequest, { kind: 'export' }>,
  filename: string): Promise<void> {
  const worker = startWorker(request);
  const started = Date.now();
  let bytes = 0;
  let finished = false;
  res.on('close', () => {
    if (!finished) {
      finished = true;
      log.info('http', 'backup export abandoned', { bytes, durationMs: Date.now() - started });
      void worker.terminate();
    }
  });
  return new Promise<void>((resolve) => {
    const fail = (status: number, message: string) => {
      if (finished) return;
      finished = true;
      void worker.terminate();
      if (!res.headersSent) res.status(status).json({ error: message });
      else res.destroy(new Error(message));
      log.warn('http', 'backup export failed', { status, error: message, bytes });
      resolve();
    };
    worker.on('message', (message: BackupArchiveReply) => {
      if (finished) return;
      if (message.type === 'chunk') {
        if (!res.headersSent) {
          res.status(200);
          res.setHeader('Content-Type', BACKUP_STREAM_CONTENT_TYPE);
          res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
          res.setHeader('Cache-Control', 'no-store');
        }
        bytes += message.data.byteLength;
        res.write(Buffer.from(message.data.buffer, message.data.byteOffset, message.data.byteLength),
          () => worker.postMessage({ type: 'ack' }));
      } else if (message.type === 'end') {
        finished = true;
        res.end();
        void worker.terminate();
        log.info('http', 'backup export finished', { bytes, durationMs: Date.now() - started });
        resolve();
      } else if (message.type === 'error') {
        fail(message.status, message.message);
      }
    });
    exited(worker, (error) => fail(500, error.message));
  });
}
