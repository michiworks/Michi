/**
 * A plan v2 run's autonomy (design §3.3, §6): the level its steps run at,
 * taken when the user starts the run, written onto each lane's branch, and
 * given back once the run has ended.
 *
 * The snapshot is also the input of the steps' lane rules
 * (permissionPolicy.workflowLaneDecision, through services/turnGuard.ts),
 * whatever the branch's own setting says meanwhile.
 */
import { isChatPermissionMode, type ChatPermissionMode } from 'michi-shared';
import { readNodePermissionSetting, resolveChatApproveForMe, resolveChatPermissionMode, writeNodePermissionMode } from '../../chatPermissions';
import { getNode } from '../../dbRepository';
import { log } from '../../logger';

/** RunStateV2.autonomy (design §3.2). */
export interface RunAutonomy {
  mode: 'ask' | 'trust' | 'yolo';
  approveForMe: boolean;
  confirmedAt: number;
  restore: Array<{
    nodeId: string;
    prior: { mode: string | null; approveForMe: boolean };
    seeded: { mode: string; approveForMe: boolean };
    created: boolean;
    done?: boolean;
  }>;
}

/** The chat that started the run, and the run's owner (whose permission settings apply in cloud mode). */
export interface AutonomyCaller {
  nodeId: string;
  ownerUserId: string | null;
}

interface Setting { mode: ChatPermissionMode; approveForMe: boolean }

/** Ask < Ask with Approve for me (the classifier approves what no rule settles) < Trust < YOLO. */
const level = (setting: Setting): number => setting.mode === 'ask' ? (setting.approveForMe ? 1 : 0) : setting.mode === 'trust' ? 2 : 3;

/** Phases after which nothing of the run runs on: proposed, running and paused keep their seeds. */
const ENDED: ReadonlySet<string> = new Set(['completed', 'failed', 'cancelled', 'interrupted']);

/**
 * What the run's steps may do: the level the user confirmed, never above the
 * caller's own effective one. Approve for me holds only under Ask.
 */
export function snapshotAutonomy(caller: AutonomyCaller, confirmed: Setting, now: number): RunAutonomy {
  const effective: Setting = {
    mode: resolveChatPermissionMode(caller.nodeId, caller.ownerUserId),
    approveForMe: resolveChatApproveForMe(caller.nodeId, caller.ownerUserId),
  };
  const lower = level(confirmed) <= level(effective) ? confirmed : effective;
  return { mode: lower.mode, approveForMe: lower.mode === 'ask' && lower.approveForMe, confirmedAt: now, restore: [] };
}

/**
 * Writes the snapshot onto a lane's branch and records in `restore` what the
 * branch had and what was written. `created`: the run created the branch.
 * `prior`: createChild already seeded the new branch with the snapshot, and
 * this is what it had before (OpenedChild.priorPermission); nothing is
 * written again. A branch seeded again before its entry was restored keeps
 * the setting it had first. Throws when the write fails (the branch was
 * removed); nothing is recorded then.
 */
export function seedLane(autonomy: RunAutonomy, lane: { nodeId: string; created: boolean; prior?: { mode: string | null; approveForMe: boolean } },
  ownerUserId: string | null): void {
  const seeded = { mode: autonomy.mode, approveForMe: autonomy.mode === 'ask' && autonomy.approveForMe };
  const open = autonomy.restore.find((entry) => entry.nodeId === lane.nodeId && !entry.done);
  const node = getNode(lane.nodeId);
  const prior = open?.prior ?? lane.prior ?? { mode: node?.permission_mode ?? null, approveForMe: node?.permission_approve_for_me === 1 };
  if (!lane.prior) writeNodePermissionMode(lane.nodeId, seeded.mode, ownerUserId, false, seeded.approveForMe);
  if (open) open.seeded = seeded;
  else autonomy.restore.push({ nodeId: lane.nodeId, prior, seeded, created: lane.created });
}

/**
 * Gives each lane's branch its setting back once the run has ended, never
 * while it is proposed, running or paused: a branch the run created gets the
 * caller's own stored setting (what a v1 branch is seeded with), a reused
 * one what it had before. A branch whose setting is no longer what the run
 * wrote keeps it: the user changed it. Each entry is done once, so finish()
 * and recovery may both call this; one whose write fails stays for the next
 * call. Returns whether an entry changed (the state needs saving).
 */
export function restoreAutonomy(run: { phase: string; autonomy?: RunAutonomy }, caller: AutonomyCaller): boolean {
  if (!ENDED.has(run.phase) || !run.autonomy) return false;
  let changed = false;
  for (const entry of run.autonomy.restore) {
    if (entry.done) continue;
    try {
      const node = getNode(entry.nodeId);
      const untouched = !!node && node.kind === 'chat' && !node.deleted_at
        && node.permission_mode === entry.seeded.mode && (node.permission_approve_for_me === 1) === entry.seeded.approveForMe;
      if (untouched) {
        const target = entry.created ? readNodePermissionSetting(caller.nodeId, caller.ownerUserId) : entry.prior;
        // A branch with no stored mode ran in Ask, which writeNodePermissionMode can store.
        writeNodePermissionMode(entry.nodeId, isChatPermissionMode(target.mode) ? target.mode : 'ask', caller.ownerUserId, false, target.approveForMe);
      }
      entry.done = true;
      changed = true;
    } catch (error) {
      log.warn('chat', 'workflow lane permission not restored; the next restore tries again', {
        nodeId: entry.nodeId, error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return changed;
}
