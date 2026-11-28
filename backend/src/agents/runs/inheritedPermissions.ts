import { isChatPermissionMode, type ChatPermissionMode } from 'michi-shared';
import type { RuntimePermissionRequest } from '../types';
import { callConsequence } from '../callConsequence';
import { michiGrantKey, readOnlyCallDecision, workflowStepCallDecision, type PermissionDecision } from '../permissionPolicy';
import type { TurnGuard } from '../../services/turnGuard';

type ParentGuard = 'none' | 'work' | 'background' | 'read-only-step' | 'write-step';

/** Stored privately on the Run. A backup, spawn request, or agent's tool output cannot supply it. */
export interface InheritedPermissionSnapshot {
  mode: ChatPermissionMode;
  guard: ParentGuard;
  grants: string[];
}

export interface InheritedRunPermissions {
  mode: ChatPermissionMode;
  guarded: boolean;
  decide(request: RuntimePermissionRequest): { decision: PermissionDecision; forced: boolean };
}

export function snapshotChatPermissions(mode: ChatPermissionMode, grants: string[], guard: TurnGuard): InheritedPermissionSnapshot {
  if (guard.workflowStep) return {
    mode: guard.workflowStep.autonomy,
    guard: guard.workflowStep.access === 'read-only' ? 'read-only-step' : 'write-step',
    grants: [],
  };
  return { mode, grants, guard: guard.background ? 'background' : guard.michiDriven ? 'work' : 'none' };
}

export function decodeInheritedPermissions(text: string | null | undefined): InheritedPermissionSnapshot | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text);
    if (!value || !isChatPermissionMode(value.mode)
      || !['none', 'work', 'background', 'read-only-step', 'write-step'].includes(value.guard)
      || !Array.isArray(value.grants) || !value.grants.every((key: unknown) => typeof key === 'string')) return null;
    return { mode: value.mode, guard: value.guard, grants: value.grants };
  } catch { return null; }
}

export function inheritedRunPermissions(snapshot: InheritedPermissionSnapshot | null): InheritedRunPermissions {
  const grants = new Set(snapshot?.grants);
  return {
    mode: snapshot?.mode ?? 'ask',
    guarded: snapshot?.guard !== 'none',
    decide({ toolName, input }) {
      if (!snapshot) {
        // A legacy Run has no evidence of its spawning turn's permissions.
        const verdict = callConsequence({ toolName, input });
        return { decision: readOnlyCallDecision(toolName, verdict, 'deny'), forced: true };
      }
      if (snapshot.guard !== 'none') {
        const verdict = callConsequence({ toolName, input });
        if (snapshot.guard === 'read-only-step' || snapshot.guard === 'write-step') {
          const access = snapshot.guard === 'read-only-step' ? 'read-only' : 'write';
          return { decision: workflowStepCallDecision(access, snapshot.mode, toolName, verdict).decision, forced: true };
        }
        if (snapshot.guard === 'background' && verdict.consequence !== 'read' && verdict.consequence !== 'local') {
          return { decision: 'deny', forced: true };
        }
        if (verdict.consequence === 'egress' && verdict.danger) return { decision: 'ask', forced: true };
        return { decision: 'allow', forced: false };
      }
      return { decision: snapshot.mode !== 'ask' || grants.has(michiGrantKey(toolName)) ? 'allow' : 'ask', forced: false };
    },
  };
}
