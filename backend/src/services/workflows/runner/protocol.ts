/**
 * Messages between the main thread (runner/vmPool.ts) and the sandbox
 * worker (runner/worker.ts). Every message but `ready` names its VM in
 * `runId`: the pool sends the run id with which open of the run it is
 * (`<runId>#<n>`), so a VM the run replaced cannot answer for the new one.
 */

/** Effect kinds the guest asks the host for; now and random are recorded with `record`. */
export type GuestEffectKind = 'agent' | 'say' | 'gate' | 'wait' | 'workflow';

/** A scope an effect is in, outermost first (prelude.js chain()). */
export interface EffectScopeView {
  id: string;
  kind: 'loop' | 'parallel' | 'pipeline' | 'group' | 'workflow';
  /** The phase current when the scope opened. */
  phase: string | null;
  title?: string;
  round?: number;
  max?: number;
  onMax?: 'pause' | 'continue' | 'abort';
  until?: string | null;
  index?: number;
  items?: number;
  /** A workflow scope's template name: its meta.uses apply inside it. */
  name?: string;
}

/** Where an effect sits on the run card; the key leaves it out, so a renamed label reruns nothing. */
export interface EffectView {
  /** The guest's ask order, 1 first. */
  order: number;
  phase: string | null;
  label: string | null;
  /** The card node it is: a loop's same step keeps the same id every round. */
  node: string;
  scopes: EffectScopeView[];
}

/** What the prelude reads at start: the roles and uses of meta, and the token budget budget.total reports. */
export interface WorkerStartConfig {
  roles: string[];
  uses: string[];
  tokens: number | null;
  stepRetries?: Record<string, number>;
  /** Role (nested ones as `template/role`) → its model as people name it, for roleLabel(); read-only in the guest. */
  labels?: Record<string, string>;
}

export type WorkerRequest =
  | { type: 'create'; runId: string; body: string; args: unknown; config: WorkerStartConfig; sync: Record<string, number> }
  /** bytes: a gzipped snapshot from `snapshot`. */
  | { type: 'restore'; runId: string; bytes: Uint8Array; sync: Record<string, number> }
  /** tokens: the effect's usage, which budget.spent() counts. ok false rejects the guest's promise with value as its message. */
  | { type: 'settle'; runId: string; key: string; ok: boolean; value: unknown; tokens?: number }
  /** seq: the last effect delivered before it, echoed back. */
  | { type: 'snapshot'; runId: string; seq: number }
  | { type: 'dispose'; runId: string };

export type WorkerEvent =
  | { type: 'ready' }
  | { type: 'effect'; runId: string; key: string; kind: GuestEffectKind; role: string; request: unknown; view: EffectView }
  | { type: 'record'; runId: string; key: string; kind: 'now' | 'random'; value: number }
  | { type: 'note'; runId: string; kind: string; data: unknown }
  | { type: 'cancel'; runId: string; keys: string[] }
  /** The guest's job queue is empty after a create, a restore's first settle, or a settle. */
  | { type: 'idle'; runId: string }
  | { type: 'done'; runId: string; ok: boolean; value: unknown }
  /** An interrupt or engine error: the VM is gone. */
  | { type: 'failed'; runId: string; error: string }
  | { type: 'snapshot'; runId: string; seq: number; bytes: Uint8Array; rawSize: number }
  | { type: 'restored'; runId: string; pending: string[] }
  | { type: 'disposed'; runId: string };
