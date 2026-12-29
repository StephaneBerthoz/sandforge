import { describe, expect, it } from 'vitest';
import { orphanParentsCopiedLines } from './orphanParentsCopiedLines.js';

describe('what a clone says of the parents it brought along', () => {
  const orphanParentsCopied = [
    { objectApiName: 'Contact', rows: 1 },
    { objectApiName: 'Account', rows: 12 },
  ];

  it('names them by object, and that they are among what it created', () => {
    expect(orphanParentsCopiedLines({ orphanParentsCopied })).toEqual([
      '',
      'brought along as missing parents: Contact 1, Account 12 (from outside the run, counted ' +
        'with the records it created)',
    ]);
  });

  it('says of a dry run what would be', () => {
    expect(orphanParentsCopiedLines({ orphanParentsCopied }, true)[1]).toBe(
      'would be brought along as missing parents: Contact 1, Account 12 (from outside the run, ' +
        'counted with the records it would create)',
    );
  });

  it('says nothing when it brought none', () => {
    expect(orphanParentsCopiedLines({})).toEqual([]);
  });
});
