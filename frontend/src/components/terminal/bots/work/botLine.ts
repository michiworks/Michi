import { WORK_LIMITS, sinceYouLeft, taskGroups, type BotProfile, type BotsSnapshot, type DecisionDto } from 'michi-shared';
import { relativeTime } from '../../../../lib/relativeTime';
import type { BotMark, BotMood } from './BotFace';
import { WORK_STATE_WORDS } from './WorkGlyph';
import { dayWord } from './workLine';

/** What a Bot's row says of it (owner 2026-12-26): how its face looks, and one line under its name. */
export interface BotLine {
  mood: BotMood;
  mark: BotMark | null;
  /** Empty when there is nothing to say. */
  text: string;
  /** For the screen reader, where the face alone says how it ended. */
  ended?: string;
  /** When that was, or when it looks again. */
  time: string;
  /** Nothing is going on and nothing is new. */
  quiet: boolean;
}

/**
 * The one line, most pressing first: it waits for you, what ended and was not
 * seen yet, what it is at, whom it waits for, and at rest the last thing it
 * did. No task's name, step or count: those are in its Tasks (owner
 * 2026-12-23). The mark says what is open, also while the line has news.
 */
export function botLine(bot: BotProfile, snapshot: BotsSnapshot, { waiting, replying, at }: {
  /** needsYou's, of every Bot. */
  waiting: readonly DecisionDto[];
  /** It answers in its own conversation now. */
  replying: boolean;
  /** The clock. */
  at: number;
}): BotLine {
  const own = snapshot.tasks.filter((task) => task.botId === bot.id);
  const asked = waiting.filter((decision) => decision.botId === bot.id).map((decision) => decision.askedAt);
  const working = own.filter((task) => task.state === 'working');
  const outside = own.flatMap((task) => (task.wait?.on === 'outside' ? [task.wait] : [])).sort((a, b) => (a.checkAt ?? Infinity) - (b.checkAt ?? Infinity))[0];
  const mark: BotMark | null = asked.length ? 'needs' : working.length || replying ? 'working' : outside ? 'waiting' : null;

  if (asked.length) return { mood: 'needs', mark, text: 'Waiting for you', time: relativeTime(Math.min(...asked), at), quiet: false };

  const news = sinceYouLeft(snapshot, bot.id).tasks[0];
  if (news) {
    const mood = news.outcome === 'failed' ? 'failed' : 'done';
    const ended = WORK_STATE_WORDS[mood], text = news.result?.trim();
    return { mood, mark, text: text || ended, ended: text ? ended : undefined, time: news.closedAt === null ? '' : relativeTime(news.closedAt, at), quiet: false };
  }
  if (mark === 'working') {
    const now = working.flatMap((task) => snapshot.now[task.id] ?? []).sort((a, b) => b.at - a.at)[0];
    return { mood: 'working', mark, text: now?.text ?? (working.length ? 'Working' : 'Replying'), time: '', quiet: false };
  }
  if (outside) {
    const again = outside.checkAt !== null && outside.checkAt > at ? dayWord(outside.checkAt, at, 'short') : '';
    return { mood: 'idle', mark, text: `Waiting for ${outside.who}`, time: again, quiet: false };
  }
  // Its own tasks and the parts other Bots handed to it, as its Tasks list has them.
  const listed = taskGroups(snapshot, bot.id);
  if (listed.waiting.some((task) => task.state === 'stopped')) return { mood: 'asleep', mark, text: 'Stopped', time: '', quiet: true };

  // An older one stays in the snapshot while a step of it was not seen.
  const last = listed.done.find((task) => task.result?.trim() && task.closedAt !== null && task.closedAt >= at - WORK_LIMITS.closedWindowMs);
  // With nothing done lately, what it is for.
  return last ? { mood: 'idle', mark, text: last.result!.trim(), time: relativeTime(last.closedAt!, at), quiet: true }
    : { mood: 'idle', mark, text: bot.charter.trim(), time: '', quiet: true };
}
