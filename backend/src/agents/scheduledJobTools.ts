/**
 * Agent tools for the calling workspace's Scheduled Jobs: list, create,
 * update, run now and delete. Registered for chat threads on every runtime
 * (MCP for Kiro/Claude/Codex/Crew, built-in tools for Pi).
 *
 * The Scheduled window's assistant conversation gets the same tools through
 * assistantScheduledJobTool (assistant/tools.ts), across the user's workspaces.
 *
 * Boundaries enforced here, independent of runtime permission modes:
 *  - In a chat thread the workspace comes from the session binding, never
 *    from tool arguments, and a job in another workspace is reported as not
 *    found. The Scheduled window names a new job's workspace, which its
 *    caller checks against the user's own rules (system, archived and
 *    AI-navigation-off workspaces are refused); every card names it.
 *  - Updating, running now and deleting need an explicit, single-use approval
 *    from the user; pausing needs none. Creating asks when the user turned on
 *    Settings › Background › "Ask before agents create scheduled jobs"
 *    (deps.createNeedsApproval), and always in a turn that read content from
 *    outside the conversation (web pages, tool output, check-in material:
 *    services/turnTrust.ts), whose instructions a job would otherwise run
 *    unattended; otherwise the result carries the saved job so the
 *    conversation shows exactly what was scheduled. Trust/YOLO, "always
 *    allow" grants and session trust never approve a change that asks.
 *  - Agent Runs and the turn of a scheduled run itself are refused: nobody is
 *    there to approve, and a job must not create or start jobs.
 *  - A temporary chat (services/memory/temporaryChat.ts) creates no job and
 *    changes none but to pause it: the job would carry what was said there
 *    into runs that are ordinary conversations.
 *  - Inputs go through the same validation and limits as the Scheduled page.
 */

import {
  SCHEDULED_JOB_DEFAULTS,
  SCHEDULED_ONLY_KEPT_DAYS,
  SCHEDULED_ONLY_RETENTION,
  type ChatPermissionMode,
  type ScheduledJobDto,
  type ScheduledJobRunDto,
  type ScheduledJobSchedule,
  type ScheduledJobSessionMode,
  type ScheduledJobVisibility,
  type ScheduledJobsSchedulerStatus,
  plural,
  type UserInputApprovalFact,
} from "michi-shared";
import { getNode } from '../services/dbRepository';
import { createJobElsewhere } from '../services/crossMachine/crossMachineWrites';
import { crossMachineReference } from '../services/crossMachine/crossMachineReads';
import { computeNextRun, systemTimeZone } from "../services/scheduledJobs/schedule";
import {
  JobValidationError,
  ScheduledJobConflictError,
  ScheduledJobNotFoundError,
  type ScheduledJobScheduler,
} from "../services/scheduledJobs/scheduler";
import { getScheduledJobSettings } from "../services/scheduledJobs/settings";
import type { ParsedJobFields } from "../services/scheduledJobs/validation";
import { readOutsideContent, OUTSIDE_CONTENT_LINE } from "../services/turnTrust";
import { isTemporaryChat } from "../services/memory/temporaryChat";

import { askUserApprover, type HostApprovalRequest, type HostApprovalResult, type HostApprover } from "./hostApproval";
import { type ScheduledJobToolName } from "./scheduledJobToolNames";
import { declinedApprovalNext, type ApprovalPresentation, type AskUser } from "./singleUseApproval";
import { CodedToolError, codedErrorResult, jsonResult, type McpTextResult } from "./tools/types";

export { SCHEDULED_JOB_TOOL_NAMES, isScheduledJobToolName, type ScheduledJobToolName } from "./scheduledJobToolNames";

/** Session-bound identity of the calling thread. Never sourced from tool arguments. */
export interface ScheduledJobToolCaller {
  ownerUserId: string | null;
  workspaceId: string | null;
  nodeId: string | null;
  isAgentRun: boolean;
}

export type ScheduledJobApprovalAction = "create" | "update" | "run" | "delete";

/** A host approval (agents/hostApproval.ts) for one job change. */
export interface ScheduledJobApprovalRequest extends HostApprovalRequest {
  toolName: ScheduledJobToolName;
  action: ScheduledJobApprovalAction;
  jobName: string;
  /** One fact per line: schedule, permissions, thread mode…; the full prompt, when shown, comes last. */
  lines: string[];
}

export type ScheduledJobApprovalResult = HostApprovalResult;

export type ScheduledJobApprover = HostApprover<ScheduledJobApprovalRequest>;

type SchedulerApi = Pick<ScheduledJobScheduler,
  | "status" | "listJobs" | "getJob" | "listRuns" | "validateCreate" | "createJob"
  | "validateUpdate" | "updateJob" | "runNow" | "deleteJob" | "requirePromptJob">;

export interface ScheduledJobToolDeps {
  scheduler: SchedulerApi;
  /** True while the given thread's current turn is a scheduled run. */
  isScheduledRunNode(nodeId: string): boolean;
  workspaceName?(workspaceId: string): string | null;
  /** The Bot whose routine a job is. */
  botName?(jobId: string): string | null;
  /** The user's create-approval setting, read per call. Absent: creating asks. */
  createNeedsApproval?(): boolean;
  clock?: () => number;
  timeZone?: () => string;
}

let configuredDeps: ScheduledJobToolDeps | null = null;

/** Wired once at boot (server.ts); null when scheduling is off. Tests pass deps explicitly. */
export function configureScheduledJobTools(deps: ScheduledJobToolDeps | null): void {
  configuredDeps = deps;
}

export function scheduledJobScheduler(): SchedulerApi | null {
  return configuredDeps?.scheduler ?? null;
}

function toolError(error: unknown): McpTextResult {
  if (error instanceof CodedToolError) return codedErrorResult(error.code, error.message);
  if (error instanceof JobValidationError) return codedErrorResult("INVALID_ARGUMENT", error.message);
  if (error instanceof ScheduledJobNotFoundError) return codedErrorResult("NOT_FOUND", error.message);
  if (error instanceof ScheduledJobConflictError) return codedErrorResult("CONFLICT", error.message);
  throw error;
}

// ── Formatting ───────────────────────────────────────────────────────────────

function preview(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/**
 * A prompt as an approval card quotes it: whole, line breaks kept, since the
 * user approves exactly what will run. It is always the card's last line, so
 * the card can read a quoted text that runs over several lines to the end.
 */
function quotedPrompt(text: string): string {
  return `“${text.replace(/\r\n?/g, "\n").trim()}”`;
}

function intervalText(seconds: number): string {
  if (seconds % 86_400 === 0) return plural(seconds / 86_400, "day");
  if (seconds % 3_600 === 0) return plural(seconds / 3_600, "hour");
  if (seconds % 60 === 0) return plural(seconds / 60, "minute");
  return plural(seconds, "second");
}

function formatTime(ms: number, timeZone: string, withWeekday = false): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone, ...(withWeekday ? { weekday: "long" as const } : {}), year: "numeric", month: "short", day: "numeric",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "short",
    }).format(ms);
  } catch {
    return new Date(ms).toISOString();
  }
}

/** The local weekday of `ms` ("Thursday"): what "tomorrow" is checked against. */
function weekdayOf(ms: number, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone, weekday: "long" }).format(ms);
  } catch {
    return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long" }).format(ms);
  }
}

/**
 * How far a run is from now, to the minute, as the agent repeats it: "in 48m",
 * "in 7h48m", "in 31h48m", "in 3d 4h"; "now" once due. Hours run to two days,
 * so a "tomorrow" read a day late shows as the 30-odd hours it is.
 */
function fromNowText(ms: number, now: number): string {
  const total = Math.round((ms - now) / 60_000);
  if (total <= 0) return "now";
  if (total < 60) return `in ${total}m`;
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  if (hours < 48) return `in ${hours}h${rest ? `${String(rest).padStart(2, "0")}m` : ""}`;
  return `in ${Math.floor(hours / 24)}d${hours % 24 ? ` ${hours % 24}h` : ""}`;
}

/** A first or next run as an approval card says it: "Thursday, Nov 26, 2026, 09:00 GMT+9 (in 7h48m)". */
function runAtText(ms: number, timeZone: string, now: number): string {
  return `${formatTime(ms, timeZone, true)} (${fromNowText(ms, now)})`;
}

export function describeJobSchedule(schedule: ScheduledJobSchedule, localTimeZone: string): string {
  switch (schedule.kind) {
    case "every": return `Every ${intervalText(schedule.everySeconds)}`;
    case "cron": return `Cron "${schedule.expression}" in ${schedule.timezone ?? `${localTimeZone} (this computer's time zone)`}`;
    case "at": return `Once at ${formatTime(schedule.at, localTimeZone)}`;
  }
}

const PERMISSION_TEXT: Record<ChatPermissionMode, string> = {
  ask: "Ask: tool approvals wait for you, and the run pauses until you answer",
  trust: "Trust: tools run without asking for approval",
  yolo: "YOLO: tools run without asking, with full access where the agent supports it",
};

const SESSION_TEXT: Record<ScheduledJobSessionMode, string> = {
  fresh: "a new thread for each run",
  persistent: "one thread that every run continues",
};

const VISIBILITY_TEXT: Record<ScheduledJobVisibility, string> = {
  workspace: "in the workspace",
  scheduled: `only in Scheduled (Michi keeps the latest ${SCHEDULED_ONLY_RETENTION.maxRuns} runs from the past ${SCHEDULED_ONLY_KEPT_DAYS} days, at least ${SCHEDULED_ONLY_RETENTION.minRuns})`,
};

function visibilityOf(job: Pick<ScheduledJobDto, "visibility">): ScheduledJobVisibility {
  return job.visibility === "scheduled" ? "scheduled" : "workspace";
}

function minutes(seconds: number): string {
  return seconds % 60 === 0 ? plural(seconds / 60, "minute") : plural(seconds, "second");
}

// ── Agent-facing views ───────────────────────────────────────────────────────

interface Env {
  now: number;
  timeZone: string;
}

function scheduleTimeZone(schedule: ScheduledJobSchedule, env: Env): string {
  return schedule.kind === "cron" && schedule.timezone ? schedule.timezone : env.timeZone;
}

function timeView(ms: number | null, timeZone: string): { at: string; local: string } | null {
  return ms === null ? null : { at: new Date(ms).toISOString(), local: formatTime(ms, timeZone) };
}

/** A coming run: when, its local weekday, and how far away ("in 7h48m"), so the agent can say exactly when it fires. */
function nextRunView(ms: number | null, timeZone: string, now: number): { at: string; local: string; weekday: string; fromNow: string } | null {
  return ms === null ? null : { at: new Date(ms).toISOString(), local: formatTime(ms, timeZone), weekday: weekdayOf(ms, timeZone), fromNow: fromNowText(ms, now) };
}

/** The local time now, which the agent counts "tomorrow" from. */
function nowView(env: Env): { at: string; local: string; weekday: string } {
  return { at: new Date(env.now).toISOString(), local: formatTime(env.now, env.timeZone), weekday: weekdayOf(env.now, env.timeZone) };
}

function jobView(job: ScheduledJobDto, env: Env, full: boolean): Record<string, unknown> {
  const tz = scheduleTimeZone(job.schedule, env);
  return {
    jobId: job.id,
    name: job.name,
    state: job.activeRunId ? "running" : job.autoPaused ? "paused_after_failures" : job.enabled ? "active" : "paused",
    schedule: job.schedule,
    scheduleText: describeJobSchedule(job.schedule, env.timeZone),
    nextRun: nextRunView(job.nextRunAt, tz, env.now),
    lastRun: job.lastRunAt === null ? null : {
      ...timeView(job.lastRunAt, tz),
      status: job.lastStatus,
      ...(job.lastError ? { error: job.lastError } : {}),
    },
    runMode: job.runMode ?? "interactive",
    permissionMode: job.permissionMode,
    sessionMode: job.sessionMode,
    visibility: visibilityOf(job),
    notify: job.notify,
    timeoutSeconds: job.timeoutSeconds,
    ...(full ? { prompt: job.prompt } : { promptPreview: preview(job.prompt, 160) }),
    ...(job.runtimeId || job.modelId ? { agent: { runtimeId: job.runtimeId, modelId: job.modelId } } : {}),
  };
}

function runView(run: ScheduledJobRunDto, env: Env): Record<string, unknown> {
  return {
    runId: run.id,
    trigger: run.trigger,
    status: run.status,
    started: timeView(run.startedAt, env.timeZone),
    finished: timeView(run.finishedAt, env.timeZone),
    nodeId: run.nodeId,
    ...(run.scheduledOnly ? { scheduledOnly: true } : {}),
    ...(run.lateNote ? { late: run.lateNote } : {}),
    ...(run.summary ? { summary: run.summary } : {}),
    ...(run.error ? { error: run.error } : {}),
  };
}

function durationText(ms: number): string {
  const total = Math.max(0, Math.round(ms / 60_000));
  if (total < 60) return plural(total, "minute");
  const hours = Math.floor(total / 60);
  return total % 60 ? `${plural(hours, "hour")} ${plural(total % 60, "minute")}` : plural(hours, "hour");
}

/** Blocked executions hold every job's runs; the caller sees only the names of jobs it may see. */
function blockedNote(status: ScheduledJobsSchedulerStatus, env: Env, jobText: (jobId: string) => string): string | null {
  const blocked = status.blockedExecutions ?? [];
  if (!blocked.length) return null;
  const one = blocked.length === 1;
  const items = blocked.map((execution) => `${jobText(execution.jobId)}: blocked for ${durationText(env.now - execution.since)}`
    + (execution.releasesAt === undefined ? "" : `, releases automatically at ${formatTime(execution.releasesAt, env.timeZone)}`));
  return `New scheduled runs are on hold: ${one ? "an earlier run has" : `${blocked.length} earlier runs have`} not confirmed `
    + `${one ? "it" : "they"} stopped. ${items.join("; ")}. Runs resume when ${one ? "it is" : "all are"} released, or sooner `
    + "if the user checks the old Michi process and its agent have ended and confirms it on the Scheduled page.";
}

function schedulerNote(deps: ScheduledJobToolDeps, scope: JobScope, env: Env): string | undefined {
  const status = deps.scheduler.status();
  const jobText = (jobId: string): string => {
    let job: ScheduledJobDto;
    try { job = deps.scheduler.getJob(jobId); } catch (error) {
      if (error instanceof ScheduledJobNotFoundError) return "A deleted job";
      throw error;
    }
    if (!scope.sees(job)) return "A job in another workspace";
    const workspace = scope.workspaceOf?.(job);
    return `“${job.name}”${workspace ? ` in ${workspace.name}` : ""}`;
  };
  const notes = [blockedNote(status, env, jobText)];
  if (!status.active) notes.push("Another Michi instance on this computer schedules jobs right now; runs happen there.");
  else if (!status.serviceMode) notes.push("Jobs run only while Michi's backend is running. Turning on Settings → Background keeps it running.");
  return notes.filter(Boolean).join(" ") || undefined;
}

// ── Arguments ────────────────────────────────────────────────────────────────

const EDITABLE_FIELDS = ["name", "prompt", "schedule", "runMode", "sessionMode", "visibility", "permissionMode", "notify", "enabled", "timeoutSeconds"] as const;
type EditableField = typeof EDITABLE_FIELDS[number];

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Accept `at` as an ISO 8601 string (what models write) as well as epoch ms. */
function normalizeSchedule(value: unknown): unknown {
  const schedule = asRecord(value);
  if (schedule.kind !== "at" || typeof schedule.at !== "string") return value;
  const at = Date.parse(schedule.at);
  if (!Number.isFinite(at)) throw new CodedToolError("INVALID_ARGUMENT", "schedule.at must be an ISO 8601 date-time, e.g. 2026-10-17T09:00:00+09:00");
  return { kind: "at", at };
}

/** Only editable fields; workspaceId and agent profile fields are never taken from the agent. */
export function pickJobFields(args: Record<string, unknown>): Partial<Record<EditableField, unknown>> {
  const picked: Partial<Record<EditableField, unknown>> = {};
  for (const key of EDITABLE_FIELDS) {
    if (args[key] === undefined || args[key] === null) continue;
    picked[key] = key === "schedule" ? normalizeSchedule(args[key]) : args[key];
  }
  return picked;
}

function requireJobId(args: Record<string, unknown>): string {
  const id = typeof args.jobId === "string" ? args.jobId.trim() : "";
  if (!id) throw new CodedToolError("INVALID_ARGUMENT", "jobId is required");
  return id;
}

// ── Caller and ownership ─────────────────────────────────────────────────────

/** A workspace the Scheduled window's agent may schedule in. */
export interface ScheduleWorkspace {
  id: string;
  name: string;
}

/** Why it may not: a tool error code ("INVALID_ARGUMENT", "NAVIGATION_DISABLED"…) and a message for the agent. */
export interface ScheduleWorkspaceRefusal {
  refused: string;
  message: string;
}

/**
 * The Scheduled window's assistant conversation. It has no workspace of its
 * own (it lives in the assistant's hidden one), so each new job names its
 * workspace and an existing job is reached through its own. Session-bound
 * like ScheduledJobToolCaller; only the workspace a job goes in comes from
 * the arguments, and `workspace` decides whether the agent may use it.
 */
export interface AssistantScheduledJobCaller {
  ownerUserId: string | null;
  nodeId: string | null;
  /**
   * The user's rules for one workspace: it exists for this owner, is not a
   * system workspace and lets AI navigate it; `create` also refuses an
   * archived one, whose existing jobs stay reachable.
   */
  workspace(workspaceId: string, use: "create" | "existing"): ScheduleWorkspace | ScheduleWorkspaceRefusal;
}

/** Which jobs a caller sees and where a new one goes. */
interface JobScope {
  nodeId: string;
  /** The checked workspace for a new job. Throws CodedToolError when the caller may not use it. */
  createWorkspace(args: Record<string, unknown>): { id: string; name: string | null };
  /** True for a job the caller may see and change; any other reads as missing. */
  sees(job: ScheduledJobDto): boolean;
  /** The jobs a list call returns (the assistant may name one workspace). */
  listFilter(args: Record<string, unknown>): (job: ScheduledJobDto) => boolean;
  /** Approval-card lines naming an existing job's workspace; none where the session has one. */
  workspaceLines(job: ScheduledJobDto): string[];
  /** Names each listed job's workspace (the assistant works across workspaces). */
  workspaceOf?(job: ScheduledJobDto): ScheduleWorkspace | null;
}

/** A chat thread: its own workspace, from the session binding. */
function chatScope(caller: ScheduledJobToolCaller, deps: ScheduledJobToolDeps): JobScope {
  if (caller.isAgentRun) {
    throw new CodedToolError("UNSUPPORTED", "scheduled jobs can be managed only from chat threads, not Agent Runs");
  }
  if (!caller.nodeId || !caller.workspaceId) {
    throw new CodedToolError("SOURCE_UNAVAILABLE", "this session is not yet bound to a chat thread in a workspace");
  }
  if (deps.isScheduledRunNode(caller.nodeId)) {
    throw new CodedToolError("UNSUPPORTED", "scheduled jobs cannot be managed from inside a scheduled run");
  }
  const workspaceId = caller.workspaceId;
  const own = (job: ScheduledJobDto) => job.workspaceId === workspaceId;
  return {
    nodeId: caller.nodeId,
    createWorkspace: () => ({ id: workspaceId, name: deps.workspaceName?.(workspaceId) ?? null }),
    sees: own,
    listFilter: () => own,
    workspaceLines: () => [],
  };
}

/** The Scheduled window: any workspace the user lets it use, named per job. */
function assistantScope(caller: AssistantScheduledJobCaller): JobScope {
  if (!caller.nodeId) {
    throw new CodedToolError("SOURCE_UNAVAILABLE", "this session is not yet bound to its conversation");
  }
  const resolve = (workspaceId: string, use: "create" | "existing"): ScheduleWorkspace => {
    const found = caller.workspace(workspaceId, use);
    if ("refused" in found) throw new CodedToolError(found.refused, found.message);
    return found;
  };
  const usable = (job: ScheduledJobDto): ScheduleWorkspace | null => {
    const found = caller.workspace(job.workspaceId, "existing");
    return "refused" in found ? null : found;
  };
  return {
    nodeId: caller.nodeId,
    createWorkspace: (args) => {
      const id = typeof args.workspaceId === "string" ? args.workspaceId.trim() : "";
      if (!id) throw new CodedToolError("INVALID_ARGUMENT", "workspaceId is required: the workspace the job runs in, from list_workspaces");
      return resolve(id, "create");
    },
    sees: (job) => usable(job) !== null,
    listFilter: (args) => {
      const id = typeof args.workspaceId === "string" ? args.workspaceId.trim() : "";
      if (!id) return (job) => usable(job) !== null;
      const workspace = resolve(id, "existing");
      return (job) => job.workspaceId === workspace.id;
    },
    workspaceLines: (job) => [`Workspace: ${resolve(job.workspaceId, "existing").name}`],
    workspaceOf: usable,
  };
}

/** A job the caller may not see is indistinguishable from a missing one. */
function ownJob(deps: ScheduledJobToolDeps, scope: JobScope, jobId: string): ScheduledJobDto {
  deps.scheduler.requirePromptJob(jobId);
  const job = deps.scheduler.getJob(jobId);
  if (!scope.sees(job)) throw new ScheduledJobNotFoundError("Scheduled job not found");
  return job;
}

// ── Approval texts ───────────────────────────────────────────────────────────

function createLines(fields: ParsedJobFields, env: Env, workspace: string | null): string[] {
  const tz = scheduleTimeZone(fields.schedule, env);
  const next = fields.enabled ? computeNextRun(fields.schedule, env.now) : null;
  return [
    ...(workspace ? [`Workspace: ${workspace}`] : []),
    `Schedule: ${describeJobSchedule(fields.schedule, env.timeZone)}`
      + (fields.enabled ? (next !== null ? `, first run ${runAtText(next, tz, env.now)}` : "") : " (starts paused)"),
    `Run mode: ${fields.runMode === "unattended" ? "Unattended" : "Interactive"}`,
    `Permissions: ${PERMISSION_TEXT[fields.permissionMode]}`,
    `Thread: ${SESSION_TEXT[fields.sessionMode]}`,
    `Runs show: ${VISIBILITY_TEXT[fields.visibility]}`,
    `Notify: ${notifyText(fields.notify)}`,
    `Time limit: ${minutes(fields.timeoutSeconds)} per run`,
    `Prompt: ${quotedPrompt(fields.prompt)}`,
  ];
}

// ── Approval cards ───────────────────────────────────────────────────────────
// What the card draws beside the texts above (UserInputApproval): short facts
// as chips, a weekly time as a week strip, the prompt folded. A setting equal
// to what a job gets unnamed is left out; what it may do without asking and
// its workspace never are (owner 2027-01-01). The texts stay the question,
// whole, for cards and notices that read only it.

/** `M H * * DOW`: one time on every day (`*`), a range (`1-5`) or a list of weekdays. */
const WEEKLY_CRON = /^(\d{1,2}) (\d{1,2}) \* \* (\*|[0-7]-[0-7]|[0-7](?:,[0-7])*)$/;

const pad2 = (n: number) => String(n).padStart(2, "0");

/** The zone's short name at `ms` ("GMT+9", "PST"). */
function zoneName(ms: number, timeZone: string): string | undefined {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short" }).formatToParts(ms).find((part) => part.type === "timeZoneName")?.value;
  } catch {
    return undefined;
  }
}

/** A cron schedule that runs at one time on some weekdays, as the week strip draws it. */
function weekOf(schedule: ScheduledJobSchedule, env: Env): ApprovalPresentation["week"] {
  if (schedule.kind !== "cron") return undefined;
  const match = WEEKLY_CRON.exec(schedule.expression.trim());
  if (!match) return undefined;
  const minute = Number(match[1]);
  const hour = Number(match[2]);
  if (minute > 59 || hour > 23) return undefined;
  const field = match[3];
  let days: number[];
  if (field === "*") days = [0, 1, 2, 3, 4, 5, 6];
  else if (field.includes("-")) {
    const [from, to] = field.split("-").map(Number);
    if (from > to) return undefined;
    days = Array.from({ length: to - from + 1 }, (_, i) => from + i);
  } else days = field.split(",").map(Number);
  const zone = zoneName(env.now, scheduleTimeZone(schedule, env));
  return { days: [...new Set(days.map((day) => day % 7))].sort((a, b) => a - b), time: `${pad2(hour)}:${pad2(minute)}`, ...(zone ? { zone } : {}) };
}

/** A schedule the week strip cannot draw; one at a clock time carries its zone as the rest of the fact, which the card shows where it is not the viewer's. */
function scheduleFact(schedule: ScheduledJobSchedule, env: Env): UserInputApprovalFact {
  const zoned = (strong: string, ms: number): UserInputApprovalFact => {
    const timeZone = scheduleTimeZone(schedule, env);
    return { icon: "schedule", strong, text: zoneName(ms, timeZone) ?? timeZone };
  };
  switch (schedule.kind) {
    case "every": return { icon: "schedule", text: `Every ${intervalText(schedule.everySeconds)}` };
    case "cron": return zoned(`Cron ${schedule.expression}`, env.now);
    case "at": return zoned(`Once at ${new Intl.DateTimeFormat("en-US", {
      timeZone: env.timeZone, year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).format(schedule.at)}`, schedule.at);
  }
}

/** The calendar day of `ms` in `timeZone`, to tell today and tomorrow apart. */
function dayKey(ms: number, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

/** "today", "tomorrow" or the weekday ("Mon"), with the time unless the schedule beside it says it. */
function firstRunText(ms: number, timeZone: string, env: Env, withTime: boolean): string {
  const day = dayKey(ms, timeZone);
  const word = day === dayKey(env.now, timeZone) ? "today"
    : day === dayKey(env.now + 86_400_000, timeZone) ? "tomorrow"
      : new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", month: "short", day: "numeric" }).format(ms);
  const time = withTime ? ` ${new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(ms)}` : "";
  return `First run ${word}${time}, ${fromNowText(ms, env.now)}`;
}

const PERMISSION_CHIP: Record<ChatPermissionMode, UserInputApprovalFact> = {
  ask: { icon: "permissions", strong: "Ask", text: "waits for your approvals" },
  trust: { icon: "permissions", strong: "Trust", text: "runs tools without asking", tone: "warn" },
  yolo: { icon: "permissions", strong: "YOLO", text: "full access, without asking", tone: "danger" },
};

const THREAD_CHIP: Record<ScheduledJobSessionMode, string> = {
  fresh: "New thread each run",
  persistent: "One thread",
};

function workspaceChip(name: string | null | undefined): UserInputApprovalFact[] {
  return name ? [{ icon: "workspace", text: name }] : [];
}

/** The thread mode a job gets unnamed: the user's own default when they chose one. Null when the settings cannot be read. */
function unnamedSessionMode(): ScheduledJobSessionMode | null {
  try {
    return getScheduledJobSettings().sessionMode;
  } catch {
    return null;
  }
}

/** What a run may do, then each setting that is not what a job gets unnamed, then where it runs. */
function settingFacts(job: Pick<ScheduledJobDto, "permissionMode" | "sessionMode" | "notify" | "timeoutSeconds" | "runMode" | "visibility">,
  workspace: string | null | undefined): UserInputApprovalFact[] {
  const facts: UserInputApprovalFact[] = [PERMISSION_CHIP[job.permissionMode]];
  const runMode = job.runMode ?? "interactive";
  if (runMode !== SCHEDULED_JOB_DEFAULTS.runMode) facts.push({ icon: "schedule", text: "Unattended" });
  if (job.sessionMode !== unnamedSessionMode()) facts.push({ icon: "thread", text: THREAD_CHIP[job.sessionMode] });
  if (visibilityOf(job) !== SCHEDULED_JOB_DEFAULTS.visibility) facts.push({ icon: "visibility", text: "Scheduled only" });
  if (job.notify !== SCHEDULED_JOB_DEFAULTS.notify) facts.push({ icon: "notify", text: "No notification" });
  if (job.timeoutSeconds !== SCHEDULED_JOB_DEFAULTS.timeoutSeconds) facts.push({ icon: "time-limit", text: minutes(job.timeoutSeconds) });
  return [...facts, ...workspaceChip(workspace)];
}

function createPresentation(fields: ParsedJobFields, env: Env, workspace: string | null, note: string | undefined): ApprovalPresentation {
  const tz = scheduleTimeZone(fields.schedule, env);
  const week = weekOf(fields.schedule, env);
  const next = fields.enabled ? computeNextRun(fields.schedule, env.now) : null;
  const facts: UserInputApprovalFact[] = [
    ...(week ? [] : [scheduleFact(fields.schedule, env)]),
    ...(!fields.enabled ? [{ icon: "next" as const, text: "Starts paused" }]
      : next !== null ? [{ icon: "next" as const, text: firstRunText(next, tz, env, !week && fields.schedule.kind !== "at") }] : []),
    ...settingFacts(fields, workspace),
  ];
  return { verb: "Create", subject: fields.name, ...(week ? { week } : {}), facts, body: { text: fields.prompt.trim() }, ...(note ? { note } : {}) };
}

function runPresentation(job: ScheduledJobDto, workspace: string | null | undefined): ApprovalPresentation {
  return {
    verb: "Run",
    subject: job.name,
    facts: settingFacts(job, workspace),
    body: { text: job.prompt.trim() },
  };
}

function deletePresentation(job: ScheduledJobDto, workspace: string | null | undefined): ApprovalPresentation {
  const removes = (text: string): UserInputApprovalFact => ({ icon: "removes", text, tone: "danger" });
  return {
    danger: true,
    verb: "Delete",
    subject: job.name,
    facts: [
      removes("The job"),
      removes("Its run history"),
      visibilityOf(job) === "scheduled" ? removes("Its runs' threads") : { icon: "thread", text: "Its threads stay" },
      ...workspaceChip(workspace),
    ],
  };
}

function notifyText(notify: boolean): string {
  return notify ? "when each run finishes" : "off";
}

/**
 * One `Label: before → after` line per changed field, so the user approves a
 * change knowing what it replaces (the ask card draws these as a before/after
 * pair). The current permissions follow when they stay as they are; a changed
 * prompt comes last, whole.
 */
function updateLines(job: ScheduledJobDto, patch: Partial<ParsedJobFields>, env: Env): string[] {
  const lines: string[] = [];
  const change = (label: string, before: string, after: string) => lines.push(`${label}: ${before} → ${after}`);
  const status = (enabled: boolean) => (enabled ? "on" : "paused");
  if (patch.name !== undefined) change("Name", job.name, patch.name);
  if (patch.schedule !== undefined) {
    const next = (patch.enabled ?? job.enabled) ? computeNextRun(patch.schedule, env.now) : null;
    change("Schedule", describeJobSchedule(job.schedule, env.timeZone),
      describeJobSchedule(patch.schedule, env.timeZone) + (next !== null ? `, next run ${runAtText(next, scheduleTimeZone(patch.schedule, env), env.now)}` : ""));
  }
  if (patch.enabled !== undefined) change("Status", status(job.enabled), status(patch.enabled));
  if (patch.runMode !== undefined) change("Run mode", job.runMode === "unattended" ? "Unattended" : "Interactive", patch.runMode === "unattended" ? "Unattended" : "Interactive");
  if (patch.permissionMode !== undefined) change("Permissions", PERMISSION_TEXT[job.permissionMode], PERMISSION_TEXT[patch.permissionMode]);
  if (patch.sessionMode !== undefined) change("Thread", SESSION_TEXT[job.sessionMode], SESSION_TEXT[patch.sessionMode]);
  if (patch.visibility !== undefined) change("Runs show", VISIBILITY_TEXT[visibilityOf(job)], VISIBILITY_TEXT[patch.visibility]);
  if (patch.notify !== undefined) change("Notify", notifyText(job.notify), notifyText(patch.notify));
  if (patch.timeoutSeconds !== undefined) {
    change("Time limit", `${minutes(job.timeoutSeconds)} per run`, `${minutes(patch.timeoutSeconds)} per run`);
  }
  if (patch.permissionMode === undefined) lines.push(`Permissions (unchanged): ${PERMISSION_TEXT[job.permissionMode]}`);
  if (patch.prompt !== undefined) change("Prompt", quotedPrompt(job.prompt), quotedPrompt(patch.prompt));
  return lines;
}

function runLines(job: ScheduledJobDto): string[] {
  return [
    `Run mode: ${job.runMode === "unattended" ? "Unattended" : "Interactive"}`,
    `Permissions: ${PERMISSION_TEXT[job.permissionMode]}`,
    `Thread: ${SESSION_TEXT[job.sessionMode]}`,
    `Prompt: ${quotedPrompt(job.prompt)}`,
  ];
}

function deleteLines(job: ScheduledJobDto): string[] {
  return [visibilityOf(job) === "scheduled"
    ? "Removes the job, its run history and its runs' threads, which show only in Scheduled."
    : "Removes the job and its run history. Threads it already created stay."];
}

function declined(approval: Exclude<ScheduledJobApprovalResult, { approved: true }>, what: string): McpTextResult {
  if (approval.reason === "unavailable") {
    return codedErrorResult("APPROVAL_UNAVAILABLE", `this runtime cannot ask the user for approval; ${what}`);
  }
  return jsonResult({
    status: "declined",
    ...(approval.note ? { userNote: approval.note } : {}),
    next: declinedApprovalNext(approval.reason, what),
  });
}

// ── Tool entry point ─────────────────────────────────────────────────────────

export async function scheduledJobTool(
  name: ScheduledJobToolName,
  caller: ScheduledJobToolCaller,
  rawArgs: unknown,
  approve: ScheduledJobApprover,
  deps: ScheduledJobToolDeps | null = configuredDeps,
): Promise<McpTextResult> {
  const args = asRecord(rawArgs);
  // Only another machine's workspace routes elsewhere: a local workspaceId is still ignored (the session's workspace wins).
  if (name === 'create_scheduled_job' && crossMachineReference(args.workspaceId)) {
    if (caller.nodeId && deps?.isScheduledRunNode(caller.nodeId)) return codedErrorResult('UNSUPPORTED', 'scheduled jobs cannot be managed from inside a scheduled run');
    return createJobElsewhere(caller, args);
  }
  return runTool(name, (d) => chatScope(caller, d), rawArgs, approve, deps);
}

/**
 * The same tools for the Scheduled window's assistant conversation: a new
 * job names its workspace (checked by `caller.workspace`), and every approval
 * card names the job's workspace. All other boundaries are the chat
 * version's: single-use approval for updating, running and deleting (and for
 * creating when the user asks for it), maintenance jobs invisible, the
 * scheduler's own validation.
 */
export async function assistantScheduledJobTool(
  name: ScheduledJobToolName,
  caller: AssistantScheduledJobCaller,
  rawArgs: unknown,
  approve: ScheduledJobApprover,
  deps: ScheduledJobToolDeps | null = configuredDeps,
): Promise<McpTextResult> {
  const args = asRecord(rawArgs);
  if (name === 'create_scheduled_job' && crossMachineReference(args.workspaceId)) {
    return createJobElsewhere({ ...caller, workspaceId: caller.nodeId ? getNode(caller.nodeId)?.workspace_id ?? null : null, isAgentRun: false, assistant: true }, args);
  }
  return runTool(name, () => assistantScope(caller), rawArgs, approve, deps);
}

async function runTool(
  name: ScheduledJobToolName,
  scopeOf: (deps: ScheduledJobToolDeps) => JobScope,
  rawArgs: unknown,
  approve: ScheduledJobApprover,
  deps: ScheduledJobToolDeps | null,
): Promise<McpTextResult> {
  if (!deps) return codedErrorResult("UNAVAILABLE", "scheduled jobs are not available on this server");
  const args = asRecord(rawArgs);
  const env: Env = { now: (deps.clock ?? Date.now)(), timeZone: (deps.timeZone ?? systemTimeZone)() };
  try {
    const scope = scopeOf(deps);
    switch (name) {
      case "list_scheduled_jobs": return listJobs(deps, scope, args, env);
      case "create_scheduled_job": return await createJob(deps, scope, args, env, approve);
      case "update_scheduled_job": return await updateJob(deps, scope, args, env, approve);
      case "run_scheduled_job": return await runJob(deps, scope, args, approve);
      case "delete_scheduled_job": return await deleteJob(deps, scope, args, approve);
    }
  } catch (error) {
    return toolError(error);
  }
}

/** A job as the agent sees it; across workspaces, with the workspace it belongs to. */
function scopedJobView(deps: ScheduledJobToolDeps, scope: JobScope, job: ScheduledJobDto, env: Env, full: boolean): Record<string, unknown> {
  const workspace = scope.workspaceOf?.(job), bot = deps.botName?.(job.id);
  const view = { ...jobView(job, env, full), ...(workspace ? { workspace } : {}) };
  if (!bot) return view;
  // What the row kept from its creation is not what a run uses: that follows the Bot (bots/work/routines.ts prepare).
  const { agent: _agent, permissionMode: _permissions, ...own } = view as Record<string, unknown>;
  return { ...own, routineOfBot: bot, runsWith: "the Bot's own model and permissions" };
}

function listJobs(deps: ScheduledJobToolDeps, scope: JobScope, args: Record<string, unknown>, env: Env): McpTextResult {
  const note = schedulerNote(deps, scope, env);
  if (typeof args.jobId === "string" && args.jobId.trim()) {
    const job = ownJob(deps, scope, args.jobId.trim());
    const runs = deps.scheduler.listRuns(job.id).slice(0, 10).map((run) => runView(run, env));
    return jsonResult({ job: scopedJobView(deps, scope, job, env, true), recentRuns: runs, ...(note ? { note } : {}) });
  }
  const jobs = deps.scheduler.listJobs().filter(scope.listFilter(args));
  return jsonResult({
    timeZone: env.timeZone,
    now: nowView(env),
    count: jobs.length,
    jobs: jobs.map((job) => scopedJobView(deps, scope, job, env, false)),
    ...(note ? { note } : {}),
    next: jobs.length > 0 ? "Pass jobId to see one job's full prompt and recent runs." : undefined,
  });
}

const OUTSIDE_CONTENT_NOTE = "This conversation read outside content";

/** A note goes before the quoted prompt, which must stay the last line (the card reads it to the end). */
function withNote(lines: string[], note: string | undefined): string[] {
  if (!note) return lines;
  const last = lines.length - 1;
  return last >= 0 && lines[last].startsWith("Prompt: ") ? [...lines.slice(0, last), note, lines[last]] : [...lines, note];
}

/** A temporary chat's job would carry what was said in it into runs that are ordinary conversations. */
function refuseInTemporaryChat(scope: JobScope, what: string): void {
  if (isTemporaryChat(scope.nodeId)) {
    throw new CodedToolError("UNSUPPORTED", `This is a temporary chat: a scheduled job would carry what was said here into other conversations, so ${what}.`);
  }
}

async function createJob(
  deps: ScheduledJobToolDeps, scope: JobScope, args: Record<string, unknown>, env: Env, approve: ScheduledJobApprover,
): Promise<McpTextResult> {
  refuseInTemporaryChat(scope, "no job was created");
  const workspace = scope.createWorkspace(args);
  const input = { ...pickJobFields(args), workspaceId: workspace.id };
  // Validate first so the user is never asked to approve something invalid,
  // and so the card shows the saved values (defaults applied).
  const fields = deps.scheduler.validateCreate(input);
  // Missing setting reads as "ask": only an explicit off skips the card, and never in a turn that read outside content.
  const setting = deps.createNeedsApproval?.() !== false;
  const asks = setting || readOutsideContent(scope.nodeId);
  if (asks) {
    const approval = await approve({
      toolName: "create_scheduled_job",
      action: "create",
      jobName: fields.name,
      title: `Create scheduled job “${fields.name}”?`,
      lines: withNote(createLines(fields, env, workspace.name), setting ? undefined : OUTSIDE_CONTENT_LINE),
      approveLabel: "Create",
      presentation: createPresentation(fields, env, workspace.name, setting ? undefined : OUTSIDE_CONTENT_NOTE),
    });
    if (!approval.approved) return declined(approval, "no job was created");
    // The approval may have waited minutes: the workspace must still take jobs from this caller.
    scope.createWorkspace(args);
  }
  const job = deps.scheduler.createJob(input);
  const note = schedulerNote(deps, scope, env);
  return jsonResult({
    status: "created",
    now: nowView(env),
    job: scopedJobView(deps, scope, job, env, false),
    ...(note ? { note } : {}),
    ...(asks ? {} : {
      next: "Created without asking (the user's setting). Tell the user what you scheduled: its name, schedule and first run "
        + "(job.nextRun: weekday, local time and how far away), permissions and thread mode. They can change or delete it on the Scheduled page.",
    }),
  });
}

async function updateJob(
  deps: ScheduledJobToolDeps, scope: JobScope, args: Record<string, unknown>, env: Env, approve: ScheduledJobApprover,
): Promise<McpTextResult> {
  const jobId = requireJobId(args);
  const job = ownJob(deps, scope, jobId);
  const patch = pickJobFields(args);
  if (Object.keys(patch).length === 0) throw new CodedToolError("INVALID_ARGUMENT", "pass at least one field to change");
  const changed = deps.scheduler.validateUpdate(job.id, patch);
  const keys = Object.keys(changed);
  if (keys.length === 0) return jsonResult({ status: "unchanged", now: nowView(env), job: scopedJobView(deps, scope, job, env, false) });
  // Pausing only reduces what runs unattended, so it needs no approval.
  const pauseOnly = keys.length === 1 && changed.enabled === false;
  if (!pauseOnly) {
    refuseInTemporaryChat(scope, "the job was not changed");
    const approval = await approve({
      toolName: "update_scheduled_job",
      action: "update",
      jobName: job.name,
      title: `Change scheduled job “${job.name}”?`,
      lines: [...scope.workspaceLines(job), ...updateLines(job, changed, env)],
      approveLabel: "Save changes",
      // The before → after lines are the card's body; the subject names the receipt.
      presentation: { verb: "Change", subject: job.name },
    });
    if (!approval.approved) return declined(approval, "the job was not changed");
    // The approval may have waited minutes: the job must still be ours.
    ownJob(deps, scope, jobId);
  }
  const updated = deps.scheduler.updateJob(job.id, changed);
  return jsonResult({ status: pauseOnly ? "paused" : "updated", now: nowView(env), job: scopedJobView(deps, scope, updated, env, false) });
}

/** The workspace an existing job's card names: every card says where the job runs. */
function workspaceNameOf(deps: ScheduledJobToolDeps, scope: JobScope, job: ScheduledJobDto): string | null {
  return scope.workspaceOf?.(job)?.name ?? deps.workspaceName?.(job.workspaceId) ?? null;
}

async function runJob(
  deps: ScheduledJobToolDeps, scope: JobScope, args: Record<string, unknown>, approve: ScheduledJobApprover,
): Promise<McpTextResult> {
  const jobId = requireJobId(args);
  const job = ownJob(deps, scope, jobId);
  if (job.activeRunId) throw new ScheduledJobConflictError("This job is already running");
  const approval = await approve({
    toolName: "run_scheduled_job",
    action: "run",
    jobName: job.name,
    title: `Run scheduled job “${job.name}” now?`,
    lines: [...scope.workspaceLines(job), ...runLines(job)],
    approveLabel: "Run now",
    presentation: runPresentation(job, workspaceNameOf(deps, scope, job)),
  });
  if (!approval.approved) return declined(approval, "nothing was started");
  ownJob(deps, scope, jobId);
  const run = await deps.scheduler.runNow(jobId);
  return jsonResult({
    status: "started",
    runId: run.id,
    next: `The run opens ${visibilityOf(job) === "scheduled" ? "only in Scheduled" : "in the job's workspace"}. Call list_scheduled_jobs with this jobId later to see its result; do not wait in a loop.`,
  });
}

async function deleteJob(
  deps: ScheduledJobToolDeps, scope: JobScope, args: Record<string, unknown>, approve: ScheduledJobApprover,
): Promise<McpTextResult> {
  const jobId = requireJobId(args);
  const job = ownJob(deps, scope, jobId);
  const approval = await approve({
    toolName: "delete_scheduled_job",
    action: "delete",
    jobName: job.name,
    title: `Delete scheduled job “${job.name}”?`,
    lines: [...scope.workspaceLines(job), ...deleteLines(job)],
    approveLabel: "Delete",
    presentation: deletePresentation(job, workspaceNameOf(deps, scope, job)),
  });
  if (!approval.approved) return declined(approval, "the job was not deleted");
  ownJob(deps, scope, jobId);
  deps.scheduler.deleteJob(jobId);
  return jsonResult({ status: "deleted", jobId });
}

// ── Approvers ────────────────────────────────────────────────────────────────

/**
 * Approval through the runtime's Michi-owned ask_user channel (Kiro, Claude,
 * Codex, Crew), under the "Schedule" header; see agents/hostApproval.ts.
 */
export function askUserScheduledJobApprover(askUser: AskUser | undefined): ScheduledJobApprover {
  return askUserApprover<ScheduledJobApprovalRequest>(askUser, "Schedule");
}
