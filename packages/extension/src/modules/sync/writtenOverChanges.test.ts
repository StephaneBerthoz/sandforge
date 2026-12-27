/**
 * Whose the last change of a record a run wrote over was: read from what the
 * org answers of `LastModifiedById` and of its users, and counted once over
 * everything the run wrote.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ForgeRemovalSpan } from '@sandforge/shared';
import { createdAlone } from '../forge/changedWhileWriting';
import {
  changesOfOverwritten,
  WrittenOverChanges,
  type WrittenOverRun,
} from './writtenOverChanges';

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const RUN = id('005', 1);
const COLLEAGUE = id('005', 77);
const INTEGRATION = id('005', 66);
const PROCESS = id('005', 99);
const ACCOUNTS = Array.from({ length: 24 }, (_, n) => id('001', n + 1));

const START = Date.parse('2026-10-22T14:00:00.000Z');
const at = (second: number): string => new Date(START + second * 1000).toISOString();

type Row = { Id: string; LastModifiedDate: string; LastModifiedById?: string };

/** An org whose accounts `by` last modified, that names the kind of its users, and counts what it is asked. */
function orgOf(by: (id: string) => string, unreadable = false) {
  const rows = new Map<string, Row>(
    ACCOUNTS.map((Id) => [Id, { Id, LastModifiedDate: at(30), LastModifiedById: by(Id) }]),
  );
  const query = vi.fn(async (soql: string) => {
    const named = [...soql.matchAll(/'([A-Za-z0-9]{15,18})'/g)].map((match) => match[1]);
    if (/FROM User/.test(soql)) {
      const records = named.map((Id) => ({
        Id: id('005', Number(Id.slice(3, 15))),
        UserType: Id.startsWith(PROCESS.slice(0, 15)) ? 'AutomatedProcess' : 'Standard',
      }));
      return { records, totalSize: records.length, done: true };
    }
    if (unreadable) throw new Error('UNKNOWN_EXCEPTION: An unexpected error occurred');
    const records = named.flatMap((key) =>
      [...rows.values()].filter((row) => row.Id.startsWith(key.slice(0, 15))),
    );
    return { records, totalSize: records.length, done: true };
  });
  return {
    query: query as never,
    rows: [...rows.values()],
    asked: (from: string) => query.mock.calls.filter(([soql]) => soql.includes(`FROM ${from}`)),
  };
}

const runOf = (over: Partial<WrittenOverRun> = {}): WrittenOverRun => ({
  part: 'run-1',
  created: [],
  over: async function* () {
    yield { objectApiName: 'Account', ids: ACCOUNTS };
  },
  wrote: async () => ({ start: START, end: START + 60_000 }),
  users: [RUN],
  writer: async () => undefined,
  spans: [],
  ...over,
});
const SPAN: ForgeRemovalSpan = { first: at(600), last: at(660), userId: RUN };

describe('WrittenOverChanges', () => {
  it('asks the org nothing of records the run was the last to modify, and counts nothing', async () => {
    const org = orgOf(() => RUN);
    const changes = new WrittenOverChanges(org, runOf());

    await changes.judge('Account', org.rows);

    expect(changes.whose(ACCOUNTS[0])).toBeUndefined();
    expect(org.query).not.toHaveBeenCalled();
    expect(changes.hasCounted).toBe(false);
    expect(changes.keptIn(SPAN)).toBe(SPAN);
  });

  it('tells the one record a colleague changed, by its Id of either length, counting the run once', async () => {
    const org = orgOf((each) => (each === ACCOUNTS[0] ? COLLEAGUE : RUN));
    const changes = new WrittenOverChanges(org, runOf());

    await changes.judge('Account', org.rows.slice(0, 1));
    await changes.judge('Account', org.rows);

    expect(changes.whose(ACCOUNTS[0])).toEqual({ by: 'someone' });
    expect(changes.whose(ACCOUNTS[0].slice(0, 15))).toEqual({ by: 'someone' });
    expect(changes.whose(ACCOUNTS[1])).toBeUndefined();
    expect(org.asked('Account')).toHaveLength(1);
    expect(changes.keptIn(SPAN).counted).toEqual({
      parts: ['run-1'],
      lastModified: [
        {
          objectApiName: 'Account',
          records: 24,
          by: [
            { userId: RUN, records: 23, soon: 0 },
            { userId: COLLEAGUE, records: 1, soon: 0 },
          ],
        },
      ],
    });
  });

  it('reads the user who was the last to modify nearly all of them for the org’s automation', async () => {
    const org = orgOf(() => INTEGRATION);
    const changes = new WrittenOverChanges(org, runOf());

    // The first record alone, as a removal reads them a few at a time.
    await changes.judge('Account', org.rows.slice(0, 1));

    expect(changes.whose(ACCOUNTS[0])).toEqual({ by: 'automation', userId: INTEGRATION });
  });

  it('proves nothing of a user by the records it wrote over when the run created as many others', async () => {
    const org = orgOf(() => COLLEAGUE);
    const created = [{ objectApiName: 'Case', count: 24 }];
    const changes = new WrittenOverChanges(org, runOf({ created }));

    await changes.judge('Account', org.rows);

    expect(changes.whose(ACCOUNTS[0])).toEqual({ by: 'someone' });
  });

  it('counts with what the removal read of the records the run created', async () => {
    const org = orgOf(() => INTEGRATION);
    const changes = new WrittenOverChanges(
      org,
      runOf({ created: [{ objectApiName: 'Case', count: 24 }] }),
    );
    changes.createdBy([
      { objectApiName: 'Case', records: 24, by: [{ userId: INTEGRATION, records: 24, soon: 0 }] },
    ]);

    await changes.judge('Account', org.rows);

    expect(changes.whose(ACCOUNTS[0])).toMatchObject({ by: 'automation' });
  });

  it('takes a change by a user the platform works as for the run’s own', async () => {
    const org = orgOf(() => PROCESS);
    const changes = new WrittenOverChanges(org, runOf());

    await changes.judge('Account', org.rows);

    expect(changes.whose(ACCOUNTS[0])).toBeUndefined();
    expect(changes.hasCounted).toBe(false);
  });

  it('is told by what an earlier removal counted of all the run wrote, and never counts what that one left', async () => {
    const org = orgOf(() => INTEGRATION);
    const by = [{ userId: INTEGRATION, records: 24, soon: 0 }];
    const counted = {
      parts: ['run-1'],
      lastModified: [{ objectApiName: 'Account', records: 24, by }],
    };
    const changes = new WrittenOverChanges(org, runOf({ spans: [{ ...SPAN, counted }] }));

    await changes.judge('Account', org.rows.slice(0, 1));

    expect(changes.whose(ACCOUNTS[0])).toEqual({ by: 'automation', userId: INTEGRATION });
    expect(org.query).not.toHaveBeenCalled();
    expect(changes.keptIn(SPAN)).toBe(SPAN);
  });

  it('counts all the run wrote after a removal that had counted what it created alone', async () => {
    const org = orgOf(() => INTEGRATION);
    const by = [{ userId: INTEGRATION, records: 4, soon: 0 }];
    const lastModified = [{ objectApiName: 'Case', records: 4, by }];
    const spans = [{ ...SPAN, counted: { parts: [createdAlone('run-1')], lastModified } }];
    // Two of its four cases are left: the count of the four stands.
    const changes = new WrittenOverChanges(
      org,
      runOf({ spans, created: [{ objectApiName: 'Case', count: 4 }] }),
    );

    await changes.judge('Account', org.rows.slice(0, 1));

    expect(changes.whose(ACCOUNTS[0])).toMatchObject({ by: 'automation' });
    expect(changes.keptIn(SPAN).counted?.lastModified).toEqual([
      ...lastModified,
      expect.objectContaining({ objectApiName: 'Account', records: 24 }),
    ]);
  });

  it('keeps a record for someone’s when the rest of what the run wrote cannot be read', async () => {
    const org = orgOf(() => INTEGRATION, true);
    const changes = new WrittenOverChanges(org, runOf());

    await changes.judge('Account', org.rows);

    expect(changes.whose(ACCOUNTS[0])).toEqual({ by: 'someone' });
  });

  it('takes the user the removal writes as for the run’s when its file keeps none', async () => {
    const org = orgOf(() => RUN);
    const changes = new WrittenOverChanges(
      org,
      runOf({ users: [], writer: async () => RUN.slice(0, 15) }),
    );

    await changes.judge('Account', org.rows);

    expect(changes.whose(ACCOUNTS[0])).toBeUndefined();
  });
});

describe('changesOfOverwritten', () => {
  const run = {
    runId: 'run-1',
    startedAt: at(0),
    overwritten: [{ objectApiName: 'Account', ids: ACCOUNTS }],
  };

  it('is nothing for a run that wrote over no record', () => {
    const org = { ...orgOf(() => RUN), serverTime: async () => new Date().toISOString() };
    const of = { created: [], lastWriteAt: at(60) };

    expect(changesOfOverwritten(org, { ...run, overwritten: [] }, of)).toBeUndefined();
    expect(
      changesOfOverwritten(
        org,
        { ...run, overwritten: [{ objectApiName: 'Account', ids: [] }] },
        of,
      ),
    ).toBeUndefined();
  });

  it('leaves a change made once the run had ended to the dates, and one made before to its user', async () => {
    const org = { ...orgOf(() => COLLEAGUE), serverTime: async () => new Date().toISOString() };
    const created = [{ objectApiName: 'Case', count: 24 }];
    const of = { created, lastWriteAt: at(60), runUserId: RUN };
    const changes = changesOfOverwritten(org, run, of);

    await changes?.judge('Account', [
      { Id: ACCOUNTS[0], LastModifiedDate: at(30), LastModifiedById: COLLEAGUE },
      { Id: ACCOUNTS[1], LastModifiedDate: at(600), LastModifiedById: COLLEAGUE },
    ]);

    expect(changes?.whose(ACCOUNTS[0])).toEqual({ by: 'someone' });
    expect(changes?.whose(ACCOUNTS[1])).toBeUndefined();
  });
});
