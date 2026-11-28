import {
  boundBackgroundTasks,
  clampBackgroundTask,
  sameBackgroundTasks,
  type BackgroundTaskInfo,
  type BackgroundTaskKind,
  type BackgroundTaskStatus,
} from 'michi-shared';

/**
 * The background commands of one Claude CLI process: shell commands run
 * with `run_in_background` and Monitor watches, which the subagent tracker
 * and the workflow tap do not follow.
 *
 * Sources, all from the CLI's stream:
 *  - `assistant` tool_use blocks of Bash and Monitor: the command line and
 *    the tool, by tool_use id (a Monitor runs as a `local_bash` task too);
 *  - `system` task_started (task_type `local_bash`, or `monitor_mcp`): the
 *    task's id, description and spawning tool_use id;
 *  - `system` background_tasks_changed: the live set. Only tasks that were
 *    in it are listed, so a foreground command, already shown as its tool
 *    call, is not; one that leaves it has ended;
 *  - `system` task_updated / task_notification: how it ended.
 *
 * Ambient tasks (the CLI's own housekeeping) are left out. The list keeps
 * every running task and the latest ended ones (boundBackgroundTasks), and
 * `onChange` gets it whenever something a reader shows changes.
 */

/** Tools whose background runs are commands, by name. */
const COMMAND_TOOLS: Readonly<Record<string, BackgroundTaskKind>> = { Bash: 'shell', Monitor: 'monitor' };

/** Task types that are commands; other types are agents, workflows and the like. */
const COMMAND_TASK_TYPES: ReadonlySet<string> = new Set(['local_bash', 'monitor_mcp']);

/** Spawning tool calls remembered until their task starts. */
const TOOL_USE_LIMIT = 256;

/** Tasks remembered, listed or not; the oldest ended ones go first. */
const TASK_LIMIT = 200;

interface ToolUse {
  kind: BackgroundTaskKind;
  command?: string;
  description?: string;
}

interface Entry extends BackgroundTaskInfo {
  /** Was in the live background set: a background command, not a foreground one. */
  listed: boolean;
  /** The ending came from the CLI (task_updated / task_notification), not from leaving the live set. */
  settled: boolean;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

function rec(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** task_updated statuses; pending and paused tasks have not ended. */
function endedStatus(status: unknown): BackgroundTaskStatus | null {
  if (status === 'completed') return 'completed';
  if (status === 'failed') return 'failed';
  if (status === 'killed' || status === 'stopped') return 'stopped';
  return null;
}

export class ClaudeBackgroundTasks {
  private readonly toolUses = new Map<string, ToolUse>();
  private readonly tasks = new Map<string, Entry>();
  private shown: BackgroundTaskInfo[] = [];

  constructor(
    private readonly onChange: (tasks: BackgroundTaskInfo[]) => void,
    private readonly now: () => number = Date.now,
  ) {}

  /** The tasks as last published. */
  list(): BackgroundTaskInfo[] {
    return this.shown;
  }

  /** Forget everything (a new process); publishes the empty list when something was shown. */
  reset(): void {
    this.toolUses.clear();
    this.tasks.clear();
    this.publish();
  }

  observe(envelope: Record<string, unknown>): void {
    const type = envelope.type;
    if (type === 'assistant') {
      this.observeToolUses(envelope);
      return;
    }
    if (type !== 'system') return;
    switch (envelope.subtype) {
      case 'task_started': this.started(envelope); break;
      case 'background_tasks_changed': this.liveSet(envelope.tasks); break;
      case 'task_updated': this.updated(envelope); break;
      case 'task_notification': this.notified(envelope); break;
      default: return;
    }
    this.publish();
  }

  private observeToolUses(envelope: Record<string, unknown>): void {
    const content = rec(envelope.message)?.content;
    if (!Array.isArray(content)) return;
    for (const block of content) {
      const entry = rec(block);
      if (entry?.type !== 'tool_use' || typeof entry.id !== 'string' || typeof entry.name !== 'string') continue;
      const kind = COMMAND_TOOLS[entry.name];
      if (!kind) continue;
      const input = rec(entry.input);
      this.toolUses.set(entry.id, { kind, command: str(input?.command), description: str(input?.description) });
      if (this.toolUses.size > TOOL_USE_LIMIT) this.toolUses.delete(this.toolUses.keys().next().value!);
    }
  }

  private started(envelope: Record<string, unknown>): void {
    const taskId = str(envelope.task_id);
    if (!taskId || envelope.ambient === true || envelope.skip_transcript === true) return;
    if (typeof envelope.task_type === 'string' && !COMMAND_TASK_TYPES.has(envelope.task_type)) return;
    const toolUseId = str(envelope.tool_use_id);
    const tool = toolUseId ? this.toolUses.get(toolUseId) : undefined;
    // An untyped start (older CLIs) counts only when its tool is a command tool.
    if (envelope.task_type === undefined && !tool) return;
    const known = this.tasks.get(taskId);
    const kind: BackgroundTaskKind = envelope.task_type === 'monitor_mcp' ? 'monitor' : tool?.kind ?? known?.kind ?? 'shell';
    const description = str(envelope.description) ?? tool?.description ?? known?.description ?? tool?.command ?? '';
    this.put({
      taskId,
      kind,
      description,
      command: tool?.command ?? known?.command,
      status: known?.status ?? 'running',
      startedAt: known?.startedAt ?? this.now(),
      endedAt: known?.endedAt,
      summary: known?.summary,
      listed: known?.listed ?? envelope.is_backgrounded === true,
      settled: known?.settled ?? false,
    });
    if (toolUseId) this.toolUses.delete(toolUseId);
  }

  private liveSet(tasks: unknown): void {
    const live = new Set<string>();
    for (const item of Array.isArray(tasks) ? tasks : []) {
      const task = rec(item);
      const taskId = str(task?.task_id);
      if (!task || !taskId || task.ambient === true) continue;
      if (typeof task.task_type !== 'string' || !COMMAND_TASK_TYPES.has(task.task_type)) continue;
      live.add(taskId);
      const known = this.tasks.get(taskId);
      if (known) {
        // A task the CLI said ended stays ended; one that left and came back runs again.
        if (!known.settled) {
          known.status = 'running';
          delete known.endedAt;
        }
        known.listed = true;
        if (!known.description) known.description = str(task.description) ?? '';
        continue;
      }
      this.put({
        taskId,
        kind: task.task_type === 'monitor_mcp' ? 'monitor' : 'shell',
        description: str(task.description) ?? '',
        status: 'running',
        startedAt: this.now(),
        listed: true,
        settled: false,
      });
    }
    // A listed task that left the set has ended; how, the CLI may say next.
    for (const entry of this.tasks.values()) {
      if (!entry.listed || entry.status !== 'running' || live.has(entry.taskId)) continue;
      entry.status = 'completed';
      entry.endedAt = this.now();
    }
  }

  private updated(envelope: Record<string, unknown>): void {
    const entry = this.tasks.get(str(envelope.task_id) ?? '');
    const patch = rec(envelope.patch);
    if (!entry || !patch) return;
    const description = str(patch.description);
    if (description) entry.description = description;
    if (patch.is_backgrounded === true) entry.listed = true;
    const ended = endedStatus(patch.status);
    if (!ended) return;
    entry.status = ended;
    entry.settled = true;
    entry.endedAt = typeof patch.end_time === 'number' && Number.isFinite(patch.end_time) ? patch.end_time : entry.endedAt ?? this.now();
    const error = str(patch.error);
    if (error && !entry.summary) entry.summary = error;
  }

  private notified(envelope: Record<string, unknown>): void {
    const entry = this.tasks.get(str(envelope.task_id) ?? '');
    if (!entry) return;
    const ended = endedStatus(envelope.status);
    if (ended) {
      entry.status = ended;
      entry.settled = true;
      entry.endedAt ??= this.now();
    }
    const summary = str(envelope.summary);
    if (summary) entry.summary = summary;
  }

  private put(entry: Entry): void {
    this.tasks.delete(entry.taskId);
    this.tasks.set(entry.taskId, entry);
    if (this.tasks.size <= TASK_LIMIT) return;
    for (const [taskId, task] of this.tasks) {
      if (task.status === 'running') continue;
      this.tasks.delete(taskId);
      if (this.tasks.size <= TASK_LIMIT) return;
    }
  }

  private publish(): void {
    const listed: BackgroundTaskInfo[] = [];
    for (const { listed: isListed, settled: _settled, ...task } of this.tasks.values()) {
      if (isListed) listed.push(clampBackgroundTask(task));
    }
    const next = boundBackgroundTasks(listed);
    if (sameBackgroundTasks(next, this.shown)) return;
    this.shown = next;
    this.onChange(next);
  }
}
