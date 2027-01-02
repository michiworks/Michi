import type { DelegationAccessInput } from './delegationPolicy';

/**
 * Cross-machine reads and writes (docs/features/cross-machine-collaboration.md,
 * P0 and P1): what one Michi backend asks another over the saved connection,
 * and the answers. The target serves GET /api/peer/v1/capabilities, POST
 * /api/peer/v1/read and, for P1 and P2, POST /api/peer/v1/write, /request
 * and /replies (backend/src/routes/peer.ts); the caller is
 * backend/src/services/crossMachine.
 */

/** Bumped only by a change an older target cannot answer. */
export const PEER_PROTOCOL_VERSION = 1;

/** Machine-local policy for new incoming chats, Agent Runs and scheduled jobs. */
export interface CrossMachineSettings {
  requireApproval: boolean;
}

/** The read operations, named after the tools they serve. */
export const PEER_READ_OPERATIONS = [
  'list_workspaces', 'list_threads', 'search_messages', 'read_node', 'read_node_overview', 'inspect_pane', 'read_pane_output',
] as const;
export type PeerReadOperation = typeof PEER_READ_OPERATIONS[number];

export function isPeerReadOperation(value: unknown): value is PeerReadOperation {
  return typeof value === 'string' && (PEER_READ_OPERATIONS as readonly string[]).includes(value);
}

/**
 * Writes. P1: a message to a thread that already has a conversation, and a new
 * thread with its first message. P2: an Agent Run, and a scheduled job, in one
 * of the target's workspaces. New work asks the target's user first only when
 * that machine enables requireApproval. A target that lists any also answers /request (a write
 * by its request id) and /replies (the caller's reply queue); a caller sends
 * an operation only to a target whose handshake lists it.
 */
export type PeerWriteOperation = 'send_message' | 'start_thread' | 'start_run' | 'create_scheduled_job';
/**
 * The writes this build takes and lists in its handshake.
 */
export const PEER_WRITE_OPERATIONS: readonly PeerWriteOperation[] = ['send_message', 'start_thread', 'start_run', 'create_scheduled_job'];
export type PeerOperation = PeerReadOperation | PeerWriteOperation;

export function isPeerWriteOperation(value: unknown): value is PeerWriteOperation {
  return typeof value === 'string' && (PEER_WRITE_OPERATIONS as readonly string[]).includes(value);
}

export function isPeerOperation(value: unknown): value is PeerOperation {
  return isPeerReadOperation(value) || isPeerWriteOperation(value);
}

/** The target's handshake answer. */
export interface PeerCapabilitiesV1 {
  protocol: number;
  /** Stable across restarts: the target's data directory keeps it. */
  machineId: string;
  /** The target's host name, for display. */
  machineName: string;
  operations: PeerOperation[];
  /** Accepts every delegationAccessOf input. Absent: the old read/scoped_write/write Run schema. */
  runAccessTiers?: true;
}

export interface PeerReadRequestV1 {
  op: PeerReadOperation;
  /** The machine the caller means; a target with another id refuses. */
  machineId: string;
  /** The caller's connection to the target: the target writes every id it returns as `remote:<this>:<id>`. */
  callerConnectionId: string;
  args: Record<string, unknown>;
}

/** A workspace the caller may read on the target. Ids are in the caller's reference form. */
export interface PeerWorkspaceV1 {
  id: string;
  name: string;
  archived: boolean;
  threads: number;
}

/** One search match. Ids are in the caller's reference form. */
export interface PeerSearchRowV1 {
  workspaceId: string;
  workspaceName: string;
  nodeId: string;
  nodeTitle: string | null;
  messageId: string;
  role: string;
  snippet: string;
}

/**
 * ok: the read ran (text, workspaces or rows by operation); not_found: it ran
 * and found no such target; refused: the target may not be read (AI
 * navigation off, a temporary chat), worded in text; invalid: bad arguments.
 * busy / too_broad: the target's search limits.
 */
export type PeerReadStatus = 'ok' | 'not_found' | 'refused' | 'invalid' | 'busy' | 'too_broad';

export interface PeerReadResponseV1 {
  status: PeerReadStatus;
  text?: string;
  workspaces?: PeerWorkspaceV1[];
  rows?: PeerSearchRowV1[];
}

/**
 * What the caller found out about a saved connection: ready to read, an older
 * Michi without these reads (unsupported), not answering (unreachable), or
 * answering as a different machine than the one recorded (machine_changed).
 */
export type PeerReachability =
  | { status: 'ready'; connectionId: string; name: string; machineId: string; machineName: string; operations: PeerOperation[]; runAccessTiers?: true }
  | { status: 'unsupported' | 'unreachable' | 'machine_changed'; connectionId: string; name: string; reason: string };

// ── P1: writes, their records and the reply queue ──────────────────────────

/** Who asks: the caller's machine and thread. The target keys a write by (machineId, requestId). */
export interface PeerWriteSourceV1 {
  /** The caller's own machine id (machineIdentity), stable across restarts. */
  machineId: string;
  /** How the caller names itself ("Mac"), for the target's cards and captions. */
  machineName: string;
  /** The calling thread's id on the caller; the target only shows it. */
  nodeId: string;
  title: string;
  /** The message's hop (THREAD_WAKE_MAX_HOPS): the target's turn is this far from a person. */
  hop: number;
}

/**
 * start_run: what the Run is, named the target's way. The target resolves it
 * against its own workspace's delegation policy, agents and runtimes ("uses
 * the target machine's enabled capabilities"): the caller never sends a
 * runtime, model or permission policy. None given: the target's default for a
 * delegated Run there.
 */
export interface PeerRunArgsV1 {
  /** A task class of the target workspace's delegation policy. */
  taskClass?: string;
  /** A profile of the target workspace's delegation policy. */
  profile?: string;
  /** An agent enabled in the target workspace. */
  agentId?: string;
  /**
   * As spawn_agent takes it (read, worktree, folder, full; an older write
   * value too): the target checks it against its own rule.
   */
  access?: DelegationAccessInput;
  /** With worktree or folder: folders relative to the target workspace. */
  writable?: string[];
}

/**
 * create_scheduled_job: the job's fields as create_scheduled_job takes them
 * (name, schedule, permissions, thread mode, notify…), minus workspaceId,
 * which is args.workspaceId. The prompt is args.text. The target validates
 * them with its own scheduler before its user is asked.
 */
export type PeerScheduledJobArgsV1 = Record<string, unknown>;

export interface PeerWriteRequestV1 {
  op: PeerWriteOperation;
  /** The machine the caller means; a target with another id refuses. */
  machineId: string;
  callerConnectionId: string;
  /** Made and saved by the caller before it sends; the same id names the same write on every retry. */
  requestId: string;
  from: PeerWriteSourceV1;
  args: {
    /** send_message: the target's own node id. */
    nodeId?: string;
    /** start_thread, start_run, create_scheduled_job: the target's own workspace id. */
    workspaceId?: string;
    /** The message, the Run's task, or the job's prompt. */
    text: string;
    /** start_thread: the new thread's title; start_run: the Run's title. */
    title?: string;
    /** start_run only. */
    run?: PeerRunArgsV1;
    /** create_scheduled_job only. */
    job?: PeerScheduledJobArgsV1;
    /**
     * The answer comes back to the caller (its reply queue, /replies). For
     * start_run the answer is the Run's end; for create_scheduled_job it is
     * the job's creation (or the decline), not its runs.
     */
    replyReturns: boolean;
  };
}

/**
 * Where a write stands on the target. awaiting_approval: a new thread waits
 * for the user there; started: the turn for the message began (or is queued
 * behind the thread's running one); declined: the user there said no;
 * failed: it could not be done (detail says why).
 */
export type PeerWriteState = 'awaiting_approval' | 'started' | 'declined' | 'failed';

/** The thread a write reached, in the caller's reference form. */
export interface PeerThreadRefV1 {
  nodeId: string;
  title: string;
  workspaceName: string;
  /** The turn the message started there. */
  turnId: string;
}

/**
 * The Agent Run a start_run made, in the caller's reference form: runId is
 * `remote:<caller's connection>:<run id there>`, which inspect_pane,
 * read_pane_output and the caller's window open on the target.
 */
export interface PeerRunRefV1 {
  runId: string;
  title: string;
  workspaceName: string;
}

/** The scheduled job a create_scheduled_job made, in the caller's reference form. */
export interface PeerScheduledJobRefV1 {
  /** `remote:<caller's connection>:<job id there>`. */
  jobId: string;
  name: string;
  workspaceName: string;
  /** The target's own words for when it runs ("Every day at 9:00"). */
  schedule: string;
  /** Epoch ms of its first run there, when it has one. */
  nextRunAt: number | null;
}

/**
 * ok: the record (new or the one already there); conflict: the request id
 * names a different write; not_found (/request): no write has this id;
 * refused / invalid as for reads.
 */
export interface PeerWriteResponseV1 {
  status: 'ok' | 'conflict' | 'not_found' | 'refused' | 'invalid';
  requestId?: string;
  /** For start_run, started: the Run began; for create_scheduled_job, started: the job exists. */
  state?: PeerWriteState;
  /**
   * The thread, once there is one. start_run: the thread that holds the Run
   * there (one turn Michi wrote, the Run under it), once it exists.
   */
  thread?: PeerThreadRefV1;
  /** start_run, once the Run exists. */
  run?: PeerRunRefV1;
  /** create_scheduled_job, once the job exists. */
  job?: PeerScheduledJobRefV1;
  text?: string;
}

/** POST /peer/v1/request: one write, by the caller's request id. */
export interface PeerRequestStatusV1 {
  machineId: string;
  callerConnectionId: string;
  fromMachineId: string;
  requestId: string;
}

/**
 * How a write's answer ended on the target; `declined`: the user there said
 * no. A Run's end maps to these (completed, failed, cancelled, interrupted);
 * a job's creation is `completed`.
 */
export type PeerReplyOutcome = 'completed' | 'failed' | 'cancelled' | 'interrupted' | 'not_started' | 'declined';

/** One event of the caller's reply queue on the target. */
export interface PeerReplyEventV1 {
  /** Increasing on the target; the caller's cursor. */
  seq: number;
  requestId: string;
  outcome: PeerReplyOutcome;
  /** The thread; start_run: the one holding the Run, once it existed. */
  thread: PeerThreadRefV1 | null;
  /** start_run: the Run, once it existed. Absent from an older target. */
  run?: PeerRunRefV1 | null;
  /** create_scheduled_job: the job, once it existed. Absent from an older target. */
  job?: PeerScheduledJobRefV1 | null;
  /** The answer (a thread's reply, a Run's handoff), bounded; empty when there is none. */
  text: string;
  truncated: boolean;
  /** When the target recorded it. */
  at: number;
}

/**
 * POST /peer/v1/replies: the events after `after`. Passing `after` also
 * confirms every event up to it: the caller has recorded them, and the target
 * may drop them. A caller only ever passes what it has recorded.
 */
export interface PeerRepliesRequestV1 {
  machineId: string;
  callerConnectionId: string;
  fromMachineId: string;
  after: number;
}

export interface PeerRepliesResponseV1 {
  events: PeerReplyEventV1[];
}

/** What a card asks to create here. */
export type PeerApprovalKind = 'thread' | 'agent_run' | 'scheduled_job';

/**
 * Something new another machine asks to create here, as this machine's user
 * sees it (GET /api/peer-approvals). The card's head is by kind: "Start a
 * thread in <workspace>", "Start an agent in <workspace>", "Create a
 * scheduled job in <workspace>"; its detail is `text` (after `lead` when
 * there is one); its chip is `traits` joined with " · ".
 */
export interface PeerApprovalDto {
  /** `<source machine id>:<request id>`, the decision route's id. */
  id: string;
  /** Absent from an older backend: a thread. */
  kind?: PeerApprovalKind;
  /** This machine's name ("devbox"), for the card's head. */
  machineName: string;
  fromMachine: string;
  fromTitle: string;
  workspaceName: string;
  title: string;
  /** The first message, the Run's task or the job's prompt, as it will be used. */
  text: string;
  /** scheduled_job: when it runs ("Every day at 9:00"), shown before the prompt. */
  lead?: string;
  /**
   * The facts the user allows, in order: thread ["Kiro", "Ask"]; agent_run
   * ["Writes in its own worktree", "Kiro"]; scheduled_job ["Trust", "Notify"].
   * Absent from an older backend: [runtimeLabel, permissionLabel].
   */
  traits?: string[];
  /** The runtime and permission mode the new thread starts with ("Kiro", "Ask"). */
  runtimeLabel: string;
  permissionLabel: string;
  createdAt: number;
}
