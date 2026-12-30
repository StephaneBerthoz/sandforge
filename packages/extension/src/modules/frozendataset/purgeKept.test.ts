import { describe, expect, it } from 'vitest';
import { CHANGED_SINCE_SENT } from '../../core/common/changedSinceSent.js';
import { fakeId } from '../../test/sampleSource.js';
import type { PurgeReport, TargetObjectDescribe, TargetOrgAccess } from './loadTypes.js';
import { PurgeKept, residualsToGo } from './purgeKept.js';

const [ACCOUNT, OTHER] = [fakeId('001', 1), fakeId('001', 2)];
const [CASE, TASK] = [fakeId('500', 1), fakeId('00T', 1)];

const lookup = (name: string, ...referenceTo: string[]) => ({
  name,
  type: 'reference',
  createable: true,
  nillable: true,
  defaultedOnCreate: false,
  referenceTo,
});

const DESCRIBES: Record<string, TargetObjectDescribe> = {
  Account: {
    name: 'Account',
    fields: [],
    cascadeChildren: [{ childSObject: 'Task', field: 'WhatId' }],
  },
  Case: {
    name: 'Case',
    fields: [lookup('AccountId', 'Account')],
    cascadeChildren: [{ childSObject: 'Task', field: 'WhatId' }],
  },
  Task: { name: 'Task', fields: [lookup('WhatId', 'Account', 'Case'), lookup('OwnerId', 'User')] },
};

const LISTED = {
  sobjects: [
    { name: 'Account', keyPrefix: '001' },
    { name: 'Case', keyPrefix: '500' },
  ],
};

const refused = (id: string, why: string) => ({ id, success: false, errors: [why] });

function purge(
  describeGlobal: Pick<TargetOrgAccess, 'describeGlobal'> = { describeGlobal: async () => LISTED },
) {
  const asked: string[] = [];
  const kept = new PurgeKept(
    {
      query: async (orgId, soql) => {
        asked.push(`${orgId}: ${soql}`);
        return soql.includes('FROM Task')
          ? [{ Id: TASK, WhatId: CASE, OwnerId: fakeId('005', 1) }]
          : [{ Id: CASE, AccountId: ACCOUNT }];
      },
      describe: async (_orgId, name) => DESCRIBES[name],
      ...describeGlobal,
    },
    'org-1',
  );
  const failures: PurgeReport['failures'] = [];
  const sent = (objectApiName: string, ...ids: string[]): string[] =>
    kept.sendable(objectApiName, ids, (failure) => failures.push(failure));
  return { kept, failures, sent, asked };
}

describe('PurgeKept', () => {
  it('holds nothing back, and reads nothing, while no record was left as changed', async () => {
    const { kept, sent, failures, asked } = purge();

    await kept.answered('Task', [TASK], [refused(TASK, 'DELETE_FAILED: no')]);

    expect(sent('Task', TASK)).toEqual([TASK]);
    expect(sent('Case', CASE)).toEqual([CASE]);
    expect(failures).toEqual([]);
    expect(asked).toEqual([]);
  });

  it('sends no more a record left as changed, nor what the target would delete it with', async () => {
    const { kept, sent, failures } = purge();

    await kept.answered('Task', [TASK], [refused(TASK, `${CHANGED_SINCE_SENT}: not deleted`)]);

    expect(sent('Task', TASK)).toEqual([]);
    expect(sent('Case', CASE)).toEqual([]);
    // The case hangs from no account: the target clears the lookup of one it keeps.
    expect(sent('Account', ACCOUNT, OTHER)).toEqual([ACCOUNT, OTHER]);
    expect(failures).toEqual([
      {
        objectApiName: 'Case',
        recordId: CASE,
        errors: [
          'Kept: Task records that stay hang from them, and the org deletes such records along.',
        ],
      },
    ]);
  });

  it('keeps every record left to purge, with why, where the target does not list its objects', async () => {
    const { kept, sent, failures } = purge({});

    await kept.answered('Task', [TASK], [refused(TASK, `${CHANGED_SINCE_SENT}: not deleted`)]);

    expect(sent('Account', OTHER)).toEqual([]);
    expect(failures).toEqual([
      {
        objectApiName: 'Account',
        recordId: OTHER,
        errors: [expect.stringContaining('its list of objects was not read')],
      },
    ]);
  });
});

describe('residualsToGo', () => {
  it('counts what a purge has yet to delete: neither what is settled nor what it deactivates', () => {
    const toGo = residualsToGo(
      new Map([
        ['Task', [TASK]],
        ['Case', [CASE]],
        ['Account', [ACCOUNT, OTHER]],
      ]),
      new Set([TASK.slice(0, 15), OTHER.slice(0, 15)]),
      { Case: 'Hidden__c' },
    );

    expect(Object.fromEntries(toGo)).toEqual({ Task: 0, Case: 0, Account: 1 });
  });
});
