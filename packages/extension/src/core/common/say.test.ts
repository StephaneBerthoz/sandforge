import { describe, it, expect } from 'vitest';
import { inEnglish } from './say';

describe('inEnglish', () => {
  it('puts each value at its name, and leaves a name it was given no value for', () => {
    expect(
      inEnglish('{count} records of {object}, {object} alone, {other}', {
        count: 2,
        object: 'Lead',
      }),
    ).toBe('2 records of Lead, Lead alone, {other}');
    expect(inEnglish('Nothing to put.')).toBe('Nothing to put.');
  });

  it('does not read a value it put as a name', () => {
    expect(inEnglish('{reason} on {object}', { reason: '{object}', object: 'Lead' })).toBe(
      '{object} on Lead',
    );
  });
});
