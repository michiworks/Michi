/**
 * The Meta agent: one agent with two kinds of run. Background maintenance
 * reads newly completed conversations and writes Space pages; the Spaces chat
 * window talks with the user. Both share one settings record. Background
 * maintenance uses checked tool access; interactive chat uses ordinary tools.
 *
 * Backend: GET /api/meta-agent, PUT /api/meta-agent/settings,
 * POST /api/meta-agent/retry.
 */

import type { RuntimeReasoning } from './reasoning';

/**
 * The runtimes Michi's own agent runs on: V, check-ins and background work
 * (Pages upkeep, memory), in the order a default is picked from. The one list:
 * the backend refuses the others (Crew, Antigravity) and the Settings picker
 * offers only these.
 */
export const MICHI_AGENT_RUNTIMES = ['claude', 'codex', 'pi', 'kiro'] as const;

/** How many days of history a workspace's first read covers. */
export const META_AGENT_FIRST_RUN_DAYS = [7, 30, 90] as const;

/** The page tools that write. They run one at a time, and the Spaces chat window's ones wait while the first run writes. */
export const PAGE_WRITE_TOOL_NAMES = [
  'edit_home', 'edit_page', 'create_page', 'create_database', 'configure_database', 'edit_database',
  'save_page_component', 'configure_database_view', 'open_task_database',
] as const;

/** The Spaces chat window's tools whose writes wait while the first run writes: the page writes and layout_rules. */
export const META_AGENT_HELD_WRITE_TOOLS = [...PAGE_WRITE_TOOL_NAMES, 'layout_rules'] as const;

/** How the answer of a write held for the first run starts (backend firstRunHold); the window shows it as waiting, not failed. */
export const META_AGENT_FIRST_RUN_HELD_PREFIX = "HELD: Pages upkeep's first-time generation";
export type MetaAgentFirstRunDays = typeof META_AGENT_FIRST_RUN_DAYS[number];
export const META_AGENT_DEFAULT_FIRST_RUN_DAYS: MetaAgentFirstRunDays = 30;

/**
 * The one stored Meta agent settings record. A null runtime field follows the
 * global runtime settings at the start of each run; it is never snapshotted.
 * When `runtimeId` is null the other runtime fields are ignored and the whole
 * global profile is used. The speed tier remains a separate background choice.
 *
 * The reading and writing fields are independent of the runtime; null (or
 * absent, from an older backend) means the default.
 */
export interface MetaAgentSettings {
  runtimeId: string | null;
  providerId: string | null;
  modelId: string | null;
  reasoning: RuntimeReasoning | null;
  /** Background work's speed tier, independent of the runtime selection; absent/null means standard. */
  serviceTier?: string | null;
  /** Background runs write workspace home pages; default on. The chat window can always edit them on request. */
  writeWorkspaceHomes?: boolean | null;
  /** Background runs keep the global part of the Spaces Home; default on. */
  maintainSpacesHome?: boolean | null;
  /** Days of history a first read covers; default 30. A first run keeps the range it was queued with. */
  firstRunDays?: MetaAgentFirstRunDays | null;
}

/** PUT /api/meta-agent/settings. Omitted fields keep their value; null means follow global. */
export type MetaAgentSettingsPatch = Partial<MetaAgentSettings>;

/** What a run starting now would use, resolved from MetaAgentSettings and the global settings. */
export interface MetaAgentResolvedRuntime {
  runtimeId: string;
  providerId: string | null;
  modelId: string | null;
  reasoning: RuntimeReasoning | null;
  /** Requested speed tier; a model without it uses standard. */
  serviceTier?: string | null;
  /** True when runtimeId came from the global settings. */
  followsGlobal: boolean;
}

/** Which closed toolset a run uses; memory is automatic memory extraction. */
export type MetaAgentToolset = 'maintenance' | 'chat' | 'memory';

/**
 * `code` of the chat stream `error` frame that ends a Meta agent turn stopped
 * by its restriction check.
 */
export const META_AGENT_GUARD_ERROR_CODE = 'meta_agent_guard_failed';

/**
 * The last restriction check outcome for one runtime and toolset. A failed
 * maintenance check holds scheduled maintenance until a retry, or until the
 * resolved runtime profile changes; either clears it.
 */
export interface MetaAgentGuardStatus {
  state: 'ok' | 'failed';
  runtimeId: string;
  toolset: MetaAgentToolset;
  /** Tools the runtime exposed outside the allow-list; empty when ok. */
  unexpectedTools: string[];
  detail?: string;
  checkedAt: number;
}

/** GET /api/meta-agent and the answer of PUT /api/meta-agent/settings and POST /api/meta-agent/retry. */
export interface MetaAgentInfo {
  settings: MetaAgentSettings;
  resolved: MetaAgentResolvedRuntime;
  /** Whether the Meta agent can run on the resolved runtime. When not, runs stop; they never switch runtimes. */
  availability: { available: boolean; reason: string | null };
  /** Latest check per toolset; null before the first run. */
  guard: { maintenance: MetaAgentGuardStatus | null; chat: MetaAgentGuardStatus | null };
  /** Background maintenance since local midnight; null when it could not be counted (absent from an older backend). */
  usageToday?: MetaAgentUsageToday | null;
}

/**
 * The units background usage is counted in, each on its own and never
 * converted: a runtime's charge (USD or credits), its legacy credits, or
 * uncached input plus output tokens (backend services/backgroundUsage.ts).
 */
export type BackgroundUsageUnit = 'USD' | 'credits' | 'tokens';
export type BackgroundUsageAmounts = Partial<Record<BackgroundUsageUnit, number>>;

export interface MetaAgentUsageToday {
  /** Maintenance runs started, including those that found nothing new. */
  checks: number;
  /** Runs that opened a model session. */
  modelCalls: number;
  /** The `tokens` of usage.pages and usage.memory together; null when none reported a count. */
  tokens: number | null;
  /** What each kind of background work used today, by unit. Recorded only: nothing shows or limits it (Q17). */
  usage?: Record<'pages' | 'memory' | 'checkins', BackgroundUsageAmounts>;
}
