import { describe, expect, it } from 'vitest';
import { wordedIn } from './wordedTexts.js';

const isWorded = wordedIn([
  '{{number}} [record|records] held back for want of {{apiNames}}',
  'Copying file {{at}} of {{of}} ({{size}})',
  'dry-run {{apiName}}: {{why}}',
  'the target holds no record of these ids',
  'Not written: {{lookup}} may not be left empty',
  /^Set to (?<status>[^,]+) for the delete(?:, then back to (?<former>.+)|, and left there)\.?$/,
  /^(?:the run's|another) user \((?=\w)(?<name>[\s\S]+?)\)$/i,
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
    // A field the text names itself, where the table holds any.
    'Not written: OwnerId may not be left empty',
    // Of a pattern: each of its choices, and what it takes as a hole.
    'Set to <> for the delete.',
    'Set to <> for the delete, then back to <>',
    'for the delete, and left there',
    "the run's user (<>)",
    'another user (<>)',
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
    'Not written: OwnerId may be left empty',
    'Set to <> for the update.',
    'for the delete, then left there',
    'one user (<>)',
  ])('does not hold "%s"', (text) => {
    expect(isWorded(words(text))).toBe(false);
  });
});
