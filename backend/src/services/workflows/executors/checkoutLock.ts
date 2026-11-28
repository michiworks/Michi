/**
 * What holds workflow steps back until they may start (design §6):
 *  - CheckoutWriteLock: one step at a time writes in a workspace's own
 *    checkout (a thread role that writes, a run role that writes without a
 *    worktree); steps in worktrees and steps that read run side by side.
 *  - StepSlots: at most `limit` Agent Runs of one workflow run at once (the
 *    delegation policy's maxConcurrentPerChat, else the platform's); the
 *    rest wait their turn.
 * Both are in memory: after a restart the steps that were running take
 * their place again first (attach), and the others queue behind them.
 */

/** A FIFO of waiters on one key that `free()` lets through, `limit` at a time. */
class Queue {
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(public limit: number) {}

  get idle(): boolean {
    return this.running === 0 && this.waiting.length === 0;
  }

  /** Resolves with a release once the caller may go; rejects when `signal` aborts first. `force` goes at once. */
  take(signal: AbortSignal, force = false): Promise<() => void> {
    if (signal.aborted) return Promise.reject(new Error('cancelled'));
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.running -= 1;
      this.next();
    };
    if (force || this.running < this.limit) {
      this.running += 1;
      return Promise.resolve(release);
    }
    return new Promise((resolve, reject) => {
      const go = () => {
        signal.removeEventListener('abort', onAbort);
        this.running += 1;
        resolve(release);
      };
      const onAbort = () => {
        const index = this.waiting.indexOf(go);
        if (index >= 0) this.waiting.splice(index, 1);
        reject(new Error('cancelled'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.waiting.push(go);
    });
  }

  private next(): void {
    while (this.running < this.limit && this.waiting.length) this.waiting.shift()!();
  }
}

class KeyedQueues {
  private readonly queues = new Map<string, Queue>();

  async take(key: string, limit: number, signal: AbortSignal, force = false): Promise<() => void> {
    let queue = this.queues.get(key);
    if (!queue) {
      queue = new Queue(limit);
      this.queues.set(key, queue);
    }
    queue.limit = Math.max(1, limit);
    const release = await queue.take(signal, force).catch((error) => {
      if (queue.idle) this.queues.delete(key);
      throw error;
    });
    return () => {
      release();
      if (queue.idle && this.queues.get(key) === queue) this.queues.delete(key);
    };
  }
}

/** One writer at a time in a workspace's own checkout. */
export class CheckoutWriteLock {
  private readonly queues = new KeyedQueues();

  acquire(workspaceId: string, signal: AbortSignal, force = false): Promise<() => void> {
    return this.queues.take(workspaceId, 1, signal, force);
  }
}

/** At most `limit` Agent Runs of a workflow run at once. */
export class StepSlots {
  private readonly queues = new KeyedQueues();

  acquire(runId: string, limit: number, signal: AbortSignal, force = false): Promise<() => void> {
    return this.queues.take(runId, limit, signal, force);
  }
}
