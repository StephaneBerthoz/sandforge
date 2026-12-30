import { describe, expect, it } from 'vitest';
import { wordedIn } from './wordedTexts.js';

const isWorded = wordedIn([
  '{{number}} [record|records] held back for want of {{apiNames}}',
  'Copying file {{at}} of {{of}} ({{size}})',
  'dry-run {{apiName}}: {{why}}',
  'the target holds no record of these ids',
]);
/** The words of a text written with `<>` where something is put in it. */
const words = (text: string): string[] => text.split('<>');

describe('wordedIn', () => {
  it.each([
    'Copying file <> of <> (<>)',
    ', <> record held back for want of <>',
    ', <> records held back for want of <>',
    '[dry-run] <>: ',
    'for want of <>: the target holds no record of these ids',
    'Case',
    ' (<>, <>)',
    '',
  ])('holds "%s", whole or piece by piece', (text) => {
    expect(isWorded(words(text))).toBe(true);
  });

  it.each([
    'Copying the file <> of <> (<>)',
    'Copying files <> of <>',
    ', <> records held back for want of a user',
    '<> record held back: the target holds no record of these names',
    'the target holds a record of <>',
    'record held up',
  ])('does not hold "%s"', (text) => {
    expect(isWorded(words(text))).toBe(false);
  });
});
