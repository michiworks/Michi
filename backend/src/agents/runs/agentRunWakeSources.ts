/**
 * The wakes Agent Runs owe Parent chats, as wake sources for the wake
 * dispatcher (services/wakes/wakeSources.ts WakeSource; server.ts registers
 * them from AgentRunAssembly.wakeSources()):
 *
 * - run_end: a wake Watch of a Parent chat fired (its wakes row is owed by
 *   AgentRunsRepository.fireWatch; source_ref is the Watch id). The prompt is
 *   rendered at delivery from the Watch's member Runs.
 * - run_question: a Run such a Watch holds stopped for a task answer
 *   (AgentRunWatchCoordinator.attendWaiting; source_ref is
 *   `<runId>:<interactionId>`).
 *
 * Neither is withdrawn by a Stop of the turn that set the Watch: a stopped
 * turn leaves its Runs as they are, and whether the Watch fired a second
 * before or after the Stop must not decide whether their results arrive.
 *
 * The wake turn keeps its prompt as its user message, marked
 * `agentRunWake`: windows draw it as one line, and Resume of an interrupted
 * wake turn carries it on. Ports only: no database, wakes or ChatHub import.
 */
import type { AgentRunDtoV1, AgentRunInteractionDtoV1, AgentRunWatchDtoV1, DurableMessageMetadata } from 'michi-shared';
import { lastDeniedRunPermission, withPermissionDenial } from './agentRunPermissionReview';
import { compactResultHandoff } from './resultBundle';
import { describeGitHandoff, parentGitHandoff, type ResolveRunGitHandoff } from './runGitHandoff';
import type { AgentRunRepositoryPort } from './ports';

/** The fields of a wakes row these sources read (services/wakes/wakeStore.ts WakeRecord). */
interface AgentRunWakeRow {
  ownerUserId: string | null;
  sourceRef: string;
}

type AgentRunWakeVerdict = { state: 'withdrawn' | 'undeliverable'; detail: string };

interface AgentRunRenderedWake {
  text: string;
  displayText: string;
  userMetadata: DurableMessageMetadata;
}

/** A wake source as the wake dispatcher takes it (services/wakes/wakeSources.ts WakeSource). */
export interface AgentRunWakeSource {
  kind: 'run_end' | 'run_question';
  enabled(): boolean;
  withdrawOnCallerStop: false;
  stillWanted(wake: AgentRunWakeRow): AgentRunWakeVerdict | null;
  render(wake: AgentRunWakeRow): Promise<AgentRunRenderedWake | AgentRunWakeVerdict>;
}

type HandoffRepository = Pick<AgentRunRepositoryPort, 'latestPermissionDenial' | 'listInteractions'>;

interface AgentRunWakeSourceDeps {
  /** Agent Runs are on: while off, the dispatcher parks these wakes. */
  enabled(): boolean;
  repository: Pick<AgentRunRepositoryPort, 'getWatch' | 'getRun' | 'listInteractions' | 'latestPermissionDenial'>;
  gitHandoff?: ResolveRunGitHandoff;
}

/** Each member Run's compact result (or its status), Git handoff and last denied permission. */
export async function watchHandoff(watch: AgentRunWatchDtoV1, runs: readonly AgentRunDtoV1[],
  repository: HandoffRepository, gitHandoff?: ResolveRunGitHandoff): Promise<string> {
  const summaries = await Promise.all(runs.map(async (run) => {
    const text = run.resultBundle ? compactResultHandoff(run.resultBundle) : run.status;
    const git = await parentGitHandoff(run, watch, gitHandoff);
    const denial = lastDeniedRunPermission(run, repository);
    return [withPermissionDenial(`${run.id}: ${text}`, denial), git ? describeGitHandoff(git) : null].filter(Boolean).join('\n');
  }));
  return summaries.join('\n\n');
}

/** What a fired wake Watch tells its Parent (a chat's wake turn, or a Parent Run's queued input). */
export function parentContinuationPrompt(runIds: readonly string[], handoff: string): string {
  return [
    'Background Agent work reached its Watch condition.',
    `Run IDs: ${runIds.join(', ')}`,
    handoff,
    'Continue the Parent task using only this compact handoff. Do not assume access to worker transcripts.',
  ].join('\n\n');
}

/** What a waiting Run asks, from its interaction's request, for the Parent's prompt. */
function attentionPrompt(run: Pick<AgentRunDtoV1, 'id' | 'title'>,
  interaction: Pick<AgentRunInteractionDtoV1, 'id' | 'kind' | 'request'>): string {
  const request = interaction.request;
  const fields = request && typeof request === 'object' && !Array.isArray(request) ? request : {};
  const asked = ['title', 'detail', 'question', 'message']
    .map((key) => fields[key]).filter((value): value is string => typeof value === 'string' && !!value.trim())
    .join(' — ');
  const detail = asked.length > 2_000 ? `${asked.slice(0, 2_000)} [truncated]` : asked;
  const name = run.title ? `${run.title} (${run.id})` : run.id;
  return [
    'A background Agent Run is waiting for an answer and cannot go on until it gets one.',
    `Run: ${name}`,
    `It asks: ${detail || interaction.kind}`,
    `Interaction ID: ${interaction.id}`,
    `Answer with send_agent_input {runId: "${run.id}", text: your answer}, or leave it to the user, who can answer it in the Run's pane.`,
    'The Watch on these Runs stays active and wakes you again with their results once they all end: after answering, end your turn instead of waiting or polling.',
  ].join('\n\n');
}

const OWNER_UNKNOWN: AgentRunWakeVerdict = { state: 'undeliverable', detail: 'owner_unknown' };

/** The run_end and run_question sources. */
export function createAgentRunWakeSources(deps: AgentRunWakeSourceDeps): [AgentRunWakeSource, AgentRunWakeSource] {
  const { repository } = deps;

  /** The fired Watch a run_end wake renders; null when it is gone, no longer fired, or unreadable (a purged Parent). */
  const firedWatch = (wake: AgentRunWakeRow): AgentRunWatchDtoV1 | null => {
    if (!wake.ownerUserId) return null;
    try {
      const watch = repository.getWatch(wake.ownerUserId, wake.sourceRef);
      return watch?.status === 'fired' ? watch : null;
    } catch {
      return null;
    }
  };

  const runEnd: AgentRunWakeSource = {
    kind: 'run_end',
    enabled: () => deps.enabled(),
    withdrawOnCallerStop: false,
    stillWanted: (wake) => {
      if (!wake.ownerUserId) return OWNER_UNKNOWN;
      return firedWatch(wake) ? null : { state: 'undeliverable', detail: 'watch_gone' };
    },
    render: async (wake) => {
      const watch = firedWatch(wake);
      if (!watch) return { state: 'undeliverable', detail: 'watch_gone' };
      const runs = watch.runIds.map((runId) => repository.getRun(watch.ownerUserId, runId))
        .filter((run): run is AgentRunDtoV1 => !!run);
      if (runs.length === 0) return { state: 'undeliverable', detail: 'runs_gone' };
      const text = parentContinuationPrompt(watch.runIds, await watchHandoff(watch, runs, repository, deps.gitHandoff));
      return { text, displayText: text, userMetadata: { agentRunWake: { kind: 'end', runIds: [...watch.runIds] } } };
    },
  };

  /** `<runId>:<interactionId>` -> its parts; null when malformed. */
  const questionRef = (sourceRef: string): { runId: string; interactionId: string } | null => {
    const at = sourceRef.indexOf(':');
    if (at <= 0 || at === sourceRef.length - 1) return null;
    return { runId: sourceRef.slice(0, at), interactionId: sourceRef.slice(at + 1) };
  };

  /** The question a run_question wake asks, while it is still the Run's latest pending one and not a permission. */
  const openQuestion = (wake: AgentRunWakeRow) => {
    const ref = questionRef(wake.sourceRef);
    if (!ref || !wake.ownerUserId) return null;
    const run = repository.getRun(wake.ownerUserId, ref.runId);
    if (!run) return null;
    const pending = repository.listInteractions?.(wake.ownerUserId, ref.runId)
      .filter((interaction) => interaction.status === 'pending').at(-1);
    if (!pending || pending.id !== ref.interactionId || pending.kind === 'permission') return null;
    return { run, interaction: pending };
  };

  const runQuestion: AgentRunWakeSource = {
    kind: 'run_question',
    enabled: () => deps.enabled(),
    withdrawOnCallerStop: false,
    stillWanted: (wake) => {
      if (!wake.ownerUserId) return OWNER_UNKNOWN;
      return openQuestion(wake) ? null : { state: 'withdrawn', detail: 'answered' };
    },
    render: async (wake) => {
      const open = openQuestion(wake);
      if (!open) return { state: 'withdrawn', detail: 'answered' };
      const text = attentionPrompt(open.run, open.interaction);
      return { text, displayText: text, userMetadata: { agentRunWake: { kind: 'question', runIds: [open.run.id] } } };
    },
  };

  return [runEnd, runQuestion];
}
