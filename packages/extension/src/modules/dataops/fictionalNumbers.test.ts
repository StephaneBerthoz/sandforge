import { describe, expect, it } from 'vitest';

import { FictionalNumbers } from './fictionalNumbers.js';

const numbers = (): FictionalNumbers => new FictionalNumbers('the key of a run');

describe('FictionalNumbers', () => {
  it.each([
    ['01 98 76 54 32', /^06 39 98 \d\d \d\d$/],
    ['+33 1 98 76 54 32', /^\+33 6 39 98 \d\d \d\d$/],
    ['+33(0)1.98.76.54.32', /^\+33\(0\)6\.39\.98\.\d\d\.\d\d$/],
    ['0198765432', /^063998\d{4}$/],
    ['(415) 867-5309', /^\(063\) 998-\d{4}$/],
    // No form of the fiction has as many digits: with its country code.
    ['+49 1520 3920012', /^\+3363998\d{4}$/],
  ])('writes over %s a number of the range kept for fiction, in its layout', (value, layout) => {
    expect(numbers().over(value, 40)).toMatch(layout);
  });

  it('gives a number the same one each time and at the next run of the key, two numbers never one', () => {
    const [run, next] = [numbers(), numbers()];
    const read = Array.from({ length: 10_000 }, (_, at) => `01 98 76 ${`${at}`.padStart(4, '0')}`);
    const written = read.map((number) => run.over(number, 40));

    expect(new Set(written).size).toBe(10_000);
    expect(read.map((number) => run.over(number, 40))).toEqual(written);
    expect(read.map((number) => next.over(number, 40))).toEqual(written);
  });

  it('writes one no country gives once the whole range is given, two for two still', () => {
    const run = numbers();
    for (let at = 0; at < 10_000; at++) run.over(`01987${`${at}`.padStart(5, '0')}`);
    const past = Array.from({ length: 500 }, (_, at) =>
      run.over(`01 23 45 6${`${at}`.padStart(3, '0')}`),
    );

    expect(new Set(past).size).toBe(500);
    for (const number of past) expect(number).toMatch(/^\+343\d{11}$/);
    expect(run.over('01 23 45 6000', 40)).toBe(past[0]);
    // In a field too short for it, one of the range all the same, which another may hold.
    expect(run.over('01 23 45 6000', 12)).toMatch(/^\+3363998\d{4}$/);
  });

  it('gives a text the number of the field that holds it, however each writes it, past the range too', () => {
    const run = new FictionalNumbers('the key of a run', true);
    const lastOf = (number = ''): string => number.replace(/\D/g, '').slice(-4);
    expect(lastOf(run.inAText('+33 1 98 76 54 32'))).toBe(lastOf(run.over('01 98 76 54 32', 40)));
    expect(lastOf(run.over('0198765433', 40))).toBe(lastOf(run.inAText('01 98 76 54 33')));
    // One that an earlier masking or a Sync left is given another in both.
    for (const left of ['06 39 98 12 34', '+34312345678901']) {
      expect(lastOf(run.inAText(left))).toBe(lastOf(run.over(left, 40)));
      expect(lastOf(run.inAText(left))).not.toBe(lastOf(left));
    }

    for (let at = 0; at < 10_000; at++) run.over(`01987${`${at}`.padStart(5, '0')}`);
    const past = run.inAText('01 23 45 67 89');
    expect(past).toMatch(/^\+343\d{11}$/);
    expect(run.over('+33 1 23 45 67 89', 40)).toBe(past);
  });

  it('writes another over a number no country gives, which a Sync left', () => {
    expect(numbers().over('+34312345678901', 40)).toMatch(/^\+3363998\d{4}$/);
  });

  it('writes another over a number of the range, which an earlier masking left', () => {
    const run = numbers();
    const written = run.over('06 39 98 12 34', 40);

    expect(written).toMatch(/^06 39 98 \d\d \d\d$/);
    expect(written).not.toBe('06 39 98 12 34');
  });

  it('copies no word typed beside a number, or in place of one', () => {
    const run = numbers();

    expect(run.over('ask for Mrs Quill', 40)).toMatch(/^\+3363998\d{4}$/);
    expect(run.over('01 98 76 54 32 (Mrs Quill)', 40)).toMatch(/^\+3363998\d{4}$/);
    expect(run.over('0198765432 ext. 4', 40, true)).not.toBe(
      run.over('0198765432 ext 4', 40, true),
    );
  });

  it('writes the national form in a field too short for the country code, and nothing in one shorter still', () => {
    expect(numbers().over('+49 1520 3920012', 11)).toMatch(/^063998\d{4}$/);
    expect(numbers().over('0198765432', 9)).toBeUndefined();
  });

  it('writes one number for each a text holds, and nothing else of it', () => {
    const run = numbers();

    expect(run.overEach('Office 01 98 76 54 32')).toBe(run.over('01 98 76 54 32'));
    expect(run.overEach('Office 01 98 76 54 32, home 01.23.45.67.89')).toMatch(
      /^06 39 98 \d\d \d\d; 06\.39\.98\.\d\d\.\d\d$/,
    );
    // The last ones are left out of a field too short for all, none cut.
    expect(run.overEach('0198765432; 0123456789', 21)).toMatch(/^063998\d{4}$/);
    expect(run.overEach('ask for Mrs Quill')).toBeUndefined();
    expect(run.overEach('0198765432; 0123456789', 5)).toBeUndefined();
  });
});
