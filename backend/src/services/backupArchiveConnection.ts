/**
 * backupArchiveWorker.ts's first import: the worker's read-only connection,
 * open before any module imported after it could open (and migrate) one.
 */
import { workerData } from 'node:worker_threads';
import { useReadOnlyDb } from './db';

export const database = useReadOnlyDb(workerData.dbPath);
