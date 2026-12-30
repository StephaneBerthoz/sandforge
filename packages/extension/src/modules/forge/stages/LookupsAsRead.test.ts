import { describe, expect, it, vi } from 'vitest';
import type { PendingFkUpdate } from './BatchWriter.js';
import { owedAsRead } from './LookupsAsRead.js';
import type { TargetHeldLookup } from './TargetHolds.js';

const WHAT: TargetHeldLookup = { name: 'WhatId', referenceTo: ['Account', 'Case'] };
const ACCOUNT: TargetHeldLookup = { name: 'AccountId', referenceTo: ['Account'] };

const owes = (sourceRefId: string, more: Partial<PendingFkUpdate> = {}): PendingFkUpdate => ({
  objectApiName: 'Event',
  newId: `new-${sourceRefId}`,
  sourceId: `source-${sourceRefId}`,
  fieldName: 'WhatId',
  sourceRefId,
  ...more,
});

/** What the run finds of `outside`, its target holding `there`. */
async function found(
  outside: PendingFkUpdate[],
  { there = ['here'], keepsIds = true }: { there?: string[]; keepsIds?: boolean } = {},
) {
  const heldOf = vi.fn(
    async (_lookups: readonly TargetHeldLookup[], rows: readonly Record<string, unknown>[]) =>
      new Set(
        rows.flatMap((row) => Object.values(row).map(String)).filter((id) => there.includes(id)),
      ),
  );
  const asRead = await owedAsRead(outside, {
    keepsIds,
    lookupOf: ({ fieldName }) =>
      ({ WhatId: WHAT, Related_To__c: WHAT, AccountId: ACCOUNT })[fieldName],
    heldOf,
  });
  return { asRead: [...asRead], heldOf };
}

describe('the lookups owed at a record the run never read', () => {
  it('are filled in as read where the target holds it, each asked under the name it was read with', async () => {
    const [here, gone] = [owes('here', { fieldName: 'Related_To__c' }), owes('gone')];
    const { asRead, heldOf } = await found([here, gone]);

    expect(asRead).toEqual([here]);
    expect(heldOf.mock.calls).toEqual([[[WHAT], [{ WhatId: 'here' }, { WhatId: 'gone' }]]]);
  });

  it('stay empty, the target asked nothing, where no update may fill them in or the run sends no id as read', async () => {
    const { asRead, heldOf } = await found([
      owes('here', { insertOnly: true }),
      // Sent, an email takes no update.
      owes('here', { objectApiName: 'EmailMessage' }),
      // A lookup at one object waits for its record alone.
      owes('here', { fieldName: 'AccountId' }),
      owes('here', { fieldName: 'Unknown__c' }),
    ]);
    const nullified = await found([owes('here')], { keepsIds: false });

    for (const run of [{ asRead, heldOf }, nullified]) {
      expect(run.asRead).toEqual([]);
      expect(run.heldOf).not.toHaveBeenCalled();
    }
  });
});
