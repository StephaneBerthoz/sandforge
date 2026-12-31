import { describe, expect, it, vi } from 'vitest';
import { inBothWays, onceOfEach, onceOfEachName } from './readOnce.js';

describe('onceOfEach', () => {
  it('reads each value once, and another that says the same by itself', () => {
    const read = vi.fn(({ original }: { original: string }) => original.length);
    const lengthOf = onceOfEach(read);
    const name = { original: 'Quorvath' };

    expect([lengthOf(name), lengthOf(name), lengthOf({ original: 'Quorvath' })]).toEqual([8, 8, 8]);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('keeps an answer that is nothing or false as any other', () => {
    const read = vi.fn((_value: object) => undefined);
    const nothingOf = onceOfEach(read);
    const value = {};

    expect(nothingOf(value)).toBeUndefined();
    expect(nothingOf(value)).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(1);
  });
});

describe('onceOfEachName', () => {
  it('reads each name once, and past those it keeps reads on', () => {
    const read = vi.fn((name: string) => name.length);
    const lengthOf = onceOfEachName(read);

    expect([lengthOf('Phone'), lengthOf('Phone'), lengthOf('MobilePhone')]).toEqual([5, 5, 11]);
    expect(read).toHaveBeenCalledTimes(2);

    for (let n = 0; n < 50_000; n++) lengthOf(`Field_${n}__c`);
    expect(lengthOf('Phone')).toBe(5);
  });
});

describe('inBothWays', () => {
  it('reads each value once for each way its letters are compared', () => {
    const read = vi.fn(({ original }: { original: string }, everyLetter: boolean) =>
      everyLetter ? original.replace('ı', 'i') : original,
    );
    const wordOf = inBothWays(read);
    const name = { original: 'Aydın' };

    expect([wordOf(name, true), wordOf(name, false), wordOf(name, true)]).toEqual([
      'Aydin',
      'Aydın',
      'Aydin',
    ]);
    expect(read).toHaveBeenCalledTimes(2);
  });
});
