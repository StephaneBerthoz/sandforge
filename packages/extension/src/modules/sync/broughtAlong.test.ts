import { describe, expect, it } from 'vitest';
import type { SyncUndeleteObjectResult } from '@sandforge/shared';
import { fakeId } from '../../test/sampleSource.js';
import { alongCounts, broughtBackWith, withWhatCameAlong } from './broughtAlong.js';

const [A, B] = [fakeId('001', 1), fakeId('001', 2)];
const [T, U] = [fakeId('00T', 1), fakeId('00T', 2)];
const R = fakeId('07k', 1);

const WENT = [
  {
    objectApiName: 'Task',
    rows: [
      { id: T, under: A },
      { id: U, under: B },
    ],
  },
  { objectApiName: 'AccountContactRelation', rows: [{ id: R, under: A }] },
];

const undeleted = (more: Partial<SyncUndeleteObjectResult> = {}): SyncUndeleteObjectResult => ({
  objectApiName: 'Account',
  planned: 1,
  undeleted: 1,
  alreadyBack: 0,
  goneForGood: 0,
  refused: 0,
  reasons: [],
  ...more,
});

describe('what comes back with the records a run deleted', () => {
  it('is what went with those brought back, less what the run counts among its own', () => {
    const deleted = [
      { objectApiName: 'Account', ids: [A, B] },
      // A relation that never comes back is named with what the run deleted.
      { objectApiName: 'AccountContactRelation', ids: [R] },
    ];
    const back = broughtBackWith({ wentAlong: WENT, deleted }, [A.slice(0, 15)]);

    expect(back).toEqual([{ objectApiName: 'Task', ids: [T] }]);
    expect(alongCounts(back)).toEqual([{ objectApiName: 'Task', records: 1 }]);
    expect(broughtBackWith({ deleted }, [A])).toEqual([]);
  });

  it('is counted as the org holds it again, once its records are back', async () => {
    const asked: string[] = [];
    const org = {
      query: async (soql: string) => {
        asked.push(soql);
        if (soql.includes('AccountContactRelation')) throw new Error('INVALID_TYPE');
        return { records: [{ Id: T }] };
      },
    };
    const plan = [
      {
        objectApiName: 'Account',
        along: [
          { objectApiName: 'Task', ids: [T, U] },
          { objectApiName: 'AccountContactRelation', ids: [R] },
        ],
      },
      { objectApiName: 'Contact' },
    ];
    const contacts = undeleted({ objectApiName: 'Contact' });

    const [accounts, others] = await withWhatCameAlong(org, plan, [undeleted(), contacts]);

    expect(accounts.cameAlong).toEqual([
      { objectApiName: 'Task', planned: 2, back: 1 },
      { objectApiName: 'AccountContactRelation', planned: 1, back: 0, unread: 'INVALID_TYPE' },
    ]);
    expect(others).toEqual(contacts);
    expect(asked[0]).toBe(`SELECT Id FROM Task WHERE Id IN ('${T}', '${U}')`);
  });

  it('is not looked for when none of its records came back', async () => {
    const org = {
      query: async () => {
        throw new Error('nothing to ask');
      },
    };
    const plan = [{ objectApiName: 'Account', along: [{ objectApiName: 'Task', ids: [T] }] }];
    const refused = undeleted({ undeleted: 0, refused: 1 });

    expect(await withWhatCameAlong(org, plan, [refused])).toEqual([refused]);
  });
});
