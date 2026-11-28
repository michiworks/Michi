/**
 * A script run's hard ceilings (meta.limits, design §7): tokens, counted
 * while steps run (each step's usage so far, the finished ones' final
 * usage); agents, every agent() and say() the run asks for; and wallMin,
 * the time the run has been going. Reaching tokens or wallMin pauses the run
 * at a safe point: nothing new starts, steps already running finish, and
 * the user chooses +50% or Stop (gates.ts, kind 'budget'). Reaching agents
 * refuses the next agent() or say(), which the script sees as an error.
 */
import { formatBudgetTokens } from 'michi-shared';

export interface BudgetLimits {
  tokens: number | null;
  wallMin: number | null;
  agents: number | null;
}

export type BudgetStop = { kind: 'tokens'; used: number; limit: number } | { kind: 'wall'; minutes: number; limit: number };

export class ScriptBudget {
  /** Usage of the steps by key: final for settled ones, so far for running ones. */
  private readonly used = new Map<string, number>();
  private readonly agentsAsked = new Set<string>();

  constructor(public limits: BudgetLimits, private readonly startedAt: number) {}

  record(key: string, tokens: number | undefined): void {
    if (typeof tokens === 'number' && Number.isFinite(tokens) && tokens >= 0) this.used.set(key, tokens);
  }

  get usedTokens(): number {
    let total = 0;
    for (const tokens of this.used.values()) total += tokens;
    return total;
  }

  /** An agent or say the run asks for, by key (a replay asks again for the same ones). False past meta.limits.agents. */
  admitAgent(key: string): boolean {
    if (this.agentsAsked.has(key)) return true;
    if (this.limits.agents !== null && this.agentsAsked.size >= this.limits.agents) return false;
    this.agentsAsked.add(key);
    return true;
  }

  /** An agent or say the run's log already has: it counts toward the limit, so a restart does not count from 0. */
  countAsked(key: string): void {
    this.agentsAsked.add(key);
  }

  /** Whether the run must pause before it starts anything new. */
  stop(now: number): BudgetStop | null {
    const used = this.usedTokens;
    if (this.limits.tokens !== null && used >= this.limits.tokens) return { kind: 'tokens', used, limit: this.limits.tokens };
    const minutes = (now - this.startedAt) / 60_000;
    if (this.limits.wallMin !== null && minutes >= this.limits.wallMin) return { kind: 'wall', minutes, limit: this.limits.wallMin };
    return null;
  }

  /** "+50% and continue": the limit that stopped the run grows by half. */
  extend(stop: BudgetStop): void {
    if (stop.kind === 'tokens') this.limits = { ...this.limits, tokens: Math.ceil(Math.max(stop.limit, stop.used) * 1.5) };
    else this.limits = { ...this.limits, wallMin: Math.ceil(stop.limit * 1.5) };
  }
}

/** The budget approval's title and detail. */
export function budgetStopText(stop: BudgetStop): { title: string; detail: string } {
  if (stop.kind === 'tokens') {
    return {
      title: `This run used its ${formatBudgetTokens(stop.limit)} tokens`,
      detail: `${formatBudgetTokens(stop.used)} used. Steps already running finish; nothing new starts until you choose.`,
    };
  }
  return {
    title: `This run reached its ${stop.limit}-minute limit`,
    detail: 'Steps already running finish; nothing new starts until you choose.',
  };
}
