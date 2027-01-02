import { describe, expect, it } from 'vitest';
import {
  defaultScheduleDraft,
  describeSchedule,
  draftToSchedule,
  formatDuration,
  formatUpcomingRuns,
  normalizeTime,
  relativePastTime,
  relativeTime,
  scheduleToDraft,
  type ScheduleDraft,
} from './scheduleModel';
import { changeJobRunMode, validateJobForm, formValueFromJob } from './ScheduledJobEditor';

const base: ScheduleDraft = { ...defaultScheduleDraft(Date.parse('2026-10-16T12:00:00')), timezone: 'Asia/Tokyo' };

describe('draftToSchedule', () => {
  it('compiles each mode to interval and cron schedules', () => {
    expect(draftToSchedule({ ...base, mode: 'interval', intervalValue: 30, intervalUnit: 'minutes' }).schedule)
      .toEqual({ kind: 'every', everySeconds: 1800 });
    expect(draftToSchedule({ ...base, mode: 'days', time: '07:05' }).schedule)
      .toEqual({ kind: 'cron', expression: '5 7 * * *', timezone: 'Asia/Tokyo' });
    expect(draftToSchedule({ ...base, mode: 'days', time: '09:00', weekdays: [5, 4, 3, 2, 1] }).schedule)
      .toEqual({ kind: 'cron', expression: '0 9 * * 1-5', timezone: 'Asia/Tokyo' });
    expect(draftToSchedule({ ...base, mode: 'days', time: '18:30', weekdays: [5, 1, 1] }).schedule)
      .toEqual({ kind: 'cron', expression: '30 18 * * 1,5', timezone: 'Asia/Tokyo' });
    expect(draftToSchedule({ ...base, mode: 'cron', cron: ' */10  * * * * ' }).schedule)
      .toEqual({ kind: 'cron', expression: '*/10 * * * *', timezone: 'Asia/Tokyo' });
    expect(draftToSchedule({ ...base, mode: 'once', onceAt: '2026-10-17T09:00' }).schedule)
      .toEqual({ kind: 'at', at: new Date('2026-10-17T09:00').getTime() });
  });

  it('explains incomplete drafts', () => {
    expect(draftToSchedule({ ...base, mode: 'interval', intervalValue: 0 }).error).toBeTruthy();
    expect(draftToSchedule({ ...base, mode: 'days', weekdays: [] }).error).toMatch(/day/);
    expect(draftToSchedule({ ...base, mode: 'days', time: '' }).error).toBe('Pick a time');
    expect(draftToSchedule({ ...base, mode: 'days', time: '24:00' }).error).toBe('Pick a time');
    expect(draftToSchedule({ ...base, mode: 'cron', cron: ' ' }).error).toMatch(/cron/);
    expect(draftToSchedule({ ...base, mode: 'once', onceAt: '' }).error).toMatch(/date/);
  });

  it('keeps intervals within the limits the server enforces', () => {
    expect(draftToSchedule({ ...base, mode: 'interval', intervalValue: 366, intervalUnit: 'days' }).schedule).toEqual({ kind: 'every', everySeconds: 366 * 86_400 });
    expect(draftToSchedule({ ...base, mode: 'interval', intervalValue: 367, intervalUnit: 'days' }).error).toBe('Run at least once every 366 days');
    expect(draftToSchedule({ ...base, mode: 'interval', intervalValue: 59, intervalUnit: 'seconds' }).error).toBe('Run at most once a minute');
  });
});

describe('scheduleToDraft', () => {
  it('starts a new job at every day, 09:00', () => {
    expect(draftToSchedule(base).schedule).toEqual({ kind: 'cron', expression: '0 9 * * *', timezone: 'Asia/Tokyo' });
  });

  it.each([
    ['30 18 * * *', 'days', [0, 1, 2, 3, 4, 5, 6]],
    ['30 18 * * 1-5', 'days', [1, 2, 3, 4, 5]],
    ['30 18 * * 1,3', 'days', [1, 3]],
    ['*/5 9-17 * * 2', 'cron', undefined],
  ] as const)('reopens %s and saves it back unchanged', (expression, mode, days) => {
    const schedule = { kind: 'cron', expression, timezone: 'UTC' } as const;
    const draft = scheduleToDraft(schedule);
    expect(draft.mode).toBe(mode);
    if (days) expect([...draft.weekdays].sort()).toEqual(days);
    expect(draftToSchedule(draft).schedule).toEqual(schedule);
  });

  it('reopens simple cron schedules as their days and time', () => {
    expect(scheduleToDraft({ kind: 'cron', expression: '5 7 * * *', timezone: 'UTC' })).toMatchObject({ mode: 'days', time: '07:05', timezone: 'UTC' });
    expect(scheduleToDraft({ kind: 'cron', expression: '0 9 * * 1-5', timezone: null })).toMatchObject({ mode: 'days', time: '09:00', weekdays: [1, 2, 3, 4, 5] });
    expect(scheduleToDraft({ kind: 'cron', expression: '30 18 * * 1,5', timezone: null })).toMatchObject({ mode: 'days', weekdays: [1, 5] });
    expect(scheduleToDraft({ kind: 'cron', expression: '*/5 9-17 * * *', timezone: null })).toMatchObject({ mode: 'cron', cron: '*/5 9-17 * * *' });
    expect(scheduleToDraft({ kind: 'every', everySeconds: 7200 })).toMatchObject({ mode: 'interval', intervalValue: 2, intervalUnit: 'hours' });
    expect(scheduleToDraft({ kind: 'every', everySeconds: 600 })).toMatchObject({ intervalValue: 10, intervalUnit: 'minutes' });
  });

  it('reopens every interval the backend accepts without changing it', () => {
    // Agents may set any whole number of seconds; saving another field must not round it.
    for (const everySeconds of [60, 90, 3600, 5400, 86_400, 172_800]) {
      expect(draftToSchedule(scheduleToDraft({ kind: 'every', everySeconds })).schedule).toEqual({ kind: 'every', everySeconds });
    }
  });
});

describe('describeSchedule', () => {
  it('reads like a sentence', () => {
    expect(describeSchedule({ kind: 'every', everySeconds: 60 }, 'UTC')).toBe('Every minute');
    expect(describeSchedule({ kind: 'every', everySeconds: 3600 }, 'UTC')).toBe('Every hour');
    expect(describeSchedule({ kind: 'every', everySeconds: 172_800 }, 'UTC')).toBe('Every 2 days');
    expect(describeSchedule({ kind: 'every', everySeconds: 90 }, 'UTC')).toBe('Every 90 seconds');
    expect(describeSchedule({ kind: 'every', everySeconds: 5400 }, 'UTC')).toBe('Every 90 minutes');
    expect(describeSchedule({ kind: 'cron', expression: '0 9 * * 1-5', timezone: 'UTC' }, 'UTC')).toBe('Weekdays at 09:00');
    expect(describeSchedule({ kind: 'cron', expression: '30 18 * * 1,5', timezone: 'UTC' }, 'UTC')).toBe('Mon, Fri at 18:30');
    expect(describeSchedule({ kind: 'cron', expression: '0 9 * * *', timezone: 'Asia/Tokyo' }, 'UTC')).toBe('Daily at 09:00 (Asia/Tokyo)');
    expect(describeSchedule({ kind: 'cron', expression: '*/5 * * * *', timezone: null }, 'UTC')).toBe('Cron */5 * * * *');
  });
});

describe('time helpers', () => {
  it('writes a typed time as HH:MM, and refuses what is not one', () => {
    expect(['9:05', ' 18:30 ', '00:00'].map(normalizeTime)).toEqual(['09:05', '18:30', '00:00']);
    expect(['', '9', '24:00', '12:60', '6:30 PM'].map(normalizeTime)).toEqual([null, null, null, null, null]);
  });

  it('names each day of the coming runs once, midnight as 00', () => {
    const at = (day: number, hour: number, minute: number) => new Date(2027, 0, day, hour, minute).getTime();
    const day = (date: number) => new Date(2027, 0, date).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
    const now = at(1, 12, 0);
    expect(formatUpcomingRuns([at(2, 2, 45), at(2, 10, 45), at(2, 18, 45)], now)).toBe(`${day(2)}, 02:45 · 10:45 · 18:45`);
    expect(formatUpcomingRuns([at(2, 16, 0), at(3, 0, 0)], now)).toBe(`${day(2)}, 16:00 · ${day(3)}, 00:00`);
    expect(formatUpcomingRuns([], now)).toBe('');
  });

  const now = Date.parse('2026-10-16T12:00:00Z');
  it('formats relative times and durations', () => {
    expect(relativeTime(now + 10_000, now)).toBe('in a moment');
    expect(relativeTime(now + 5 * 60_000, now)).toBe('in 5m');
    expect(relativeTime(now - 3 * 3_600_000, now)).toBe('3h ago');
    expect(relativeTime(now + 3 * 86_400_000, now)).toBe('in 3 days');
    // A run stamped after the last `now` tick still happened in the past.
    expect(relativePastTime(now + 10_000, now)).toBe('just now');
    expect(relativePastTime(now - 5 * 60_000, now)).toBe('5m ago');
    expect(formatDuration(now, now + 42_000)).toBe('42s');
    expect(formatDuration(now, now + 125_000)).toBe('2m 05s');
    expect(formatDuration(now, now + 3_725_000)).toBe('1h 02m');
  });
});

describe('validateJobForm', () => {
  it('defaults to Interactive and saves the fixed Unattended fields', () => {
    const value = { ...formValueFromJob(null, { workspaceId: 'ws' }), name: 'Check', prompt: 'Check it', permissionMode: 'ask' as const };
    expect(value.runMode).toBe('interactive');
    const changed = changeJobRunMode(value, 'unattended');
    expect(changed).toMatchObject({ runMode: 'unattended', sessionMode: 'fresh', permissionMode: 'trust', visibility: 'scheduled' });
    const input = validateJobForm(changed).input;
    expect(input).toMatchObject({ runMode: 'unattended', sessionMode: 'fresh', permissionMode: 'trust', visibility: 'scheduled' });
    const reopened = formValueFromJob(input as import('michi-shared').ScheduledJobDto, { workspaceId: 'ws' });
    expect(reopened.runMode).toBe('unattended');
    expect(validateJobForm(changeJobRunMode(reopened, 'interactive')).input).toMatchObject({
      runMode: 'interactive', sessionMode: 'fresh', permissionMode: 'trust', visibility: 'scheduled',
    });
  });

  it('requires a name, workspace, prompt and valid schedule', () => {
    const empty = formValueFromJob(null, { workspaceId: '' });
    const { errors, input } = validateJobForm(empty);
    expect(input).toBeUndefined();
    expect(Object.keys(errors).sort()).toEqual(['name', 'prompt', 'workspaceId']);
  });

  it('builds the API input and drops model fields for the default agent', () => {
    const value = {
      ...formValueFromJob(null, { workspaceId: 'ws-1' }),
      name: ' Digest ', prompt: ' Summarize ', modelId: 'stale', timeoutMinutes: 15,
    };
    const { input } = validateJobForm(value);
    expect(input).toMatchObject({
      name: 'Digest', prompt: 'Summarize', workspaceId: 'ws-1', runtimeId: null, modelId: null,
      permissionMode: 'trust', sessionMode: 'persistent', notify: true, timeoutSeconds: 900,
    });
    expect(input?.schedule.kind).toBe('cron');
  });

  it('keeps the time limit within the server\'s bounds', () => {
    const value = { ...formValueFromJob(null, { workspaceId: 'ws-1' }), name: 'Digest', prompt: 'Summarize' };
    expect(validateJobForm({ ...value, timeoutMinutes: 1440 }).errors.timeout).toBeUndefined();
    expect(validateJobForm({ ...value, timeoutMinutes: 1441 }).errors.timeout).toBe('Between 1 and 1440 minutes');
    expect(validateJobForm({ ...value, timeoutMinutes: 0 }).errors.timeout).toBe('Between 1 and 1440 minutes');
  });
});
