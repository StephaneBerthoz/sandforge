import { describe, expect, it } from 'vitest';
import type { RewindDiff, RewindDiffObject } from '@sandforge/shared';

import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import {
  asksOnStaging,
  deploymentAsksOnStaging,
  rewindWrites,
  stagingRefusal,
  stagingRequest,
  stagingWords,
  undoWrites,
  type ActWrites,
} from './stagingQuestion.js';

/** One object of a preview, with nothing to do unless told. */
const object = (
  objectApiName: string,
  counts: Partial<Record<'toDelete' | 'toGiveBack' | 'toBringBack', number>> = {},
): RewindDiffObject => ({
  objectApiName,
  toDelete: { createdSince: counts.toDelete ?? 0, broughtBackSince: 0, comesBackWithParent: 0 },
  toGiveBack: { records: counts.toGiveBack ?? 0, fields: 0, clearedLookups: 0 },
  toBringBack: { inBin: counts.toBringBack ?? 0, withParent: 0, deletedWhileTaken: 0 },
  cannotUndo: [],
  outside: [],
  touched: 0,
  unexplained: 0,
  lastChangedBy: {},
  notCompared: [],
});

const diffOf = (...objects: RewindDiffObject[]): Pick<RewindDiff, 'objects'> => ({ objects });

const writes = (over: Partial<ActWrites> = {}): ActWrites => ({
  deletes: 0,
  others: 0,
  adds: false,
  deletedObjects: [],
  objects: [],
  ...over,
});

/** The question the guard puts of what `of` writes, or none. */
const questionOf = (of: ActWrites | undefined): string | undefined => {
  const check = new ProductionGuard({ orgNameOf: () => 'UAT' }).check(stagingRequest('org-1', of));
  return check.requiresConfirmation ? check.question : undefined;
};

describe('what Production Guard asks of a rewind and its undo', () => {
  it('asks before a rewind that deletes, naming how many records and of what, and what else it writes', () => {
    const of = rewindWrites(
      diffOf(
        object('Account', { toDelete: 2, toGiveBack: 1 }),
        object('Contact', { toDelete: 1 }),
        object('Lead', { toBringBack: 3 }),
      ),
    );

    expect(of).toMatchObject({ deletes: 3, others: 4, adds: true });
    expect(of.deletedObjects).toEqual(['Account', 'Contact']);
    expect(questionOf(of)).toBe(
      'Delete at most 3 records (Account, Contact), plus the records it gives back or brings ' +
        'back, in the staging org "UAT".',
    );
  });

  it('asks nothing of one that gives a few values back and deletes nothing, and asks past 10,000 records', () => {
    expect(asksOnStaging(rewindWrites(diffOf(object('Account', { toGiveBack: 4 }))))).toBe(false);
    expect(asksOnStaging(writes({ others: 10_000, objects: ['Account'] }))).toBe(false);
    expect(asksOnStaging(writes({ others: 10_001, objects: ['Account'] }))).toBe(true);
    expect(questionOf(writes({ others: 10_001, adds: true, objects: ['Account'] }))).toContain(
      '10001 records (Account)',
    );
  });

  it('names eight objects at most, and asks of a rewind whose writes nobody counted', () => {
    const many = Array.from({ length: 12 }, (_, n) => `Object${n}__c`);
    expect(questionOf(writes({ deletes: 12, deletedObjects: many }))).toContain(
      'Object0__c, Object1__c, Object2__c, Object3__c, Object4__c, Object5__c, Object6__c, Object7__c, …)',
    );
    expect(asksOnStaging(undefined)).toBe(true);
    // No object of the org is called so: the question names none.
    expect(questionOf(undefined)).not.toContain('RewindData');
  });

  it('counts for an undo what goes to the bin with a record it sends there, and what comes back with one', () => {
    const counts = { bringBack: 2, bringBackAlong: 1, giveBack: 3, remove: 4, along: 5 };
    expect(
      undoWrites({
        ...counts,
        remade: 0,
        drafted: 0,
        objects: { removed: ['Account'], written: ['Account', 'Lead'] },
      }),
    ).toEqual({
      deletes: 9,
      others: 6,
      adds: true,
      deletedObjects: ['Account'],
      objects: ['Account', 'Lead'],
    });
    expect(undoWrites(undefined)).toBeUndefined();
  });
});

describe('what the command line says of it', () => {
  it('says why it asks, and refuses with the flag that lets it go on', () => {
    expect(stagingWords('UAT')).toBe('UAT is a sandbox marked Staging, which may hold real data.');
    expect(stagingRefusal('UAT', 'rewind')).toEqual({
      code: 'STAGING_UNCONFIRMED',
      message:
        'UAT is a sandbox marked Staging, which may hold real data. SandForge asks before a ' +
        'rewind deletes records there, or writes more than 10,000. Rewind refused; give ' +
        '--accept-staging to rewind all the same. No record was written.',
    });
    expect(stagingRefusal('UAT', 'undo').message).toContain(
      'Undo refused; give --accept-staging to undo the rewind all the same.',
    );
  });

  it('asks before any deployment, and says nothing was deployed, a deployment writing no record', () => {
    expect(deploymentAsksOnStaging()).toBe(true);
    expect(stagingRefusal('UAT', 'deployment').message).toBe(
      'UAT is a sandbox marked Staging, which may hold real data. SandForge asks before metadata ' +
        'is deployed there. Deployment refused; give --accept-staging to deploy it all the same. ' +
        'Nothing was deployed.',
    );
  });
});
