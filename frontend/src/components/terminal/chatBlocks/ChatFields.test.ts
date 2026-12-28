import { describe, expect, it } from 'vitest';
import type { FormField } from 'michi-shared';
import { CHAT_BLOCK_STRINGS as en } from './chatBlockLocale';
import { chatAnswerOf, fieldPlaces, fieldProblem, fieldValueText, rangeText, settledNumber, settledTime, sliderStops, typedTime } from './ChatFields';

const nights: FormField = { key: 'n', label: 'Nights', type: 'number', min: 1, max: 14, unit: 'nights' };
const time: FormField = { key: 't', label: 'Time', type: 'time' };

describe('a time box', () => {
  it('keeps digits and one colon as it is typed, and guesses nothing yet', () => {
    expect(['7', '07', '745', '0745', '07:45', '7:4a5', '1:2:3', '123456'].map(typedTime))
      .toEqual(['7', '07', '745', '0745', '07:45', '7:45', '1:23', '1234']);
  });

  it('reads 7:45, 745, 0745 and 7 as HH:mm when it settles, and leaves what is no time as typed', () => {
    expect(['7:45', '745', '0745', '7', '23:59', '', '25:00', '12:3'].map(settledTime))
      .toEqual(['07:45', '07:45', '07:45', '07:00', '23:59', '', '25:00', '12:3']);
  });
});

describe('a number box', () => {
  it('holds a number inside its range as it settles, and leaves words as typed', () => {
    expect(['3', '0', '20', ' 5 ', 'abc', ''].map((text) => settledNumber(nights, text))).toEqual(['3', '1', '14', '5', 'abc', '']);
  });
});

describe('fieldProblem', () => {
  it('turns back only a value that cannot be read; an empty one is sent as empty, required or not', () => {
    expect(fieldProblem(nights, '', en)).toBeUndefined();
    expect(fieldProblem(nights, '3', en)).toBeUndefined();
    expect(fieldProblem(nights, 'three', en)).toBe(en.badNumber);
    expect(fieldProblem(time, '', en)).toBeUndefined();
    expect(fieldProblem(time, '745', en)).toBeUndefined();
    expect(fieldProblem(time, '25:00', en)).toBe(en.badTime);
    expect(fieldProblem({ key: 'c', label: 'City', type: 'text', required: true }, '', en)).toBeUndefined();
  });
});

describe('chatAnswerOf', () => {
  const region: FormField = { key: 'r', label: 'Region', type: 'select', options: ['NA', 'EU'] };
  const tags: FormField = { key: 'm', label: 'Tags', type: 'multiselect', options: ['Red', 'Blue'] };

  it('sends a select’s own words once its Other entry is chosen, and nothing while they are empty', () => {
    expect(chatAnswerOf(region, 'EU', null)).toBe('EU');
    expect(chatAnswerOf(region, 'EU', ' JP ')).toBe('JP');
    expect(chatAnswerOf(region, 'EU', ' ')).toBeNull();
  });

  it('puts a multiselect’s own words after the ticked options, once, and leaves out empty ones', () => {
    expect(chatAnswerOf(tags, ['Blue', 'Red'], 'Green')).toEqual(['Red', 'Blue', 'Green']);
    expect(chatAnswerOf(tags, ['Red'], 'Red')).toEqual(['Red']);
    expect(chatAnswerOf(tags, ['Red'], '  ')).toEqual(['Red']);
  });
});

describe('fieldValueText', () => {
  it('reads a stored answer as a person would, a dash for none', () => {
    expect(fieldValueText(nights, 3, en)).toBe('3 nights');
    expect(fieldValueText(nights, null, en)).toBe('—');
    expect(fieldValueText({ key: 'c', label: 'City', type: 'text' }, '', en)).toBe('—');
    expect(fieldValueText({ key: 'h', label: 'Hotel', type: 'checkbox' }, true, en)).toBe('Yes');
    expect(fieldValueText({ key: 'h', label: 'Hotel', type: 'checkbox' }, false, en)).toBe('No');
    const tags: FormField = { key: 'm', label: 'Tags', type: 'multiselect', options: ['红', '蓝'] };
    expect(fieldValueText(tags, ['红', '蓝'], en)).toBe('红, 蓝');
    expect(fieldValueText(tags, [], en)).toBe('—');
  });
});

describe('sliderStops', () => {
  const slider = (min: number, max: number, step?: number): FormField => ({ key: 's', label: 'Lines', type: 'slider', min, max, ...(step === undefined ? {} : { step }) });

  it('lists up to five stops, for a segmented control', () => {
    expect(sliderStops(slider(2, 6, 1))).toEqual([2, 3, 4, 5, 6]);
    expect(sliderStops(slider(1, 3))).toEqual([1, 2, 3]);
    expect(sliderStops(slider(0, 0.3, 0.1))).toEqual([0, 0.1, 0.2, 0.3]);
  });

  it('declines more stops, or a range its step does not divide', () => {
    expect(sliderStops(slider(0, 100, 10))).toBeNull();
    expect(sliderStops(slider(1, 6, 1))).toBeNull();
    expect(sliderStops(slider(0, 5, 2))).toBeNull();
    expect(sliderStops(nights)).toBeNull();
  });
});

describe('rangeText', () => {
  it('says a number box’s bounds, and nothing without them', () => {
    expect(rangeText(nights)).toBe('1–14');
    expect(rangeText({ key: 'n', label: 'N', type: 'number', min: 0 })).toBe('≥ 0');
    expect(rangeText({ key: 'n', label: 'N', type: 'number', max: 10 })).toBe('≤ 10');
    expect(rangeText({ key: 'n', label: 'N', type: 'number' })).toBeUndefined();
  });
});

describe('fieldPlaces', () => {
  const of = (...types: FormField['type'][]) => types.map((type, i): FormField => ({ key: String(i), label: String(i), type }));
  it('puts fields two by two, and gives the row to several lines, a multiselect and one left alone', () => {
    expect(fieldPlaces(of('multiselect', 'select', 'slider', 'text', 'date', 'checkbox'))).toEqual(['row', 'half', 'half', 'half', 'half', 'row']);
    expect(fieldPlaces(of('text', 'textarea', 'text'))).toEqual(['row', 'row', 'row']);
  });
  it('gives the row to a select too wide for half of it, and levels a tick with the control beside it', () => {
    expect(fieldPlaces(of('select', 'select', 'text'), new Set([0]))).toEqual(['row', 'half', 'half']);
    expect(fieldPlaces(of('number', 'checkbox', 'checkbox', 'checkbox'))).toEqual(['half', 'level', 'half', 'half']);
  });
});
