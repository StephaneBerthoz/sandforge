import { describe, expect, it, vi } from 'vitest';

import { MemoryRemovalOrg } from '../../test/memoryRemovalOrg.js';
import { removeRunRecords } from './ForgeRunRemoval.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The target makes a copy of an event a run writes in the calendar of each
 * user it invites. An invitee may set the reminder of theirs: it says nothing
 * of the account the event is on.
 */

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const ACCOUNT = id('001', 1);
const [EVENT, COPY] = [id('00U', 1), id('00U', 2)];
const INVITEE = id('005', 2);

const DURING = '2026-12-02T10:02:00.000Z';
const SINCE = '2026-12-02T11:00:00.000Z';

/** An account and an event a run wrote, and the copy the platform made of the event, changed since. */
function withCopy(IsChild: boolean): MemoryRemovalOrg {
  const org = new MemoryRemovalOrg(
    { Account: [{ childSObject: 'Event', field: 'WhatId', cascadeDelete: true }] },
    { now: () => Date.parse('2026-12-03T09:00:00.000Z') },
  );
  org.add('Account', { Id: ACCOUNT, Name: 'Made' }, DURING);
  org.add('Event', { Id: EVENT, Subject: 'Visit', WhatId: ACCOUNT, IsChild: false }, DURING);
  org.add(
    'Event',
    {
      Id: COPY,
      Subject: 'Visit',
      WhatId: ACCOUNT,
      IsChild,
      LastModifiedById: INVITEE,
      LastModifiedDate: SINCE,
    },
    DURING,
  );
  return org;
}

const removal = (org: MemoryRemovalOrg) =>
  removeRunRecords(
    org,
    [
      { objectApiName: 'Event', ids: [EVENT] },
      { objectApiName: 'Account', ids: [ACCOUNT] },
    ],
    {
      runStartedAt: new Date('2026-12-02T10:00:00.000Z'),
      runEndedAt: new Date('2026-12-02T10:05:00.000Z'),
      includeChanged: false,
    },
  );

describe('removing an account whose event invites users', () => {
  it('is not held back by the copy an invitee set the reminder of since the run', async () => {
    const outcome = await removal(withCopy(true));

    expect(outcome.objects.map(({ deleted }) => deleted)).toEqual([1, 1]);
    expect(outcome.objects[1]).toMatchObject({ keptDependents: 0 });
  });

  it('is held back by an event of its own someone changed since', async () => {
    const outcome = await removal(withCopy(false));

    expect(outcome.objects[1]).toMatchObject({ deleted: 0, keptDependents: 1 });
  });
});
