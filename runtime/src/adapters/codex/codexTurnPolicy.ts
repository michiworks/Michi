import type { ChatPermissionMode } from 'michi-shared';
import type { HostTurnGuard } from '../../contract/host';

const workspaceWrite = (cwd: string, writableRoots?: readonly string[]) => ({
    type: 'workspaceWrite', writableRoots: writableRoots ?? [cwd], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false,
});
const readOnly = () => ({ approvalPolicy: 'on-request', sandboxPolicy: { type: 'readOnly', networkAccess: false } });

/**
 * turn/start approval and sandbox policy of an ordinary chat in each
 * permission mode. A guarded turn (HostTurnGuard: the host drove it, or it
 * holds outside content) never runs unsandboxed: in Trust or YOLO, or
 * whatever the mode in a host-driven work conversation, it runs in the
 * workspace with network off and `on-request`, so a command that needs
 * more (the network, a push) asks for escalation, which reaches the host's
 * policy instead of failing or running unasked. A guarded turn in Ask keeps
 * Ask's policy. A read-only workflow step runs read-only and offline with
 * `on-request` whatever the mode: under `untrusted`, codex 0.169 runs a
 * command the host approved outside the sandbox, without asking again, once
 * the sandbox denies it; under `on-request` only a command whose escalation
 * the host approves leaves the sandbox.
 */
export function codexChatTurnPolicy(mode: ChatPermissionMode, cwd: string, guard: HostTurnGuard = 'none') {
    if (guard === 'readonly') return readOnly();
    if (guard === 'work' || (guard === 'egress' && mode !== 'ask')) return { approvalPolicy: 'on-request', sandboxPolicy: workspaceWrite(cwd) };
    if (mode === 'yolo') return { approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } };
    if (mode === 'trust') return { approvalPolicy: 'never', sandboxPolicy: workspaceWrite(cwd) };
    // Unlike on-request, untrusted asks before non-read-only commands without
    // relying on the model to request escalation after a sandbox failure.
    return { approvalPolicy: 'untrusted', sandboxPolicy: { type: 'readOnly', networkAccess: false } };
}

/**
 * turn/start policy of a headless owner's turn (an Agent Run): one with
 * read-only access runs as a read-only workflow step does, and one with
 * read-write access in its cwd with the network off, whatever the user's
 * config.toml says of workspace-write. Under `on-request` only an escalation
 * its permission broker approves leaves the sandbox. A turn whose access
 * the host did not give keeps its thread's sandbox. A turn whose thread
 * runs under the Run's permission profile (`profile`) sends no sandbox
 * policy: Codex takes one or the other, and the thread keeps its profile.
 */
export function codexRunTurnPolicy(access: 'read_only' | 'read_write' | undefined, cwd: string, profile = false, writableRoots?: readonly string[]) {
    if (access === 'read_only') return profile ? { approvalPolicy: 'on-request' } : readOnly();
    if (access !== 'read_write') return {};
    return profile ? { approvalPolicy: 'on-request' } : { approvalPolicy: 'on-request', sandboxPolicy: workspaceWrite(cwd, writableRoots) };
}
