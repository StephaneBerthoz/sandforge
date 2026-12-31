import { describe, expect, it, vi } from 'vitest';
import { cpuTimer } from '../../test/cpuTime.js';
import {
  LookupsOwedByRun,
  OWED_IDS_PER_STATEMENT,
  owedFell,
  owedLookupsLines,
  owesLookups,
  owedUpdatesOf,
  payOwedLookups,
  withWhatRunAgainDoes,
  type OwedLookupsPayment,
} from './owedLookups.js';
import type { SyncObjectConfig, SyncObjectResult } from '@sandforge/shared';
import { mayHaveBeenWrittenWords } from '../../core/engine/brokenCall.js';
import type { LookupsSet, PendingLookup, SetLookupsOptions } from './DataSync.js';
import type { SyncIdMapStore, SyncOwedLookup } from './SyncIdMap.js';
import { SyncRunLinks } from './syncRowPreparation.js';

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ORGS = { sourceOrgId: 'src-org', targetOrgId: 'tgt-org' };
const PRIMARY = 'Primary_Contact__c';

/** A store that keeps what it is told, every method of one. */
function storeOf() {
  return {
    load: vi.fn(async () => new Map<string, string>()),
    record: vi.fn(async () => undefined),
    linked: vi.fn(async () => new Set<string>()),
    forget: vi.fn(async () => 0),
    owed: vi.fn(async () => new Map()),
    settleOwed: vi.fn(async () => undefined),
  } satisfies SyncIdMapStore;
}

describe('LookupsOwedByRun', () => {
  it('notes the lookups an insert left unset with the pair of their record, in the same call, once', async () => {
    const owing = new LookupsOwedByRun();
    const store = storeOf();
    const owedStore = owing.storeOf(store);
    owing.owe('insert', [
      { id: fakeId('001', 901), field: PRIMARY, parent: fakeId('003', 1) },
      // The same lookup twice is owed once, whatever the case it is named in.
      { id: fakeId('001', 901), field: PRIMARY.toLowerCase(), parent: fakeId('003', 1) },
      { id: fakeId('001', 902), field: PRIMARY, parent: fakeId('003', 2) },
    ]);

    // Named by its fifteen characters, as the pairs may name it.
    await owedStore.record(
      'cfg',
      ORGS,
      'Account',
      [[fakeId('001', 1), fakeId('001', 901).slice(0, 15)]],
      false,
    );
    await owedStore.record('cfg', ORGS, 'Account', [[fakeId('001', 1), fakeId('001', 901)]], false);
    await owedStore.record('cfg', ORGS, 'Account', [[fakeId('001', 3), fakeId('001', 903)]], false);

    expect(store.record.mock.calls).toEqual([
      [
        'cfg',
        ORGS,
        'Account',
        [[fakeId('001', 1), fakeId('001', 901).slice(0, 15)]],
        false,
        [{ target: fakeId('001', 901), field: PRIMARY, parent: fakeId('003', 1) }],
      ],
      ['cfg', ORGS, 'Account', [[fakeId('001', 1), fakeId('001', 901)]], false],
      ['cfg', ORGS, 'Account', [[fakeId('001', 3), fakeId('001', 903)]], false],
    ]);
  });

  it('owes nothing of an upsert or an update, which the next run writes again, nor through a link', async () => {
    const owing = new LookupsOwedByRun();
    const store = storeOf();
    const owedStore = owing.storeOf(store);
    owing.owe('upsert', [{ id: fakeId('001', 901), field: PRIMARY, parent: fakeId('003', 1) }]);
    owing.owe('update', [{ id: fakeId('001', 901), field: PRIMARY, parent: fakeId('003', 1) }]);
    owing.owe('insert', [{ id: fakeId('001', 902), field: PRIMARY, parent: fakeId('003', 2) }]);

    await owedStore.record('cfg', ORGS, 'Account', [[fakeId('001', 1), fakeId('001', 901)]], false);
    await owedStore.record('cfg', ORGS, 'Account', [[fakeId('001', 2), fakeId('001', 902)]], true);

    expect(store.record.mock.calls.map((call) => call.length)).toEqual([5, 5]);
  });

  it('hands every other call to the store it stands for, and nothing for no store', async () => {
    const owing = new LookupsOwedByRun();
    const store = storeOf();
    const owedStore = owing.storeOf(store);

    await owedStore.load('cfg', ORGS);
    await owedStore.linked?.('cfg', ORGS);
    await owedStore.forget?.('cfg', ORGS, [fakeId('001', 901)]);
    await owedStore.owed?.('cfg', ORGS);
    await owedStore.settleOwed?.('cfg', ORGS, 'Account', []);

    expect(store.load).toHaveBeenCalledWith('cfg', ORGS);
    expect(store.linked).toHaveBeenCalledWith('cfg', ORGS);
    expect(store.forget).toHaveBeenCalledWith('cfg', ORGS, [fakeId('001', 901)]);
    expect(store.owed).toHaveBeenCalledWith('cfg', ORGS);
    expect(store.settleOwed).toHaveBeenCalledWith('cfg', ORGS, 'Account', []);
    expect(owing.storeOf(undefined)).toBeUndefined();
    const bare = owing.storeOf({ load: store.load, record: store.record });
    expect(Object.keys(bare).sort()).toEqual(['load', 'record']);
  });
});

/** Account `n`'s copy, owed contact `n`. */
const debtOf = (n: number): SyncOwedLookup => ({
  target: fakeId('001', 900 + n),
  field: PRIMARY,
  parent: fakeId('003', n),
  source: fakeId('001', n),
});

/** The copies of contacts `ns`, and of the accounts owed, as a run holds them. */
function linksOf(
  contacts: readonly number[],
  accounts: readonly number[] = [1, 2, 3],
): SyncRunLinks {
  return new SyncRunLinks(
    new Map([
      ...contacts.map((n) => [fakeId('003', n).slice(0, 15), fakeId('003', 900 + n)] as const),
      ...accounts.map((n) => [fakeId('001', n).slice(0, 15), fakeId('001', 900 + n)] as const),
    ]),
  );
}

/** The rows a read of the accounts' owed lookup returns, each with its value. */
function rowsOf(values: ReadonlyArray<[number, unknown]>): Map<string, Record<string, unknown>> {
  return new Map(
    values.map(([n, value]) => [
      fakeId('001', 900 + n).slice(0, 15),
      { Id: fakeId('001', 900 + n), [PRIMARY]: value },
    ]),
  );
}

describe('owedUpdatesOf', () => {
  it('sets an owed lookup read empty, to the copy of the record it names, and leaves one that holds a value', () => {
    const updates = owedUpdatesOf(
      [debtOf(1), debtOf(2), debtOf(3)],
      rowsOf([
        [1, null],
        [2, ''],
        [3, fakeId('003', 777)],
      ]),
      linksOf([1, 2, 3]),
    );

    expect(updates.toSet).toEqual([
      { id: fakeId('001', 901), field: PRIMARY, parent: fakeId('003', 1) },
      { id: fakeId('001', 902), field: PRIMARY, parent: fakeId('003', 2) },
    ]);
    expect(updates.held).toEqual([debtOf(3)]);
    expect(updates.unread).toEqual([]);
  });

  it('sets nothing of a record the read did not return, nor of a field it did not, nor where the record named has no copy', () => {
    const rows = rowsOf([[3, null]]);
    // Returned without the field: not read, never taken for empty.
    rows.set(fakeId('001', 902).slice(0, 15), { Id: fakeId('001', 902) });

    const updates = owedUpdatesOf([debtOf(1), debtOf(2), debtOf(3)], rows, linksOf([1, 2]));

    expect(updates.toSet).toEqual([]);
    // Not returned by a read that answered: gone, or hidden from the run's user.
    expect(updates.gone).toEqual([debtOf(1)]);
    expect(updates.unread).toEqual([debtOf(2)]);
    expect(updates.parentNotCopied).toEqual([debtOf(3)]);
  });

  it('reads a field the org names in another case, and a record by its fifteen characters', () => {
    const rows = new Map([
      [fakeId('001', 901).slice(0, 15), { Id: fakeId('001', 901), [PRIMARY.toLowerCase()]: null }],
    ]);

    expect(owedUpdatesOf([debtOf(1)], rows, linksOf([1])).toSet).toHaveLength(1);
  });

  it('owes nothing of a record whose source record has another copy now', () => {
    const links = linksOf([1]);
    links.noteWritten(fakeId('001', 1), fakeId('001', 951));

    const updates = owedUpdatesOf([debtOf(1)], rowsOf([[1, null]]), links);

    expect(updates).toEqual({ toSet: [], held: [], gone: [], unread: [], parentNotCopied: [] });
  });
});

describe('payOwedLookups', () => {
  /** A payment of accounts 1 to 3's debts, the target answering each statement with `values`. */
  function paymentOf(
    values: ReadonlyArray<[number, unknown]>,
    over: Partial<OwedLookupsPayment> = {},
  ) {
    const statements: string[] = [];
    const setLookups = vi.fn(
      async (
        _config: unknown,
        pending: readonly PendingLookup[],
        _links: unknown,
        _asRead: boolean,
        _options?: unknown,
      ): Promise<LookupsSet> => ({
        set: { records: pending.length, fields: [PRIMARY] },
        leftOut: [],
        unset: 0,
        cancelled: false,
        unsetLookups: [],
      }),
    );
    const settle = vi.fn(
      async (_name: string, _paid: readonly SyncOwedLookup[], _setByTheRun: boolean) => undefined,
    );
    const payment: OwedLookupsPayment = {
      owed: new Map([['Account', [debtOf(1), debtOf(2), debtOf(3)]]]),
      objects: [{ objectApiName: 'Account', batchSize: 200 }],
      links: linksOf([1, 2, 3]),
      query: async (soql) => {
        statements.push(soql);
        return [...rowsOf(values).values()];
      },
      setLookups,
      settle,
      ...over,
    };
    return { payment, statements, setLookups, settle };
  }

  it('reads the owed fields of the records owed alone, sets the empty ones, and says paid those set and those found set', async () => {
    const { payment, statements, setLookups, settle } = paymentOf([
      [1, null],
      [2, null],
      [3, fakeId('003', 777)],
    ]);

    const paid = await payOwedLookups(payment);

    expect(statements).toEqual([
      `SELECT Id, ${PRIMARY} FROM Account WHERE Id IN ('${fakeId('001', 901)}', '${fakeId('001', 902)}', '${fakeId('001', 903)}')`,
    ]);
    expect(setLookups.mock.calls[0][1]).toEqual([
      { id: fakeId('001', 901), field: PRIMARY, parent: fakeId('003', 1) },
      { id: fakeId('001', 902), field: PRIMARY, parent: fakeId('003', 2) },
    ]);
    // Never as the source holds it: a lookup at a record with no copy stays owed.
    expect(setLookups.mock.calls[0][3]).toBe(false);
    // Those set said paid by the run, whose removal owes them again; the one
    // found set, owed no longer.
    expect(settle.mock.calls).toEqual([
      [
        'Account',
        [
          { target: fakeId('001', 901), field: PRIMARY, parent: fakeId('003', 1) },
          { target: fakeId('001', 902), field: PRIMARY, parent: fakeId('003', 2) },
        ],
        true,
      ],
      ['Account', [debtOf(3)], false],
    ]);
    expect(paid).toEqual([
      { objectApiName: 'Account', set: 2, held: 1, kept: [], fields: [PRIMARY] },
    ]);
  });

  it('sets nothing and says every record kept when the read fails', async () => {
    const { payment, setLookups, settle } = paymentOf([], {
      query: async () => {
        throw new Error('REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.');
      },
    });

    const paid = await payOwedLookups(payment);

    expect(setLookups).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
    expect(paid).toEqual([
      {
        objectApiName: 'Account',
        set: 0,
        held: 0,
        kept: [
          {
            records: 3,
            reason: 'unread',
            refusal: 'REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.',
          },
        ],
        fields: [PRIMARY],
      },
    ]);
  });

  it('reads and sets a slice of one call at a time, and keeps owed the slice whose read fails and those after it', async () => {
    const owed = Array.from({ length: 5 }, (_, n) => debtOf(n + 1));
    const order: string[] = [];
    let statements = 0;
    const { payment, setLookups } = paymentOf([], {
      owed: new Map([['Account', owed]]),
      // Two records a call.
      objects: [{ objectApiName: 'Account', batchSize: 2 }],
      links: linksOf([1, 2, 3, 4, 5], [1, 2, 3, 4, 5]),
      query: async (soql) => {
        statements++;
        order.push(`read ${statements}`);
        if (statements === 2) throw new Error('QUERY_TIMEOUT: too long');
        return [...soql.matchAll(/'([A-Za-z0-9]{18})'/g)].map(([, id]) => ({
          Id: id,
          [PRIMARY]: null,
        }));
      },
    });
    setLookups.mockImplementation(async (_config, pending) => {
      order.push(`write ${pending.length}`);
      return {
        set: { records: pending.length, fields: [PRIMARY] },
        leftOut: [],
        unset: 0,
        cancelled: false,
        unsetLookups: [],
      };
    });

    const paid = await payOwedLookups(payment);

    // Each slice read just before it is written; none read once one failed.
    expect(order).toEqual(['read 1', 'write 2', 'read 2']);
    expect(paid[0]).toMatchObject({
      set: 2,
      kept: [{ records: 3, reason: 'unread', refusal: 'QUERY_TIMEOUT: too long' }],
    });
  });

  it('reads a slice again when a pause was asked while it read, and writes what it read after it', async () => {
    let paused = false;
    let reads = 0;
    const values: Array<[number, unknown]> = [
      [1, null],
      [2, null],
      [3, null],
    ];
    const { payment, setLookups } = paymentOf(values, {
      isPaused: () => paused,
      waitIfPaused: async () => {
        // Resumed: account 3 was given its contact by hand meanwhile.
        if (paused) values[2] = [3, fakeId('003', 777)];
        paused = false;
      },
      query: async () => {
        reads++;
        // Read again without waiting for the resume: failed in finite time.
        if (reads > 5) throw new Error('read again without waiting for the pause to end');
        if (reads === 1) paused = true;
        return [...rowsOf(values).values()];
      },
    });

    const paid = await payOwedLookups(payment);

    expect(reads).toBe(2);
    expect(setLookups.mock.calls[0][1]).toHaveLength(2);
    expect(paid[0]).toMatchObject({ set: 2, held: 1, kept: [] });
  });

  it('owes no longer the lookups of records a read that answered did not return, and says them apart', async () => {
    const { payment, settle } = paymentOf([
      [1, null],
      [3, null],
    ]);

    const paid = await payOwedLookups(payment);

    expect(paid[0]).toEqual({
      objectApiName: 'Account',
      set: 2,
      held: 0,
      gone: 1,
      kept: [],
      fields: [PRIMARY],
    });
    expect(settle.mock.calls[1]).toEqual(['Account', [debtOf(2)], false]);
  });

  it('reads and sets nothing once stopped, before the read or once it is read', async () => {
    const stop = new AbortController();
    stop.abort();
    const before = paymentOf([[1, null]], { signal: stop.signal });
    expect(await payOwedLookups(before.payment)).toEqual([
      expect.objectContaining({ set: 0, kept: [{ records: 3, reason: 'notReached' }] }),
    ]);
    expect(before.statements).toEqual([]);

    const during = new AbortController();
    const after = paymentOf([[1, null]], { signal: during.signal });
    const query = after.payment.query!;
    after.payment.query = async (soql) => {
      const rows = await query(soql);
      during.abort();
      return rows;
    };
    expect(await payOwedLookups(after.payment)).toEqual([
      expect.objectContaining({ set: 0, kept: [{ records: 3, reason: 'notReached' }] }),
    ]);
    expect(after.setLookups).not.toHaveBeenCalled();
  });

  it('says kept what the target refused to set, and why, and what could not be said paid', async () => {
    const { payment } = paymentOf(
      [
        [1, null],
        [2, null],
        [3, null],
      ],
      {
        links: linksOf([1, 2]),
        setLookups: async (_config, pending) => ({
          set: { records: 1, fields: [PRIMARY] },
          leftOut: [{ records: 1, fields: [PRIMARY], reason: 'notSet', refusal: 'locked' }],
          unset: 1,
          cancelled: false,
          unsetLookups: [pending[1]],
        }),
        settle: async () => {
          throw new Error('EACCES: permission denied');
        },
      },
    );

    expect(await payOwedLookups(payment)).toEqual([
      {
        objectApiName: 'Account',
        set: 1,
        held: 0,
        kept: [
          { records: 1, reason: 'parentNotCopied' },
          { records: 1, reason: 'notSet', refusal: 'locked' },
        ],
        fields: [PRIMARY],
        unsettled: 'EACCES: permission denied',
      },
    ]);
  });

  it('says apart a slice the target’s automation refused for a limit, and a stop of the writer', async () => {
    const limit =
      'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: AccountTrigger: execution of AfterUpdate caused by: ' +
      'System.LimitException: Too many SOQL queries: 101';
    const refused = paymentOf(
      [
        [1, null],
        [2, null],
        [3, null],
      ],
      {
        setLookups: async (_config, pending) => ({
          leftOut: [{ records: 3, fields: [PRIMARY], reason: 'notSet', refusal: limit }],
          unset: 3,
          cancelled: false,
          unsetLookups: [...pending],
        }),
      },
    );
    const [limited] = await payOwedLookups(refused.payment);
    expect(limited.kept).toEqual([{ records: 3, reason: 'limit', refusal: limit }]);
    expect(limited.stopped).toBeUndefined();
    expect(owedFell(limited)).toBe(true);

    const cut = paymentOf([[1, null]], {
      setLookups: async (_config, pending) => ({
        leftOut: [{ records: 3, fields: [PRIMARY], reason: 'notReached' }],
        unset: 3,
        cancelled: true,
        unsetLookups: [...pending],
      }),
    });
    const [stopped] = await payOwedLookups(cut.payment);
    expect(stopped).toMatchObject({ stopped: true, kept: [{ records: 3, reason: 'notReached' }] });
  });

  it('asks the update to send each row once, and to take a record named in the recycle bin as gone', async () => {
    const { payment, setLookups } = paymentOf([[1, null]]);

    await payOwedLookups(payment);

    expect(setLookups.mock.calls[0][4]).toEqual({
      sendOnce: true,
      owed: true,
      leaves: expect.any(Function),
    });
  });

  it('leaves a lookup someone set once its slice was read, and owes it no longer', async () => {
    const SECOND = 'Second_Contact__c';
    const owed = [debtOf(1), { ...debtOf(1), field: SECOND }, debtOf(2)];
    const { payment, setLookups, settle } = paymentOf([], {
      owed: new Map([['Account', owed]]),
      links: linksOf([1, 2]),
      query: async () =>
        [1, 2].map((n) => ({ Id: debtOf(n).target, [PRIMARY]: null, [SECOND]: null })),
    });
    // As the update reads its records right before its call: one field of the
    // first record, and the only one of the second, set by hand meanwhile.
    setLookups.mockImplementation(async (_config, pending, _links, _asRead, options) => {
      const { leaves } = options as SetLookupsOptions;
      const left = [1, 2].flatMap((n) => {
        const { target: Id } = debtOf(n);
        const row = { Id, [PRIMARY]: 'x', ...(n === 1 ? { [SECOND]: 'x' } : {}) };
        const held = { Id, primary_contact__c: fakeId('003', 777), [SECOND]: null };
        return [...(leaves?.(row, held) ?? [])].map((field) => `${Id}|${field}`);
      });
      const unsetLookups = pending.filter(({ id, field }) => left.includes(`${id}|${field}`));
      return { leftOut: [], unset: 0, cancelled: false, unsetLookups };
    });

    const paid = await payOwedLookups(payment);

    expect(settle.mock.calls).toEqual([
      ['Account', [{ target: owed[1].target, field: SECOND, parent: owed[1].parent }], true],
      ['Account', [owed[0], owed[2]], false],
    ]);
    expect(paid[0]).toMatchObject({ set: 1, held: 2, kept: [] });
  });

  it('pays nothing of an object the run did not write, and reads nothing without a way to', async () => {
    const elsewhere = paymentOf([[1, null]], {
      objects: [{ objectApiName: 'Contact', batchSize: 200 }],
    });
    expect(await payOwedLookups(elsewhere.payment)).toEqual([]);
    expect(elsewhere.statements).toEqual([]);

    const unread = paymentOf([[1, null]]);
    delete unread.payment.query;
    expect((await payOwedLookups(unread.payment))[0].kept).toEqual([
      { records: 3, reason: 'unread', refusal: 'the target cannot be read by this run' },
    ]);
  });

  it('pays a hundred thousand records owed in statements of a few hundred, in linear time', async () => {
    const count = 100_000;
    const owed = Array.from({ length: count }, (_, n) => ({
      target: fakeId('001', 200_000 + n),
      field: PRIMARY,
      parent: fakeId('003', n),
      source: fakeId('001', n),
    }));
    const links = new SyncRunLinks(
      new Map([
        ...owed.map(({ parent }, n) => [parent.slice(0, 15), fakeId('003', 300_000 + n)] as const),
        ...owed.map(({ source, target }) => [source.slice(0, 15), target] as const),
      ]),
    );
    let statements = 0;
    const worked = cpuTimer();
    const { payment, setLookups, settle } = paymentOf([], {
      owed: new Map([['Account', owed]]),
      links,
      query: async (soql) => {
        statements++;
        return [...soql.matchAll(/'([A-Za-z0-9]{18})'/g)].map(([, id]) => ({
          Id: id,
          [PRIMARY]: null,
        }));
      },
    });

    const paid = await payOwedLookups(payment);

    expect(statements).toBe(count / OWED_IDS_PER_STATEMENT);
    expect(setLookups).toHaveBeenCalledTimes(count / OWED_IDS_PER_STATEMENT);
    expect(setLookups.mock.calls.reduce((sum, call) => sum + call[1].length, 0)).toBe(count);
    expect(settle.mock.calls.reduce((sum, call) => sum + call[1].length, 0)).toBe(count);
    expect(paid[0]).toMatchObject({ set: count, held: 0, kept: [] });
    expect(worked()).toBeLessThan(10_000);
  });
});

describe('owedLookupsLines', () => {
  const owed = {
    set: 2,
    held: 1,
    kept: [
      { records: 1, reason: 'parentNotCopied' as const },
      { records: 3, reason: 'unread' as const, refusal: 'INVALID_FIELD: no such column' },
      {
        records: 1,
        reason: 'notSet' as const,
        refusal: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: locked',
      },
      { records: 4, reason: 'notReached' as const },
    ],
    fields: [PRIMARY],
  };

  it('says what a run did with the lookups owed, each reason it kept some with its way out', () => {
    expect(owedLookupsLines(owed)).toEqual([
      `2 record(s) an earlier run of this configuration left without ${PRIMARY}: set now.`,
      `1 record(s) an earlier run of this configuration left without ${PRIMARY} held a value by now: left as it was.`,
      `1 record(s) an earlier run of this configuration left without ${PRIMARY} still lack it: the record it names has no copy in the target yet: a run that copies it sets it, or set it by hand and the next run leaves it as it is.`,
      `3 record(s) an earlier run of this configuration left without ${PRIMARY} still lack it: it could not be read in the target (INVALID_FIELD: no such column), so nothing was set; it stays owed until a run can read it.`,
      `1 record(s) an earlier run of this configuration left without ${PRIMARY} still lack it: the target refused setting it (FIELD_CUSTOM_VALIDATION_EXCEPTION: locked); the next run tries again.`,
      `4 record(s) an earlier run of this configuration left without ${PRIMARY} still lack it: the run was stopped before setting it; the next run sets it.`,
    ]);
  });

  it('says apart a lookup at a copy gone from the target, with its ways out, and counts the run not short for it', () => {
    const gone = {
      set: 0,
      held: 0,
      kept: [{ records: 1, reason: 'notInTarget' as const }],
      fields: [PRIMARY],
    };

    expect(owedLookupsLines(gone)).toEqual([
      `1 record(s) an earlier run of this configuration left without ${PRIMARY} still lack it: the target refused it: the copy of the record it names is no longer there; a run that copies that record again sets it, or set it by hand and the next run leaves it as it is.`,
    ]);
    expect(owedFell(gone)).toBe(false);
  });

  it('names the way out of a slice refused for a limit: a smaller batch size', () => {
    expect(
      owedLookupsLines({
        set: 0,
        held: 0,
        kept: [
          { records: 2, reason: 'limit', refusal: 'System.LimitException: Too many SOQL queries' },
        ],
        fields: [PRIMARY],
      }),
    ).toEqual([
      `2 record(s) an earlier run of this configuration left without ${PRIMARY} still lack it: the target's automation refused the update for one of its limits (System.LimitException: Too many SOQL queries); lower the object's batch size, and the next run sets it a smaller call at a time.`,
    ]);
  });

  it('says apart the records gone from the target, owed no longer', () => {
    expect(owedLookupsLines({ set: 0, held: 0, gone: 2, kept: [], fields: [PRIMARY] })).toEqual([
      `2 record(s) an earlier run of this configuration left without ${PRIMARY} were no longer in the target, or hidden from the user the run writes as: owed it no longer.`,
    ]);
  });

  it('says it as a run would do it, for a simulation, and nothing when none was owed', () => {
    expect(owedLookupsLines({ set: 1, held: 1, kept: [], fields: [PRIMARY] }, true)).toEqual([
      `1 record(s) an earlier run of this configuration left without ${PRIMARY}: a run would set it.`,
      `1 record(s) an earlier run of this configuration left without ${PRIMARY} hold a value by now: a run leaves it as it is.`,
    ]);
    expect(owedLookupsLines(undefined)).toEqual([]);
  });

  it('counts a run short of what it owed when it could not read or set a lookup, not when its record named has no copy', () => {
    expect(owedFell(owed)).toBe(true);
    expect(owedFell({ ...owed, kept: [{ records: 1, reason: 'notSet' }] })).toBe(true);
    expect(owedFell({ ...owed, kept: [{ records: 1, reason: 'parentNotCopied' }] })).toBe(false);
    expect(owedFell({ ...owed, kept: [{ records: 1, reason: 'notReached' }] })).toBe(false);
    expect(owedFell(undefined)).toBe(false);
  });
});

describe('owesLookups', () => {
  const config = {
    id: 'cfg',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    objects: [{ objectApiName: 'Account' }, { objectApiName: 'Case' }] as SyncObjectConfig[],
  };
  const load = async (): Promise<Map<string, string>> => new Map();
  const persons = vi.fn(async () => true);

  it('says a configuration owes lookups between its orgs when its store keeps one, and not otherwise', async () => {
    const owing = { load, owed: vi.fn(async () => new Map([['Account', [debtOf(1)]]])) };

    expect(await owesLookups(owing, config, persons)).toBe(true);
    expect(owing.owed).toHaveBeenCalledWith('cfg', {
      sourceOrgId: 'src-org',
      targetOrgId: 'tgt-org',
    });
    expect(await owesLookups({ load, owed: async () => new Map() }, config, persons)).toBe(false);
    expect(await owesLookups({ load }, config, persons)).toBe(false);
    expect(await owesLookups(undefined, config, persons)).toBe(false);
    expect(persons).not.toHaveBeenCalled();
  });

  it('answers yes when the store cannot be read: what the run writes over is kept', async () => {
    const unreadable = {
      load,
      owed: async (): Promise<Map<string, SyncOwedLookup[]>> => {
        throw new Error('EACCES: permission denied');
      },
    };

    expect(await owesLookups(unreadable, config, persons)).toBe(true);
  });

  it('answers yes of a target with person accounts, until its earlier records were looked at', async () => {
    const store = (
      looked: string[],
      pairs = new Map([['500000000000001', '500000000000009']]),
    ) => ({
      load: async () => pairs,
      owed: async () => new Map<string, SyncOwedLookup[]>(),
      personsLooked: async () => new Set(looked),
    });

    expect(await owesLookups(store(['account']), config, async () => true)).toBe(true);
    expect(await owesLookups(store(['account']), config, async () => false)).toBe(false);
    expect(await owesLookups(store(['account', 'case']), config, async () => true)).toBe(false);
    expect(await owesLookups(store([], new Map()), config, async () => true)).toBe(false);
  });
});

describe('withWhatRunAgainDoes', () => {
  const objectOf = (
    objectApiName: string,
    operation: SyncObjectResult['operation'],
    over: Partial<SyncObjectResult> = {},
  ): SyncObjectResult => ({
    objectApiName,
    operation,
    processed: 1,
    success: 1,
    failed: 0,
    skipped: 0,
    conflictCount: 0,
    errors: [],
    ...over,
  });
  const left = {
    lookupsLeftOut: [{ records: 1, fields: [PRIMARY], reason: 'notReached' as const }],
  };
  const broke = { errors: [mayHaveBeenWrittenWords('socket hang up')] };
  const saidOf = (results: SyncObjectResult[], keptPairs: boolean, unreadJobs?: string[]) =>
    withWhatRunAgainDoes(results, keptPairs, undefined, unreadJobs)[0].lookupsLeftOut?.[0].runAgain;

  it('sets them, once the pairs are kept or for an update, and copies them again otherwise', () => {
    expect(saidOf([objectOf('Account', 'insert', left)], true)).toBe('sets');
    expect(saidOf([objectOf('Account', 'update', left)], false)).toBe('sets');
    expect(saidOf([objectOf('Account', 'insert', left)], false)).toBe('copiesAgain');
  });

  it('sets them once the insert no answer came for is settled, which refuses the next run of a configuration', () => {
    const account = objectOf('Account', 'insert', left);
    expect(saidOf([account, objectOf('Contact', 'insert', broke)], true)).toBe('setsOnceSettled');
    // An upsert finds the records it wrote, and no run is refused for it.
    expect(saidOf([account, objectOf('Contact', 'upsert', broke)], true)).toBe('sets');
    // A run no configuration keeps is refused for no earlier one.
    expect(saidOf([account, objectOf('Contact', 'insert', broke)], false)).toBe('copiesAgain');
  });

  it('sets them once the Bulk API job the run could not read back is settled, for the same reason', () => {
    const failed = { errors: ['read ECONNRESET'] };
    const results = [
      objectOf('Account', 'insert', left),
      objectOf('Contact', 'insert', failed),
      objectOf('Lead', 'upsert', failed),
    ];
    expect(saidOf(results, true, ['Contact'])).toBe('setsOnceSettled');
    expect(saidOf(results, true, ['Lead'])).toBe('sets');
  });

  describe('of the records a stop left before they went again', () => {
    const refusal = 'INVALID_CROSS_REFERENCE_KEY: invalid cross reference id';
    const stopped = { success: 0, failed: 1, notSentAgain: { records: 1, refusal } };
    const againOf = (
      results: SyncObjectResult[],
      keptPairs: boolean,
      createdOfNoRow?: ReadonlyMap<string, number>,
    ) => withWhatRunAgainDoes(results, keptPairs, createdOfNoRow)[0].notSentAgain;

    it('writes them, for a configuration that keeps its pairs, an update or an upsert', () => {
      const wrote = objectOf('Account', 'insert');
      expect(againOf([objectOf('Contact', 'insert', stopped), wrote], true)).toEqual({
        records: 1,
        refusal,
        runAgain: 'sets',
      });
      for (const operation of ['update', 'upsert'] as const) {
        const those = objectOf('Contact', operation, { ...stopped, success: 1 });
        expect(againOf([those, objectOf('Account', operation)], false)?.runAgain).toBe('sets');
      }
    });

    it('writes them once the insert no answer came for is settled', () => {
      const results = [
        objectOf('Contact', 'insert', stopped),
        objectOf('Account', 'insert', broke),
      ];
      expect(againOf(results, true)?.runAgain).toBe('setsOnceSettled');
    });

    it('copies again what the run created, whichever object holds them, with no pair kept', () => {
      const inserted = objectOf('Account', 'insert');
      expect(
        againOf([objectOf('Contact', 'insert', { ...stopped, success: 1 })], false)?.runAgain,
      ).toBe('copiesAgain');
      expect(againOf([objectOf('Contact', 'update', stopped), inserted], false)?.runAgain).toBe(
        'copiesAgain',
      );
      // No answer came for it: the target may hold those records.
      const lost = objectOf('Account', 'insert', { ...broke, success: 0, failed: 1 });
      expect(againOf([objectOf('Contact', 'insert', stopped), lost], false)?.runAgain).toBe(
        'copiesAgain',
      );
    });

    it('copies again what a job created and no row was matched to, whose pair nothing keeps', () => {
      const results = [objectOf('Contact', 'insert', stopped)];
      expect(againOf(results, true, new Map([['Account', 1]]))?.runAgain).toBe('copiesAgain');
      expect(againOf(results, true, new Map())?.runAgain).toBe('sets');
    });

    it('copies nothing twice where the run created nothing', () => {
      expect(againOf([objectOf('Contact', 'insert', stopped)], false)?.runAgain).toBe('sets');
    });

    it('waits for the Bulk API job the run could not read back, or copies its records again with no pair kept', () => {
      const results = [
        objectOf('Contact', 'insert', { ...stopped, success: 0 }),
        objectOf('Account', 'insert', { success: 0, failed: 1, errors: ['read ECONNRESET'] }),
      ];
      const again = (keptPairs: boolean, unreadJobs: string[]) =>
        withWhatRunAgainDoes(results, keptPairs, undefined, unreadJobs)[0].notSentAgain?.runAgain;
      expect(again(true, ['Account'])).toBe('setsOnceSettled');
      expect(again(false, ['Account'])).toBe('copiesAgain');
      expect(again(false, [])).toBe('sets');
    });
  });
});
