import { describe, expect, it } from 'vitest';
import { defaultAsListed, defaultValueWords } from './defaultValueWords.js';

describe('defaultValueWords', () => {
  it.each([
    ['date', 'a date, as "2026-12-31",'],
    ['datetime', 'a date and time, as "2026-12-31T09:00:00Z",'],
    ['time', 'a time, as "09:00:00.000Z",'],
    ['currency', 'a number'],
    ['int', 'a whole number'],
    ['boolean', 'true or false'],
    ['email', 'an email address'],
    ['textarea', 'a string'],
    [undefined, 'a value'],
  ])('says of a %s what it takes', (fieldType, words) => {
    expect(defaultValueWords({ fieldType })).toBe(words);
  });

  it('names the first values of a picklist, and says when there are more or none', () => {
    const picklist = (...activeValues: string[]) =>
      defaultValueWords({ fieldType: 'picklist', activeValues });

    expect(picklist('Hot', 'Warm')).toBe('one of its active values (Hot, Warm)');
    expect(picklist('1', '2', '3', '4', '5', '6')).toBe(
      'one of its active values (1, 2, 3, 4, 5, …)',
    );
    expect(picklist()).toBe('one of its values');
  });
});

describe('defaultAsListed', () => {
  it('writes a default the list of the field holds in another case as the list spells it', () => {
    const activeValues = ['Prospecting', 'Closed Won'];

    expect(defaultAsListed('closed won', { activeValues })).toBe('Closed Won');
    expect(defaultAsListed('Of our own', { activeValues })).toBe('Of our own');
    expect(defaultAsListed('2026-12-31', {})).toBe('2026-12-31');
    expect(defaultAsListed(12, { activeValues })).toBe(12);
  });
});
