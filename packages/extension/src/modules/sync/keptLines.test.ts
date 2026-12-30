import { describe, expect, it } from 'vitest';
import { fakeId } from '../../test/sampleSource.js';
import { laterStands } from './keptLines.js';

const ENDS = { ContactId: fakeId('003', 1), AccountId: fakeId('001', 1) };

describe('laterStands', () => {
  it.each([
    ['a line of what a call wrote over', { Id: fakeId('003', 1), Phone: 'typed' }, true],
    [
      'one of a case, which names a contact and an account too',
      { Id: fakeId('500', 1), ...ENDS },
      true,
    ],
    ['one of a relation a call wrote over', { Id: fakeId('07k', 1), Roles: 'Buyer' }, true],
    ['a relation kept whole before it was deleted', { Id: fakeId('07k', 1), ...ENDS }, false],
  ])('says of %s whether it takes the place of an earlier one', (_what, line, stands) => {
    expect(laterStands(line)).toBe(stands);
  });
});
