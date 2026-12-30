import { describe, expect, it } from 'vitest';
import { ParentsBroughtAlong } from './ParentsBroughtAlong.js';
import { countOrphanParentCopied, parentsBroughtOf } from './orphanParentsCopied.js';

const tally = (simulated: unknown = null) => {
  const inTarget = new Map<string, string>();
  return {
    orphanParentsCopied: new Map<string, number>(),
    simulated,
    successCount: 1,
    wouldInsertCount: 0,
    notWritten: { brought: new ParentsBroughtAlong() },
    orphanExpander: { capReport: () => null },
    remapper: {
      get: (id: string) => inTarget.get(id),
      isCreated: (id: string) => inTarget.has(id),
    },
    inTarget,
  };
};

const CONTACT = { Id: '003000000000001AAA' };

describe('the parents a run brought along', () => {
  it('are counted by object, with the records the run created', () => {
    const run = tally();
    for (const object of ['Contact', 'Account', 'Contact'])
      countOrphanParentCopied(run, object, CONTACT);

    expect(run).toMatchObject({ successCount: 4, wouldInsertCount: 0 });
    expect(parentsBroughtOf(run)).toEqual({
      orphanParentsCopied: [
        { objectApiName: 'Contact', rows: 2 },
        { objectApiName: 'Account', rows: 1 },
      ],
    });
  });

  it('are counted by a simulation with what it would create, never as created', () => {
    const run = tally(new Set());
    countOrphanParentCopied(run, 'Contact', CONTACT);

    expect(run).toMatchObject({ successCount: 1, wouldInsertCount: 1 });
    expect(parentsBroughtOf(run)).toEqual({
      orphanParentsCopied: [{ objectApiName: 'Contact', rows: 1 }],
    });
  });

  it('are named when they end alone, with those past the most the run copies', () => {
    const run = {
      ...tally(),
      orphanExpander: { capReport: () => ({ cap: 1, notCopied: 2, objects: ['Account'] }) },
    };
    countOrphanParentCopied(run, 'Contact', CONTACT);
    run.inTarget.set(CONTACT.Id, '003T00000000001AAA');
    run.notWritten.brought.saw({ Id: '07k000000000001AAA', ContactId: CONTACT.Id }, false);

    expect(parentsBroughtOf(run)).toEqual({
      orphanParentsCapped: { cap: 1, notCopied: 2, objects: ['Account'] },
      orphanParentsCopied: [{ objectApiName: 'Contact', rows: 1 }],
      parentsLeftAlone: [{ objectApiName: 'Contact', rows: 1, ids: ['003T00000000001AAA'] }],
    });
  });

  it('are not said by a run that brought none', () => {
    expect(parentsBroughtOf(tally())).toEqual({});
  });
});
