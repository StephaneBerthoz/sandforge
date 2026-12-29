import { describe, expect, it } from 'vitest';
import { countOrphanParentCopied, orphanParentsCopiedOf } from './orphanParentsCopied.js';

const tally = (simulated: unknown = null) => ({
  orphanParentsCopied: new Map<string, number>(),
  simulated,
  successCount: 1,
  wouldInsertCount: 0,
});

describe('the parents a run brought along', () => {
  it('are counted by object, with the records the run created', () => {
    const run = tally();
    for (const object of ['Contact', 'Account', 'Contact']) countOrphanParentCopied(run, object);

    expect(run).toMatchObject({ successCount: 4, wouldInsertCount: 0 });
    expect(orphanParentsCopiedOf(run)).toEqual({
      orphanParentsCopied: [
        { objectApiName: 'Contact', rows: 2 },
        { objectApiName: 'Account', rows: 1 },
      ],
    });
  });

  it('are counted by a simulation with what it would create, never as created', () => {
    const run = tally(new Set());
    countOrphanParentCopied(run, 'Contact');

    expect(run).toMatchObject({ successCount: 1, wouldInsertCount: 1 });
    expect(orphanParentsCopiedOf(run)).toEqual({
      orphanParentsCopied: [{ objectApiName: 'Contact', rows: 1 }],
    });
  });

  it('are not said by a run that brought none', () => {
    expect(orphanParentsCopiedOf(tally())).toEqual({});
  });
});
