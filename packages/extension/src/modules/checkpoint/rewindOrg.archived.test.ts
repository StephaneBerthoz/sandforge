import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MemoryChild } from '../../test/memoryRemovalOrg.js';
import {
  CHILDREN,
  COLLEAGUE,
  FIELDS,
  RewindTestOrg,
  SINCE,
  STAMP_FIELDS,
  T0,
  account,
  baseRecords,
  clock,
  id,
  previewed,
  removeTaken,
  resultOf,
  rewound,
  taken,
  undone,
  writable,
  type Taken,
} from '../../test/rewindTestOrg.js';
import { rewindOrgOf } from './rewindOrg.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A rewind over tasks the org archived since: Salesforce archives a closed
 * task once it is old, within the hour of its creation for one written with
 * its dates. The preview counts it, and a plain query answers it no more: the
 * rewind said it was found neither in the org nor in its recycle bin, out of
 * the user's sight or deleted for good, and left it there.
 */

const task = (n: number): string => id('00T', n);

const WITH_TASKS: Record<string, unknown[]> = {
  ...FIELDS,
  Task: [
    ...STAMP_FIELDS,
    writable('Subject'),
    writable('WhatId', 'reference', { referenceTo: ['Account'] }),
  ],
};

const TASK_CHILDREN: Record<string, MemoryChild[]> = {
  ...CHILDREN,
  Account: [...CHILDREN.Account, { childSObject: 'Task', field: 'WhatId', cascadeDelete: true }],
};

/** The org of `t` through the connection a rewind is given, which answers as Salesforce does. */
function throughItsConnection(org: RewindTestOrg) {
  return rewindOrgOf({
    version: org.version,
    request: (asked: Parameters<RewindTestOrg['request']>[0]) => org.request(asked),
    query: (soql: string, options?: { scanAll?: boolean }) => org.connectionQuery(soql, options),
    queryMore: (url: string) => org.queryMore(url),
    describe: (name: string) => org.describe(name),
    describeGlobal: () => org.describeGlobal(),
    sobject: (name: string) => ({
      update: (records: Array<Record<string, unknown>>) => org.update(name, records),
      create: (records: Array<Record<string, unknown>>) => org.create(name, records),
      destroy: (ids: string[]) => org.destroy(name, ids),
    }),
    soap: {
      getServerTimestamp: async () => ({ timestamp: await org.serverTime() }),
      getUserInfo: async () => ({ userId: await org.userId() }),
    },
  } as never);
}

/** A checkpoint of accounts and tasks, one task held by it. */
function withTasks(): Promise<Taken> {
  return taken(
    (org) => {
      baseRecords(org);
      org.add('Task', { Id: task(1), Subject: 'Call', WhatId: account(1) });
    },
    new RewindTestOrg({ fields: WITH_TASKS, children: TASK_CHILDREN }),
    ['Account', 'Task'],
  );
}

const tasksOf = (org: RewindTestOrg): unknown[] =>
  org.all('Task').map(({ Id, Subject }) => [Id, Subject]);

beforeEach(() => {
  clock.now = T0;
});

afterEach(() => {
  removeTaken();
});

describe('rewindOrg, over tasks the org archived since the checkpoint', () => {
  it('deletes those created since with the others, as its preview counts them, and its undo brings them back', async () => {
    const t = await withTasks();
    clock.now = SINCE;
    for (const n of [2, 3]) {
      t.org.add('Task', {
        Id: task(n),
        Subject: `New ${n}`,
        WhatId: account(1),
        LastModifiedById: COLLEAGUE,
      });
    }
    t.org.archive('Task', task(3));
    const diff = await previewed(t);

    const result = resultOf(
      await rewound(t, diff.previewId, { deps: { org: throughItsConnection(t.org) } }),
    );

    const tasks = diff.objects.find((object) => object.objectApiName === 'Task');
    expect(tasks?.toDelete.createdSince).toBe(2);
    expect(result.deleted).toEqual([
      expect.objectContaining({ objectApiName: 'Task', planned: 2, deleted: 2 }),
    ]);
    expect(result.deleted[0].notVisible ?? 0).toBe(0);
    expect(result.status).toBe('success');
    expect(tasksOf(t.org)).toEqual([[task(1), 'Call']]);

    await undone(t, result.rewindId);

    expect(t.org.all('Task').map((row) => row.Id)).toEqual(
      expect.arrayContaining([task(1), task(2), task(3)]),
    );
  });

  it('gives an archived one changed since its value back, and its undo the value it had', async () => {
    const t = await withTasks();
    clock.now = SINCE;
    t.org.edit('Task', task(1), { Subject: 'Renamed' }, COLLEAGUE);
    t.org.archive('Task', task(1));
    const diff = await previewed(t);

    const result = resultOf(
      await rewound(t, diff.previewId, { deps: { org: throughItsConnection(t.org) } }),
    );

    expect(result.status).toBe('success');
    expect(tasksOf(t.org)).toEqual([[task(1), 'Call']]);

    const undo = await undone(t, result.rewindId);

    expect(undo.status).toBe('success');
    expect(tasksOf(t.org)).toEqual([[task(1), 'Renamed']]);
  });
});
