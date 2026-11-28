/** Which maker's mark the model picker shows; `chip` when Michi can't tell. */
export type ModelMarkKind = 'kiro' | 'claude' | 'openai' | 'gemini' | 'chip';

// Model ids and labels name their family whichever runtime or router serves
// them (`us.anthropic.claude-…`, `openai/gpt-…`, `gemini-…`).
const FAMILIES: readonly [RegExp, ModelMarkKind][] = [
  [/claude|\b(?:fable|opus|sonnet|haiku)\b/i, 'claude'],
  [/gemini/i, 'gemini'],
  [/(?:^|[\s/.:_-])(?:gpt|chatgpt|codex|o\d)(?:$|[\s.:_-]|\d)/i, 'openai'],
];
const BY_PROVIDER: Readonly<Record<string, ModelMarkKind>> = { anthropic: 'claude', openai: 'openai', google: 'gemini' };
const BY_RUNTIME: Readonly<Record<string, ModelMarkKind>> = { claude: 'claude', codex: 'openai', antigravity: 'gemini' };

/**
 * Kiro and Kiro Crew show Kiro's mark whatever model they run (the owner's
 * call, 2026-11-26). Elsewhere the model's family decides, then the provider,
 * then the runtime's own models.
 */
export function modelMarkFor(runtime: string, provider: string | undefined, ...names: (string | undefined)[]): ModelMarkKind {
  if (runtime === 'kiro' || runtime === 'crew') return 'kiro';
  for (const name of names) {
    const family = name ? FAMILIES.find(([pattern]) => pattern.test(name))?.[1] : undefined;
    if (family) return family;
  }
  return (provider && BY_PROVIDER[provider]) || BY_RUNTIME[runtime] || 'chip';
}
