import fs from 'node:fs';
import path from 'node:path';

/** The launchers use this process's announcement while /api/health is unavailable. */
export function withDatabaseStartupTask(dataDir: string, task: 'migration' | 'vacuum', work: () => void): void {
  const file = path.join(dataDir, 'startup-task.json');
  const record = `${JSON.stringify({ task, pid: process.pid, startedAt: Date.now() })}\n`;
  try {
    fs.writeFileSync(file, record, { mode: 0o600 });
  } catch {
    work();
    return;
  }
  try {
    work();
  } finally {
    try {
      if (fs.readFileSync(file, 'utf8') === record) fs.rmSync(file, { force: true });
    } catch { /* An announcement failure must not mask the database result. */ }
  }
}
