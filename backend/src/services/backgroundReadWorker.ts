import { parentPort, workerData, type MessagePort } from 'node:worker_threads';
import { useReadOnlyDb } from './db';
import type { BackgroundReadReply, BackgroundReadRequest } from './backgroundReader';

if (!parentPort) throw new Error('Background reads must run in a worker');
const replies = workerData.port as MessagePort;
const database = useReadOnlyDb(workerData.dbPath);
// Loaded after the connection above, so no module's first getDb() in this thread opens (and migrates) the database.
const { findMaintenanceWork } = require('./metaAgent/maintenanceCoordinator') as typeof import('./metaAgent/maintenanceCoordinator');
const { candidateRows } = require('./companion/sources/michi') as typeof import('./companion/sources/michi');

const reply = (message: BackgroundReadReply) => replies.postMessage(message);

parentPort.on('message', (request: BackgroundReadRequest) => {
  reply({ id: request.id, started: true });
  const started = performance.now();
  try {
    // One snapshot per read, as the other read workers keep: commits on the main thread cannot land mid-pass.
    database.exec('BEGIN');
    const result = request.kind === 'maintenanceWork'
      ? findMaintenanceWork(request.records, request.now, request.activity)
      : candidateRows(request.ownerUserId, request.now);
    database.exec('COMMIT');
    reply({ id: request.id, result, durationMs: performance.now() - started });
  } catch (error) {
    try { database.exec('ROLLBACK'); } catch { /* BEGIN may have failed */ }
    reply({ id: request.id, error: error instanceof Error ? error.message : String(error), durationMs: performance.now() - started });
  }
});
