import { describe, expect, it } from 'vitest';

import type { OrgSession } from '../dataops/RecordRemoval.js';
import { recountInventory, recountRequestsOf } from './inventoryRecount.js';
import type { HeldInventory, HeldRow } from './orgInventory.js';

/*
 * A recount reads in the org the records the inventory says are left, by
 * their Ids, within its budget of requests, and says of each whether it is
 * there, changed since the run, or not found.
 */

const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const ids = (prefix: string, count: number, from = 1): string[] =>
  Array.from({ length: count }, (_, i) => fakeId(prefix, from + i));

/** A row of one object whose ids are all kept here. */
const row = (
  runId: string,
  objectApiName: string,
  list: string[],
  until?: HeldRow['until'],
): HeldRow => ({
  kind: 'seed',
  module: 'seed',
  surface: 'cli',
  runId,
  state: 'ended',
  objects: [{ objectApiName, left: list.length }],
  takeBack: {},
  ids: new Map([[objectApiName, list]]),
  ...(until ? { until } : {}),
});

const inventory = (...rows: HeldRow[]): HeldInventory => ({
  readAt: '2026-12-04T12:00:00.000Z',
  rows,
  notTracked: [],
  unread: [],
  panelRead: false,
  organizationIdKnown: true,
});

/** An org that answers each query with the records `answer` gives of the ids it names. */
function org(
  answer: (id: string) => Record<string, unknown> | undefined = (id) => ({ Id: id }),
): Pick<OrgSession, 'query'> & { sent: string[] } {
  const sent: string[] = [];
  return {
    sent,
    query: (soql) => {
      sent.push(soql);
      const named = [...soql.matchAll(/'([A-Za-z0-9]{15,18})'/g)].map((match) => match[1] ?? '');
      const records = named.flatMap((id) => answer(id) ?? []);
      return Promise.resolve({ totalSize: records.length, records });
    },
  };
}

describe('recountInventory', () => {
  it('reads 450 records in three requests, 200 Ids a list', async () => {
    const asked = org();
    const held = inventory(row('seed-1', 'Contact', ids('003', 450)));

    const recounted = await recountInventory(held, asked, { maxRequests: 50 });

    expect(recountRequestsOf(held)).toBe(3);
    expect(asked.sent).toHaveLength(3);
    expect(recounted.recount).toMatchObject({ requests: 3, maxRequests: 50 });
    expect(recounted.recount?.stoppedByBudget).toBeUndefined();
    expect(recounted.rows[0]?.objects).toEqual([
      { objectApiName: 'Contact', left: 450, present: 450 },
    ]);
  });

  it('stops at its budget, the newest rows first, and says what it left unread', async () => {
    const asked = org();
    const held = inventory(
      row('newest', 'Contact', ids('003', 450)),
      row('older', 'Account', ids('001', 10)),
    );

    const recounted = await recountInventory(held, asked, { maxRequests: 2 });

    expect(asked.sent).toHaveLength(2);
    expect(recounted.recount).toMatchObject({ requests: 2, maxRequests: 2, stoppedByBudget: true });
    expect(recounted.rows[0]?.objects).toEqual([
      { objectApiName: 'Contact', left: 450, present: 400, notRecounted: 50 },
    ]);
    expect(recounted.rows[1]?.objects).toEqual([
      { objectApiName: 'Account', left: 10, present: 0, notRecounted: 10 },
    ]);
  });

  it('holds its budget to every request the org received for it, what connected to it among them, where they are counted', async () => {
    const asked = org();
    const held = inventory(row('seed-1', 'Contact', ids('003', 450)));

    const recounted = await recountInventory(held, asked, {
      maxRequests: 6,
      sent: () => 4 + asked.sent.length,
    });

    expect(asked.sent).toHaveLength(2);
    expect(recounted.recount).toMatchObject({ requests: 6, stoppedByBudget: true });
    expect(recounted.rows[0]?.objects).toEqual([
      { objectApiName: 'Contact', left: 450, present: 400, notRecounted: 50 },
    ]);
  });

  it('never sends more requests than its budget, whatever the rows hold', async () => {
    for (const budget of [1, 3, 7]) {
      const asked = org();
      await recountInventory(
        inventory(row('a', 'Contact', ids('003', 1000)), row('b', 'Case', ids('500', 999))),
        asked,
        { maxRequests: budget },
      );
      expect(asked.sent.length).toBeLessThanOrEqual(budget);
    }
  });

  it('says a record modified after the run changed, on the org’s clock, or on this machine’s with its leeway', async () => {
    const modified: Record<string, string> = {
      [fakeId('001', 1)]: '2026-12-01T10:00:01.000+0000',
      [fakeId('001', 2)]: '2026-12-01T09:59:59.000+0000',
      [fakeId('003', 1)]: '2026-12-01T10:00:05.000+0000',
      [fakeId('003', 2)]: '2026-12-01T10:00:11.000+0000',
    };
    const asked = org((id) =>
      modified[id] !== undefined ? { Id: id, LastModifiedDate: modified[id] } : undefined,
    );

    const recounted = await recountInventory(
      inventory(
        row('org-clock', 'Account', [fakeId('001', 1), fakeId('001', 2), fakeId('001', 3)], {
          at: '2026-12-01T10:00:00.000Z',
          clock: 'org',
        }),
        row('machine-clock', 'Contact', [fakeId('003', 1), fakeId('003', 2)], {
          at: '2026-12-01T10:00:00.000Z',
          clock: 'machine',
        }),
      ),
      asked,
      { maxRequests: 50 },
    );

    expect(recounted.rows[0]?.objects).toEqual([
      { objectApiName: 'Account', left: 3, present: 1, changedSince: 1, notFound: 1 },
    ]);
    // Five seconds past the end, within the leeway this machine's clock is granted: unchanged.
    expect(recounted.rows[1]?.objects).toEqual([
      { objectApiName: 'Contact', left: 2, present: 1, changedSince: 1 },
    ]);
    expect(asked.sent[0]).toMatch(
      /^SELECT Id, CreatedDate, LastModifiedDate FROM Account WHERE Id IN \(/,
    );
  });

  it('takes a record no older than its last change for one nobody changed, however long the last call took', async () => {
    // Killed during a call the org took a minute over: its records are dated
    // past the run's last word, the second changed by hand since.
    const landed = '2026-12-01T10:01:00.000+0000';
    const asked = org((id) => ({
      Id: id,
      CreatedDate: landed,
      LastModifiedDate:
        id === fakeId('003', 2) ? '2026-12-01T10:03:00.000+0000' : '2026-12-01T10:01:01.000+0000',
    }));

    const recounted = await recountInventory(
      inventory(
        row('killed', 'Contact', [fakeId('003', 1), fakeId('003', 2)], {
          at: '2026-12-01T10:00:00.000Z',
          clock: 'machine',
        }),
      ),
      asked,
      { maxRequests: 50 },
    );

    expect(recounted.rows[0]?.objects).toEqual([
      { objectApiName: 'Contact', left: 2, present: 1, changedSince: 1 },
    ]);
  });

  it('reads an assignment for whether it is there alone, it keeps no date of change', async () => {
    const asked = org();

    await recountInventory(
      inventory(row('mute', 'PermissionSetAssignment', [fakeId('0Pa', 1)])),
      asked,
      {
        maxRequests: 50,
      },
    );

    expect(asked.sent).toEqual([
      `SELECT Id FROM PermissionSetAssignment WHERE Id IN ('${fakeId('0Pa', 1)}')`,
    ]);
  });

  it('reads no creation date of a share, which keeps none', async () => {
    const asked = org();

    await recountInventory(inventory(row('sync', 'AccountShare', [fakeId('00r', 1)])), asked, {
      maxRequests: 50,
    });

    expect(asked.sent).toEqual([
      `SELECT Id, LastModifiedDate FROM AccountShare WHERE Id IN ('${fakeId('00r', 1)}')`,
    ]);
  });

  it('sends no query for an object whose name is not one, and counts its records not recounted', async () => {
    const asked = org();

    const recounted = await recountInventory(
      inventory(
        row('bad', 'Account WHERE Id != null', [fakeId('001', 1)]),
        row('good', 'Case', [fakeId('500', 1)]),
      ),
      asked,
      { maxRequests: 50 },
    );

    expect(asked.sent).toEqual([
      `SELECT Id, CreatedDate, LastModifiedDate FROM Case WHERE Id IN ('${fakeId('500', 1)}')`,
    ]);
    expect(recounted.rows[0]?.objects[0]).toMatchObject({ notRecounted: 1, present: 0 });
    expect(recounted.recount?.failedObjects).toEqual(['Account WHERE Id != null']);
  });

  it('counts not recounted what no id here names, and sums an environment’s runs under it', async () => {
    const asked = org();
    const users: HeldRow = {
      ...row('run-1', 'PermissionSetAssignment', []),
      objects: [{ objectApiName: 'PermissionSetAssignment', left: 2 }],
    };
    const env: HeldRow = {
      ...row('qa', 'Contact', []),
      kind: 'environment',
      objects: [{ objectApiName: 'Contact', left: 3 }],
      ids: new Map(),
      runs: [row('env-seed', 'Contact', [fakeId('003', 1), fakeId('003', 2)])],
    };

    const recounted = await recountInventory(inventory(users, env), asked, { maxRequests: 50 });

    expect(recounted.rows[0]?.objects).toEqual([
      { objectApiName: 'PermissionSetAssignment', left: 2, notRecounted: 2 },
    ]);
    expect(recounted.rows[1]?.objects).toEqual([
      { objectApiName: 'Contact', left: 3, present: 2, notRecounted: 1 },
    ]);
  });
});
