import { describe, expect, it } from 'vitest';

import { dateAt } from './datesInText.js';

const FIRST = { isFirst: true, isAfterADay: false };

/** What of a text reads as a date from its first digit past `before`. */
const read = (text: string, before = '', place = FIRST): string | undefined => {
  const end = dateAt(before + text, before.length, place);
  return end === undefined ? undefined : (before + text).slice(before.length, end);
};

describe('dateAt', () => {
  it.each([
    ['2026-12-31 14:30', '2026-12-31'],
    ['2026.12.31', '2026.12.31'],
    ['31.12.2026 14:30', '31.12.2026'],
    ['12-31-2026 2:30 PM', '12-31-2026'],
    ['31.12.26 14:30', '31.12.26'],
    ['31.12.26 14 Uhr', '31.12.26'],
    ['01.01.26-31.12.26', '01.01.26'],
    ['31 12 2026', '31 12 2026'],
    ['20261231 1430', '20261231'],
    ['20261231143005', '20261231143005'],
    ['20261231143005123', '20261231143005123'],
    ['01.2026-06.2027', '01.2026-06.2027'],
    ['2023 2024 2025', '2023 2024 2025'],
    ['09.00-17.30', '09.00-17.30'],
  ])('reads the date at the start of %s', (text, date) => {
    expect(read(text)).toBe(date);
  });

  it.each([
    '06.12.34.56.78',
    '06-12-34 56 78',
    '06 12 24 14 30',
    '45.12.2026',
    '2026-13-31',
    '20261331',
    '198505011234',
    '31.12.26.10',
    '2023 2024 555',
    '12.34-56.78',
    '09.12-17.30-45',
    '2026 06 12 34 56 78',
  ])('reads none at the start of %s', (text) => {
    expect(read(text)).toBeUndefined();
  });

  it.each([
    ['14-30-05 done', '14-30-05'],
    ['14-30 done', '14-30'],
    ['14 30 05', '14 30 05'],
    ['14.30.05.123', '14.30.05.123'],
    ['14.30.15.456', '14.30.15.456'],
  ])('reads the hour of %s after a day', (text, hour) => {
    expect(read(text, '2026-12-31 ', { isFirst: true, isAfterADay: true })).toBe(hour);
  });

  it.each([
    '06-12-34-56-78',
    '06-12-34 56 78',
    '20-12-34-56',
    '20-12 34-56',
    '06 12 34 56 78',
    '06 12 34-56-78',
    '06.12.34.56.78',
    '06.12 34 56 78',
    '06.12-34-56-78',
    '01-23.45.67.89',
    '12.34.56.78',
    '10.15.30.123',
  ])('reads none in the phone or the address %s after a day', (text) => {
    expect(read(text, '2026-12-31 ', { isFirst: true, isAfterADay: true })).toBeUndefined();
  });

  it('reads the year of a day alone before a phone in pairs, and a day and its hour in pairs', () => {
    expect(read('2026 06 12 34 56 78', '31/12/')).toBe('2026');
    expect(read('2026 06 12 34 56 78', '31 d\u00e9cembre ')).toBe('2026');
    expect(read('2026 06 12 34 56 78', 'in ')).toBe('2026');
    expect(read('2026 06 12 14 30 05')).toBe('2026 06 12');
    expect(read('2026 06 12 14 30')).toBe('2026 06 12');
  });

  it('reads what a slash, a colon, a month or a word before it says', () => {
    expect(read('2026 14 30', 'le 31/12/')).toBe('2026');
    expect(read('31 10.15.30', '2026/12/')).toBe('31');
    expect(read('05.123456', '14:30:')).toBe('05.123456');
    expect(read('30 06 12 34 56 78', '14:')).toBe('30');
    expect(read('31 2026 14', 'Dec ')).toBe('31 2026');
    expect(read('2026 14.30', '31 d\u00e9cembre ')).toBe('2026');
    expect(read('2026 12 345', 'in ')).toBe('2026');
    expect(read('2026 14 30', 'ref 31-12/')).toBeUndefined();
    expect(read('2026 12 345', 'lot ')).toBeUndefined();
  });

  it('reads an hour right after a day, and years, days in pairs and a day of two figures at the first digits alone', () => {
    const past = { isFirst: false, isAfterADay: false };
    expect(read('10.15.30', '', { isFirst: false, isAfterADay: true })).toBe('10.15.30');
    expect(read('10.15.30', '', past)).toBeUndefined();
    expect(read('06.12.34.56.78', '', { isFirst: true, isAfterADay: true })).toBeUndefined();
    for (const text of ['31 12 2026', '2023 2024', '31.12.26 14:30']) {
      expect(read(text, '06 ', past)).toBeUndefined();
    }
    expect(read('2026-12-31 14:30', '12345678 ', past)).toBe('2026-12-31');
  });
});
