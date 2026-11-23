import { describe, expect, test } from 'vitest';
import { notesDayLabel, notesGroups, notesLines, withLineBody, withoutLines } from './notesLines';

const NOTES = [
  'Following (2026-11-18 to 11-22, UTC):',
  '- 11-22 07:06 Choose a book for the next meeting.',
  '- 11-21 10:29–12:07 two library notices',
  '  for the East and West branches.',
  '- Plan: Mon 11-23 morning, one summary message.',
  '- 2026-11-20 Two books due this week. Add a reminder.',
  '- 11-21 18:29 second wave.',
].join('\n');
const NOW = new Date(2026, 10, 23, 9, 0);

describe('notesLines', () => {
  test('splits the notes into entries, with indented lines under theirs, and reads the day, time and plan', () => {
    const lines = notesLines(NOTES);
    expect(lines.map(({ day, year, time, plan, lead, body }) => ({ day, year, time, plan, lead, body }))).toEqual([
      { day: null, year: null, time: null, plan: false, lead: '', body: 'Following (2026-11-18 to 11-22, UTC):' },
      { day: '11-22', year: null, time: '07:06', plan: false, lead: '- 11-22 07:06 ', body: 'Choose a book for the next meeting.' },
      { day: '11-21', year: null, time: '10:29', plan: false, lead: '- 11-21 10:29–12:07 ', body: 'two library notices\nfor the East and West branches.' },
      { day: null, year: null, time: null, plan: true, lead: '- Plan: ', body: 'Mon 11-23 morning, one summary message.' },
      { day: '11-20', year: 2026, time: null, plan: false, lead: '- 2026-11-20 ', body: 'Two books due this week. Add a reminder.' },
      { day: '11-21', year: null, time: '18:29', plan: false, lead: '- 11-21 18:29 ', body: 'second wave.' },
    ]);
  });

  test('groups plans first, then days newest first, then the rest; a month after this one is last year', () => {
    const groups = notesGroups(notesLines(`${NOTES}\n- 12-30 last year's note`), NOW);
    expect(groups.map((group) => [group.key, group.lines.length])).toEqual([
      ['plans', 1], ['11-22', 1], ['11-21', 2], ['11-20', 1], ['12-30', 1], ['other', 1],
    ]);
    expect(groups.find((group) => group.key === '11-21')!.chars).toBe(
      '- 11-21 10:29–12:07 two library notices\n  for the East and West branches.'.length + 1 + '- 11-21 18:29 second wave.'.length + 1);
    expect(groups.map((group) => notesDayLabel(group, NOW))).toEqual(['Plans', 'Yesterday', 'Sat 11-21', 'Fri 11-20', 'Tue 12-30', 'Other']);
  });
});

describe('editing the notes through the list', () => {
  test('taking entries out leaves the rest of the text as written', () => {
    const lines = notesLines(NOTES);
    expect(withoutLines(NOTES, [lines[2], lines[3]])).toBe([
      'Following (2026-11-18 to 11-22, UTC):',
      '- 11-22 07:06 Choose a book for the next meeting.',
      '- 2026-11-20 Two books due this week. Add a reminder.',
      '- 11-21 18:29 second wave.',
    ].join('\n'));
    expect(withoutLines(NOTES, lines)).toBe('');
  });

  test('an edit keeps the entry\'s lead, keeps further lines under it, and an empty one takes the entry out', () => {
    const [, first, waves] = notesLines(NOTES);
    expect(withLineBody(NOTES, first, ' asked which page.  ')!.split('\n')[1]).toBe('- 11-22 07:06 asked which page.');
    const twoLines = withLineBody(NOTES, waves, 'six emails\nprod called out')!;
    expect(twoLines.split('\n').slice(2, 5)).toEqual(['- 11-21 10:29–12:07 six emails', '  prod called out', '- Plan: Mon 11-23 morning, one summary message.']);
    expect(notesLines(twoLines)).toHaveLength(6);
    expect(withLineBody(NOTES, first, '  ')).toBe(withoutLines(NOTES, [first]));
  });

  test('an edit made over an older text lands on the entry where it is now, and not at all once it is gone', () => {
    const [, first, waves] = notesLines(NOTES);
    const newer = `- 11-23 08:00 a new line from a check-in\n${NOTES}`;
    expect(withoutLines(newer, [waves]).split('\n')).toEqual(newer.split('\n').filter((line) => !line.includes('two library notices') && !line.includes('East and West branches')));
    expect(withLineBody(newer, first, 'edited')!.split('\n')[2]).toBe('- 11-22 07:06 edited');
    const rewritten = NOTES.replace('Choose a book', 'Choose a cookbook');
    expect(withLineBody(rewritten, first, 'edited')).toBeNull();
    expect(withoutLines(rewritten, [first])).toBe(rewritten);
  });
});
