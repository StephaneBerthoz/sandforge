import { describe, expect, it, vi } from 'vitest';
import { readRunFile, type SyncRunKept, type UpsertNamed } from './SyncRunCreations.js';
import { withUpsertsLookedFor, withUpsertsNamed } from './upsertsMadeAnew.js';

const AT = '2026-11-08T10:00:00.000Z';
const NOW = '2026-11-08T11:00:00.000Z';
const id = (n: number): string => `001${String(n).padStart(12, '0')}AAA`;

const upsert = (ids: string[], more: Partial<UpsertNamed> = {}): UpsertNamed => ({
  objectApiName: 'Account',
  rows: ids.length,
  at: AT,
  upsert: true,
  ids,
  ...more,
});
const run = (upsertsNamed: UpsertNamed[], more: Partial<SyncRunKept> = {}): SyncRunKept => ({
  runId: 'run-1',
  configId: 'c',
  configName: 'c',
  sourceOrgId: 'S',
  targetOrgId: 'T',
  startedAt: AT,
  created: [],
  ...(upsertsNamed.length > 0 ? { upsertsNamed } : {}),
  ...more,
});
/** An org that holds `held`, its clock at `now`; and the store its marks go to. */
const org = (held: string[], now = NOW) => ({
  query: vi.fn(async (soql: string) => {
    const records = held.filter((one) => soql.includes(`'${one}'`)).map((Id) => ({ Id }));
    return { records, totalSize: records.length, done: true };
  }),
  serverTime: vi.fn(async () => now),
});
const store = () => ({ keepUpsertLookedFor: vi.fn(async () => true) });
const looked = (
  input: Pick<Parameters<typeof withUpsertsLookedFor>[0], 'run'> & {
    org: ReturnType<typeof org>;
    store?: ReturnType<typeof store>;
    say?: (line: string) => void;
  },
) =>
  withUpsertsLookedFor({
    ...input,
    org: input.org as unknown as Parameters<typeof withUpsertsLookedFor>[0]['org'],
    now: () => new Date(NOW),
  });
/** What the call reads as once named among those no answer came for. */
const open = (rows: number, gone?: number) => ({
  objectApiName: 'Account',
  rows,
  at: AT,
  upsert: true as const,
  ...(gone !== undefined ? { gone } : {}),
});

describe('withUpsertsLookedFor', () => {
  it('names no more an upsert whose every record is in the org, and marks the run’s file', async () => {
    const target = org([id(1), id(2)]);
    const marks = store();

    const read = await looked({ run: run([upsert([id(1), id(2)])]), org: target, store: marks });

    expect(read).toEqual(run([]));
    expect(marks.keepUpsertLookedFor.mock.calls).toEqual([
      ['run-1', expect.objectContaining({ objectApiName: 'Account', at: AT }), 0, NOW],
    ]);
  });

  it('names one a record of which is gone, with how many are: the call the run stopped during, or one that broke', async () => {
    const target = org([id(1), id(4)]);
    const marks = store();

    const read = await looked({
      run: run([upsert([id(1), id(2), id(3)]), upsert([id(4), id(5)], { broke: true })]),
      org: target,
      store: marks,
    });

    expect(read).toEqual(run([], { inFlight: open(3, 2), brokenCalls: [open(2, 1)] }));
    expect(marks.keepUpsertLookedFor.mock.calls.map((call) => call.slice(2))).toEqual([
      [2, NOW],
      [1, NOW],
    ]);
  });

  it('adds it to the calls that broke already named, and writes nothing without a store', async () => {
    const other = { objectApiName: 'Contact', rows: 1, at: AT };

    const read = await looked({
      run: run([upsert([id(1)], { broke: true })], { brokenCalls: [other] }),
      org: org([]),
    });

    expect(read.brokenCalls).toEqual([other, open(1, 1)]);
  });

  it('names one the org may still be running by its own clock, and looks for nothing of it yet', async () => {
    // This machine five minutes behind the org as the call went: ten minutes
    // from it end at 10:15 by the org's clock.
    const clock = [{ at: AT, ahead: 5 * 60_000 }];
    const target = org([id(1)], '2026-11-08T10:14:59.000Z');
    const marks = store();

    const read = await looked({
      run: run([upsert([id(1)])], { clock }),
      org: target,
      store: marks,
    });

    expect(read.inFlight).toEqual(open(1));
    expect(target.query).not.toHaveBeenCalled();
    expect(marks.keepUpsertLookedFor).not.toHaveBeenCalled();
    const later = org([id(1)], '2026-11-08T10:15:00.000Z');
    expect((await looked({ run: run([upsert([id(1)])], { clock }), org: later })).inFlight).toBe(
      undefined,
    );
  });

  it('names one whose records could not be read, says why, and marks nothing', async () => {
    const target = org([]);
    target.query.mockRejectedValue(new Error('QUERY_TIMEOUT: too long'));
    const marks = store();
    const said: string[] = [];

    const read = await looked({
      run: run([upsert([id(1), id(2)])]),
      org: target,
      store: marks,
      say: (line) => said.push(line),
    });

    expect(read.inFlight).toEqual(open(2));
    expect(said).toEqual([
      '  whether the 2 Account record(s) a call of the run wrote over are still in the org could ' +
        'not be read (QUERY_TIMEOUT: too long): the call is named until it can, run the same ' +
        'command again',
    ]);
    expect(marks.keepUpsertLookedFor).not.toHaveBeenCalled();
  });

  it('goes on when the run’s file takes no line', async () => {
    const marks = store();
    marks.keepUpsertLookedFor.mockRejectedValue(new Error('ENOSPC'));

    const read = await looked({ run: run([upsert([id(1)])]), org: org([]), store: marks });

    expect(read.inFlight).toEqual(open(1, 1));
  });

  it('asks the org nothing of a run with no such call', async () => {
    const target = org([]);

    expect(await looked({ run: run([]), org: target })).toEqual(run([]));
    expect(target.serverTime).not.toHaveBeenCalled();
    expect(target.query).not.toHaveBeenCalled();
  });
});

describe('withUpsertsNamed', () => {
  it('names them all, not one of their records looked for', () => {
    expect(
      withUpsertsNamed(run([upsert([id(1), id(2)]), upsert([id(3)], { broke: true })])),
    ).toEqual(run([], { inFlight: open(2), brokenCalls: [open(1)] }));
    expect(withUpsertsNamed(run([]))).toEqual(run([]));
  });
});

describe('a run’s file, once the records of an upsert were looked for', () => {
  const HEAD = {
    run: {
      runId: 'run-1',
      configId: 'c',
      configName: 'c',
      sourceOrgId: 'S',
      targetOrgId: 'T',
      startedAt: AT,
    },
  };
  const file = (...lines: unknown[]) =>
    readRunFile(
      [
        HEAD,
        { overwriting: { object: 'Account', backup: 'sync-1', ids: [id(1), id(2)], at: AT } },
        { sending: { object: 'Account', rows: 2, at: AT, upsert: true } },
        ...lines,
      ]
        .map((line) => JSON.stringify(line))
        .join('\n'),
    );
  const mark = { object: 'Account', at: AT };

  it('names the upsert apart until then, with its records, and among the open calls after, with those gone', () => {
    const before = file();
    expect(before?.upsertsNamed).toEqual([
      { objectApiName: 'Account', rows: 2, at: AT, upsert: true, ids: [id(1), id(2)] },
    ]);
    expect(before?.inFlight).toBeUndefined();

    const reopened = file({ callReopened: { ...mark, gone: 1, readAt: NOW } });
    expect(reopened?.upsertsNamed).toBeUndefined();
    expect(reopened?.inFlight).toEqual(open(2, 1));
  });

  it('names it nowhere once they were all found, or the call settled since', () => {
    const settled = (by: string) => ({ callSettled: { ...mark, by, settledAt: NOW } });

    for (const read of [
      file(settled('found')),
      file({ callReopened: { ...mark, gone: 1, readAt: NOW } }, settled('sweep')),
    ]) {
      expect(read).toBeDefined();
      expect(read?.upsertsNamed).toBeUndefined();
      expect(read?.inFlight).toBeUndefined();
    }
  });

  it('says of one that broke that it did, before and after', () => {
    const broken = { broken: { object: 'Account', rows: 2, at: AT, brokeAt: AT } };

    expect(file(broken)?.upsertsNamed).toEqual([
      expect.objectContaining({ rows: 2, broke: true, ids: [id(1), id(2)] }),
    ]);
    expect(
      file(broken, { callReopened: { ...mark, gone: 2, readAt: NOW } })?.brokenCalls,
    ).toMatchObject([{ rows: 2, gone: 2 }]);
  });
});
