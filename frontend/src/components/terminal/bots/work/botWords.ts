import { WORK_LIMITS, codePoints, type BotProfile } from 'michi-shared';

const over = (text: string, limit: number) => (codePoints(text) > limit ? `${limit.toLocaleString('en-US')} characters at most.` : null);

/** What stops a Bot's name, or null. Two Bots cannot share one, whatever the case: ask_bot finds a Bot by it. */
export function nameProblem(name: string, others: readonly Pick<BotProfile, 'name'>[]): string | null {
  const text = name.trim();
  if (!text) return 'Give it a name.';
  const taken = others.find((bot) => bot.name.trim().toLocaleLowerCase() === text.toLocaleLowerCase());
  return taken ? `There is already a ${taken.name}.` : over(text, WORK_LIMITS.botName);
}

export const charterProblem = (charter: string): string | null => over(charter.trim(), WORK_LIMITS.charter);

export const reasonOf = (reason: unknown, otherwise: string): string => (reason instanceof Error && reason.message ? reason.message : otherwise);
