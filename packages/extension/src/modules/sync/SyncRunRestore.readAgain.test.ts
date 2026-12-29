import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { monotonicNow } from '../../core/common/monotonic.js';
import { MEMORY_ORG_USER } from '../../test/memoryRemovalOrg.js';
import { MemoryRestoreOrg } from '../../test/memoryRestoreOrg.js';
import { restoreOverwrites, type BackupReader, type SyncRestoreOutcome } from './SyncRunRestore.js';

/*
 * A restore told to read its records' dates again before each call
 * (`readAgainBut`): what someone changes between its read of a record and its
 * write stays theirs, whichever call the record goes in — the first, the one
 * that sends it again without a field the org refused, or those that send its
 * lookups one at a time. Changed after that last read, with the call on its
 * way, it stays theirs too: the call carries a date the org holds it to.
 */

const COLLEAGUE = '005000000000002AAA';
const T0 = Date.parse('2026-10-22T14:00:00.000Z');
const accountId = (n: number): string => `001${String(n).padStart(12, '0')}AAA`;
const contactId = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;

// This machine's clock reads as the org's does, whatever day the tests run.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: T0 + 60_000, shouldAdvanceTime: true });
});

afterEach(() => {
  vi.useRealTimers();
});

/** An org on a clock a second later at each update, `then` run before the `nth` of them is made. */
function orgWhere(): {
  org: MemoryRestoreOrg;
  before: Map<number, () => void>;
} {
  let now = T0;
  const org = new MemoryRestoreOrg({}, { now: () => now });
  const before = new Map<number, () => void>();
  const update = org.update.bind(org);
  org.update = (objectApiName, records, condition) => {
    now += 1_000;
    before.get(org.updates.length + 1)?.();
    return update(objectApiName, records, condition);
  };
  return { org, before };
}

/**
 * An org whose clock goes on with the time that passes, the waits of a restore
 * included, and what a test has happen there: before its `nth` update is made,
 * and once the `nth` read of the records right before their write is answered.
 */
function orgOnTime(): {
  org: MemoryRestoreOrg;
  before: Map<number, () => void>;
  afterRead: Map<number, () => void>;
  /** Those reads, in order. */
  readsAgain: string[];
} {
  const began = monotonicNow();
  const org = new MemoryRestoreOrg({}, { now: () => T0 + 60_000 + (monotonicNow() - began) });
  const before = new Map<number, () => void>();
  const afterRead = new Map<number, () => void>();
  const readsAgain: string[] = [];
  const update = org.update.bind(org);
  org.update = (objectApiName, records, condition) => {
    before.get(org.updates.length + 1)?.();
    return update(objectApiName, records, condition);
  };
  const query = org.query.bind(org);
  org.query = async (soql, options) => {
    const answer = await query(soql, options);
    if (soql.startsWith('SELECT Id, LastModifiedDate, LastModifiedById FROM')) {
      readsAgain.push(soql);
      afterRead.get(readsAgain.length)?.();
    }
    return answer;
  };
  return { org, before, afterRead, readsAgain };
}

function restored(
  org: MemoryRestoreOrg,
  objectApiName: string,
  held: Array<Record<string, unknown> & { Id: string }>,
  extra: Partial<Parameters<typeof restoreOverwrites>[0]> = {},
): Promise<SyncRestoreOutcome> {
  const backups: BackupReader = {
    batches: async (_operationId, _object, size) => ({
      async *[Symbol.asyncIterator]() {
        for (let at = 0; at < held.length; at += size) yield held.slice(at, at + size);
      },
    }),
  };
  return restoreOverwrites({
    org,
    plan: [{ objectApiName, backup: 'snapshot-1', ids: held.map(({ Id }) => Id) }],
    backups,
    changedAfter: new Date(T0 + 1_000).toISOString(),
    includeChanged: false,
    readAgainBut: [MEMORY_ORG_USER],
    ...extra,
  });
}

const valueOf = (org: MemoryRestoreOrg, object: string, id: string, field: string): unknown =>
  org.all(object).find((row) => row.Id === id)?.[field];

describe('restoreOverwrites, reading again before each call', () => {
  it('leaves a record changed as the call before went, keeps nothing of it, and gives the others back', async () => {
    const { org, before } = orgWhere();
    const ids = Array.from({ length: 201 }, (_, n) => accountId(n + 1));
    for (const Id of ids) org.add('Account', { Id, Name: 'Changed since' });
    before.set(1, () => org.edit('Account', ids[200], { Name: 'Theirs' }, COLLEAGUE));
    const kept: unknown[] = [];

    const outcome = await restored(
      org,
      'Account',
      ids.map((Id) => ({ Id, Name: 'From before' })),
      { keep: async (_object, records) => void kept.push(...records.map(({ Id }) => Id)) },
    );

    expect(valueOf(org, 'Account', ids[200], 'Name')).toBe('Theirs');
    expect(outcome.objects).toEqual([
      expect.objectContaining({ planned: 201, restored: 200, keptChanged: 1, refused: 0 }),
    ]);
    expect(outcome.left).toEqual([ids[200]]);
    expect(kept).not.toContain(ids[200]);
    expect(org.updates).toHaveLength(1);
  });

  it('leaves it too when who it writes as is not known, the calls held to the first read alone', async () => {
    const { org, before } = orgWhere();
    const ids = Array.from({ length: 201 }, (_, n) => accountId(n + 1));
    for (const Id of ids) org.add('Account', { Id, Name: 'Changed since' });
    before.set(1, () => org.edit('Account', ids[200], { Name: 'Theirs' }, COLLEAGUE));

    const held = ids.map((Id) => ({ Id, Name: 'From before' }));
    const { objects } = await restored(org, 'Account', held, { readAgainBut: undefined });

    expect(objects).toEqual([expect.objectContaining({ restored: 200, keptChanged: 1 })]);
    expect(valueOf(org, 'Account', ids[200], 'Name')).toBe('Theirs');
  });

  it('writes over it when told to take what was changed since', async () => {
    const { org, before } = orgWhere();
    org.add('Account', { Id: accountId(1), Name: 'Changed since' });
    before.set(1, () => org.edit('Account', accountId(1), { Name: 'Theirs' }, COLLEAGUE));

    const held = [{ Id: accountId(1), Name: 'From before' }];
    const { objects } = await restored(org, 'Account', held, { includeChanged: true });

    expect(objects).toEqual([expect.objectContaining({ restored: 1, keptChanged: 0 })]);
    expect(valueOf(org, 'Account', accountId(1), 'Name')).toBe('From before');
  });

  it('leaves one changed before it is sent again without a field the org refused', async () => {
    const { org, before } = orgWhere();
    org.add('Account', { Id: accountId(1), Name: 'Changed since', Rating: 'Cold' });
    org.refuseValue.set('Rating', {
      value: 'Hot',
      statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
      message: 'bad value for restricted picklist field: Hot',
    });
    before.set(1, () => org.edit('Account', accountId(1), { Name: 'Theirs' }, COLLEAGUE));

    const { objects, left } = await restored(org, 'Account', [
      { Id: accountId(1), Name: 'From before', Rating: 'Hot' },
    ]);

    expect(valueOf(org, 'Account', accountId(1), 'Name')).toBe('Theirs');
    expect(objects).toEqual([
      expect.objectContaining({ planned: 1, restored: 0, keptChanged: 1, refused: 0 }),
    ]);
    expect(left).toEqual([accountId(1)]);
    expect(org.updates).toHaveLength(1);
  });

  it('leaves one changed while its lookups are sent one at a time, and counts it once', async () => {
    const { org, before } = orgWhere();
    // Of its two lookups, one names an account in the recycle bin: refused
    // naming no field, each is then sent alone.
    for (const n of [1, 2, 3]) org.add('Account', { Id: accountId(n), Name: `Account ${n}` });
    org.trash('Account', accountId(1), MEMORY_ORG_USER);
    org.add('Contact', { Id: contactId(1), LastName: 'One', AccountId: null, Backup__c: null });
    before.set(2, () => org.edit('Contact', contactId(1), { Backup__c: accountId(3) }, COLLEAGUE));

    const { objects, left } = await restored(org, 'Contact', [
      { Id: contactId(1), AccountId: accountId(1), Backup__c: accountId(2) },
    ]);

    expect(valueOf(org, 'Contact', contactId(1), 'Backup__c')).toBe(accountId(3));
    expect(objects).toEqual([
      expect.objectContaining({ planned: 1, restored: 0, keptChanged: 1, refused: 0 }),
    ]);
    expect(left).toEqual([contactId(1)]);
    expect(org.updates).toHaveLength(2);
  });

  it('stops before the call when it is stopped as it reads again', async () => {
    const { org } = orgWhere();
    org.add('Account', { Id: accountId(1), Name: 'Changed since' });
    const controller = new AbortController();
    const query = org.query.bind(org);
    org.query = async (soql, options) => {
      const answer = await query(soql, options);
      if (soql.startsWith('SELECT Id, LastModifiedDate, LastModifiedById FROM')) controller.abort();
      return answer;
    };

    const { objects, left, cancelled, wrote } = await restored(
      org,
      'Account',
      [{ Id: accountId(1), Name: 'From before' }],
      { signal: controller.signal },
    );

    expect({ cancelled, wrote }).toEqual({ cancelled: true, wrote: false });
    expect(objects).toEqual([expect.objectContaining({ restored: 0, notReached: 1 })]);
    expect(left).toEqual([accountId(1)]);
    expect(org.updates).toEqual([]);
  });
});

describe('restoreOverwrites, someone changing a record as its call is on its way', () => {
  const LONG_AGO = '2026-10-01T09:00:00.000Z';
  const held = [1, 2].map((n) => ({ Id: accountId(n), Name: 'From before' }));

  /** Two accounts changed long ago, `change` made to the second once read again, as the call goes. */
  function changedOnItsWay(
    change: (org: MemoryRestoreOrg) => void,
  ): Pick<ReturnType<typeof orgOnTime>, 'org' | 'readsAgain'> {
    const { org, before, readsAgain } = orgOnTime();
    for (const { Id } of held) org.add('Account', { Id, Name: 'By the run' }, LONG_AGO);
    before.set(1, () => change(org));
    return { org, readsAgain };
  }

  it('leaves the record a colleague changed between its last read and its write, named with who, and gives the other back', async () => {
    const { org, readsAgain } = changedOnItsWay((at) =>
      at.edit('Account', accountId(2), { Name: 'Theirs' }, COLLEAGUE),
    );
    const kept: unknown[] = [];

    const { objects, left } = await restored(org, 'Account', held, {
      onKept: (id, last) => kept.push([id, last.by]),
    });

    expect(valueOf(org, 'Account', accountId(2), 'Name')).toBe('Theirs');
    expect(valueOf(org, 'Account', accountId(1), 'Name')).toBe('From before');
    expect(objects).toEqual([
      expect.objectContaining({ planned: 2, restored: 1, keptChanged: 1, refused: 0, reasons: [] }),
    ]);
    expect(left).toEqual([accountId(2)]);
    expect(kept).toEqual([[accountId(2), COLLEAGUE]]);
    // One read more than a call none of whose records changed costs, and no other update.
    expect(readsAgain).toHaveLength(2);
    expect(org.updates).toHaveLength(1);
  });

  it('leaves one changed in the very second its record was last changed in, as the read found it', async () => {
    const { org, afterRead } = orgOnTime();
    // Dated by the org a moment ago by the restore's own user: a roll-up of
    // the call before, say. The colleague's change bears the same date.
    org.add('Account', { Id: accountId(1), Name: 'By the run' }, LONG_AGO);
    org.edit('Account', accountId(1), { Name: 'By the run' }, MEMORY_ORG_USER);
    const dated = valueOf(org, 'Account', accountId(1), 'LastModifiedDate');
    afterRead.set(1, () => org.edit('Account', accountId(1), { Name: 'Theirs' }, COLLEAGUE));

    const { objects } = await restored(org, 'Account', held.slice(0, 1), {
      ownWriters: [MEMORY_ORG_USER],
    });

    expect(valueOf(org, 'Account', accountId(1), 'LastModifiedDate')).toBe(dated);
    expect(valueOf(org, 'Account', accountId(1), 'Name')).toBe('Theirs');
    expect(objects).toEqual([expect.objectContaining({ restored: 0, keptChanged: 1 })]);
  });

  it('gives back the record its own automation changed meanwhile, written again with a later date, kept once', async () => {
    const { org } = changedOnItsWay((at) =>
      at.edit('Account', accountId(2), { Rating: 'Rolled up' }, MEMORY_ORG_USER),
    );
    const keeps: number[] = [];

    const { objects, left } = await restored(org, 'Account', held, {
      keep: async (_object, records) => void keeps.push(records.length),
    });

    expect(valueOf(org, 'Account', accountId(2), 'Name')).toBe('From before');
    expect(objects).toEqual([
      expect.objectContaining({ planned: 2, restored: 2, keptChanged: 0, refused: 0 }),
    ]);
    expect(left).toEqual([]);
    expect(org.updates.map(({ records }) => records.map(({ Id }) => Id))).toEqual([
      [accountId(1), accountId(2)],
      [accountId(2)],
    ]);
    expect(keeps).toEqual([2]);
  });

  it('leaves one its own automation changes again each time, and says so with a way out', async () => {
    const { org, before } = orgOnTime();
    org.add('Account', { Id: accountId(1), Name: 'By the run' }, LONG_AGO);
    for (const call of [1, 2, 3, 4]) {
      before.set(call, () =>
        org.edit('Account', accountId(1), { Rating: `Rolled up ${call}` }, MEMORY_ORG_USER),
      );
    }

    const { objects, left } = await restored(org, 'Account', held.slice(0, 1));

    expect(valueOf(org, 'Account', accountId(1), 'Name')).toBe('By the run');
    expect(objects).toEqual([
      expect.objectContaining({
        restored: 0,
        refused: 1,
        reasons: [
          expect.stringMatching(
            /^The org's own automation changed it again each time.*ENTITY_FAILED_IFLASTMODIFIED_ON_UPDATE.*Run it again/,
          ),
        ],
      }),
    ]);
    expect(left).toEqual([accountId(1)]);
    expect(org.updates).toHaveLength(4);
  });

  it('costs a call none of whose records changed nothing more: one read again, one update, the clock asked once', async () => {
    const { org, readsAgain } = orgOnTime();
    const ids = Array.from({ length: 401 }, (_, n) => accountId(n + 1));
    for (const Id of ids) org.add('Account', { Id, Name: 'By the run' }, LONG_AGO);

    const { objects } = await restored(
      org,
      'Account',
      ids.map((Id) => ({ Id, Name: 'From before' })),
    );

    expect(objects).toEqual([expect.objectContaining({ restored: 401 })]);
    expect(org.updates).toHaveLength(3);
    expect(readsAgain).toHaveLength(3);
    expect(org.soapCalls).toBe(1);
  });

  it('counts as not reached what was refused as changed when it is stopped before it is read again', async () => {
    const controller = new AbortController();
    const { org } = changedOnItsWay((at) => {
      at.edit('Account', accountId(2), { Rating: 'Rolled up' }, MEMORY_ORG_USER);
      controller.abort();
    });

    const outcome = await restored(org, 'Account', held, { signal: controller.signal });

    expect(outcome.cancelled).toBe(true);
    expect(outcome.objects).toEqual([
      expect.objectContaining({ restored: 1, notReached: 1, keptChanged: 0, refused: 0 }),
    ]);
    expect(outcome.left).toEqual([accountId(2)]);
  });
});
