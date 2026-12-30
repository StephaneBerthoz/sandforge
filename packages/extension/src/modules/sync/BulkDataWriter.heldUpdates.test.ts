/**
 * An update some fields of which the target keeps (`UpdateOptions.leaves`),
 * through the run's keeper, against a target that dates its records and
 * refuses, alone, one modified since the date an update carries
 * (`If-Unmodified-Since`), as an org does.
 *
 * What the update leaves was told from the keeper's read right before the
 * call, and the call then went over whatever someone typed between the two.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';
import { BulkDataWriter, syncWriterCalls, type BulkDataWriterDeps } from './BulkDataWriter.js';
import type { LeavesToTarget } from './lateEdits.js';
import { syncOverwriteKeeper } from './syncOverwrites.js';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import { CHANGED_SINCE_REFUSAL } from '../../core/common/updateUnlessChanged.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

type Row = Record<string, unknown>;

const idOf = (n: number): string => `001${String(n).padStart(12, '0')}AAA`;
const RUN_USER = '005000000000001AAA';
const COLLEAGUE = '005000000000002AAA';

/** The org's clock, a millisecond before a second of it is over. */
const NOW = '2026-10-10T10:00:00.999Z';
const THIS_SECOND = '2026-10-10T10:00:00.000+0000';
const LONG_AGO = '2026-10-01T08:00:00.000+0000';

/** Three accounts without a phone, and the writer of a run over the org that holds them. */
function heldUpdate(
  over: {
    /** Told each update as it reaches the org, before the org takes it. */
    arriving?: (call: number, change: (id: string, fields: Row) => void) => void;
    /** Whether the org's records carry the date of their last change. */
    dated?: boolean;
    /** The record the connection says may hold what was sent, the org's answer lost, then changed. */
    mayHold?: string;
    /** What the org answers a call that carries a date, in place of taking it. */
    refusesTheDate?: Error;
    /** Told each read of the keeper's, before it is answered. */
    reading?: (read: number, change: (id: string, fields: Row) => void) => void;
    retries?: number;
    signal?: AbortSignal;
    /** What the updates of a run that leaves the feeds out go through. */
    outOfFeed?: BulkDataWriterDeps['outOfFeed'];
  } = {},
) {
  const held = new Map<string, Row>(
    [1, 2, 3].map((n) => [
      idOf(n),
      { Id: idOf(n), Phone: null, LastModifiedDate: LONG_AGO, LastModifiedById: RUN_USER },
    ]),
  );
  const change = (id: string, fields: Row): void => {
    held.set(id, {
      ...held.get(id),
      LastModifiedDate: THIS_SECOND,
      LastModifiedById: COLLEAGUE,
      ...fields,
    });
  };
  /** Of each update, the rows it carried and the date it was held to. */
  const sent: Array<{ rows: Row[]; since: string | undefined }> = [];
  let clockAsked = 0;
  let reads = 0;
  const connection = {
    soap: {
      getServerTimestamp: async () => {
        clockAsked++;
        return { timestamp: NOW };
      },
    },
    sobject: () => ({
      update: async (rows: Row[], options?: { headers?: Record<string, string> }) => {
        const since = options?.headers?.['If-Unmodified-Since'];
        sent.push({ rows: rows.map((row) => ({ ...row })), since });
        over.arriving?.(sent.length, change);
        if (since !== undefined && over.refusesTheDate) throw over.refusesTheDate;
        return rows.map((row) => {
          const id = String(row.Id);
          const record = held.get(id) as Row;
          if (since && Date.parse(String(record.LastModifiedDate)) > Date.parse(since)) {
            return { success: false, errors: [{ ...CHANGED_SINCE_REFUSAL, fields: [] }] };
          }
          held.set(id, { ...record, ...row });
          if (id === over.mayHold) {
            change(id, { Phone: 'typed' });
            const statusCode = 'MAY_BE_WRITTEN_THEN_CHANGED';
            return { success: false, errors: [{ statusCode, message: 'lost', fields: [] }] };
          }
          return { id, success: true, errors: [] };
        });
      },
    }),
  } as unknown as Connection;
  const kept: Row[] = [];
  /** The records the run's file names as written over, by its lines so far. */
  const writtenOver = new Set<string>();
  const recorder = {
    sending: vi.fn(),
    answered: vi.fn(),
    writing: vi.fn(),
    overwriting: vi.fn((_object: string, _backup: string, ids: readonly string[]) => {
      for (const id of ids) writtenOver.add(id);
    }),
    overwrote: vi.fn((_object: string, ids: readonly string[]) => {
      for (const id of ids) writtenOver.delete(id);
    }),
    overwriteBroke: vi.fn(),
    flush: async () => undefined,
  };
  const keeper = syncOverwriteKeeper({
    query: async (soql) => {
      reads++;
      over.reading?.(reads, change);
      const [, fields, ids] = /^SELECT (.+) FROM Account WHERE Id IN \((.+)\)$/.exec(soql) ?? [];
      const columns = fields.split(', ');
      if (over.dated === false && columns.includes('LastModifiedDate')) {
        throw new Error("INVALID_FIELD: No such column 'LastModifiedDate'");
      }
      return ids
        .split(', ')
        .map((id) => held.get(id.slice(1, -1)) as Row)
        .map((record) => Object.fromEntries(columns.map((column) => [column, record[column]])));
    },
    backup: { id: 'sync-before-1', keep: async (_object, records) => void kept.push(...records) },
    recorder: recorder as unknown as Parameters<typeof syncOverwriteKeeper>[0]['recorder'],
  });
  const writer = new BulkDataWriter({
    connection,
    bulkExecutor: new BulkApiExecutor(10_000),
    bulkManager: new BulkApiManager(),
    retryConfig: { maxRetries: over.retries ?? 0, initialDelay: 0, jitter: false },
    onProgress: () => undefined,
    log: () => undefined,
    calls: syncWriterCalls(recorder, keeper),
    splitOnLimits: true,
    wait: async () => undefined,
    ...(over.signal ? { signal: over.signal } : {}),
    ...(over.outOfFeed ? { outOfFeed: over.outOfFeed } : {}),
  });
  /** Give each account a phone, one the target holds left as it is. */
  const left: string[] = [];
  const leaves: LeavesToTarget = (row, record) => {
    const theirs = Object.keys(row).filter((field) => field !== 'Id' && record[field] !== null);
    if (theirs.length > 0) left.push(String(row.Id));
    return theirs;
  };
  const rows = (): Row[] => [1, 2, 3].map((n) => ({ Id: idOf(n), Phone: `0${n}` }));
  return {
    give: (options: { sendOnce?: boolean } = { sendOnce: true }) =>
      writer.update('Account', rows(), 200, { ...options, leaves }),
    phones: () => [...held.values()].map((record) => record.Phone),
    asked: () => ({ clock: clockAsked, reads }),
    sent,
    kept,
    left,
    recorder,
    writtenOver: () => [...writtenOver],
  };
}

describe('BulkDataWriter.update, of what the target may keep', () => {
  it.each([
    ['each row once', { sendOnce: true }],
    ['as any write', {}],
  ])('keeps what someone types between the read and the update, sent %s', async (_how, how) => {
    const target = heldUpdate({
      arriving: (call, change) => {
        if (call === 1) change(idOf(3), { Phone: 'typed' });
      },
    });

    const outcomes = await target.give(how);

    expect(target.phones()).toEqual(['01', '02', 'typed']);
    // Read again, nothing of the third is left to send: no update goes for it.
    expect(target.sent.map(({ rows }) => rows.map((row) => row.Id))).toEqual([
      [idOf(1), idOf(2), idOf(3)],
    ]);
    expect(target.left).toEqual([idOf(3)]);
    expect(outcomes.map(({ success }) => success)).toEqual([true, true, true]);
    expect(target.writtenOver()).toEqual([idOf(1), idOf(2)]);
  });

  it('holds the update to the latest date it read of its records, asking the org its clock once a run', async () => {
    const target = heldUpdate();

    await target.give();
    await target.give();

    expect(target.sent.map(({ since }) => since)).toEqual([
      new Date(LONG_AGO).toUTCString(),
      // The second finds every phone filled: nothing goes.
    ]);
    expect(target.asked()).toEqual({ clock: 1, reads: 2 });
  });

  it('holds to that date an update of a run that leaves the feeds out, whole', async () => {
    const update = vi.fn(async (_object: string, rows: readonly Row[]) =>
      rows.map(({ Id }) => ({ id: String(Id), success: true, errors: [] })),
    );
    const target = heldUpdate({
      outOfFeed: { takes: async () => true, update, upsert: vi.fn() },
    });

    await target.give();

    expect(update.mock.calls).toEqual([
      ['Account', expect.any(Array), { condition: { unmodifiedSince: Date.parse(LONG_AGO) } }],
    ]);
  });

  it('writes a record whose other fields someone changed meanwhile, held to its new date', async () => {
    const target = heldUpdate({
      arriving: (call, change) => {
        if (call === 1) change(idOf(2), { Rating: 'Hot' });
      },
    });

    const outcomes = await target.give();

    expect(target.phones()).toEqual(['01', '02', '03']);
    expect(target.sent.map(({ rows }) => rows.map((row) => row.Id))).toEqual([
      [idOf(1), idOf(2), idOf(3)],
      [idOf(2)],
    ]);
    expect(target.sent[1].since).toBe(new Date(THIS_SECOND).toUTCString());
    expect(outcomes.every(({ success }) => success)).toBe(true);
    expect(target.writtenOver()).toEqual([idOf(1), idOf(3), idOf(2)]);
    // Its value from before, kept once.
    expect(target.kept).toEqual([1, 2, 3].map((n) => ({ Id: idOf(n), Phone: null })));
  });

  it('sends nothing for a call whose every row the target keeps', async () => {
    const target = heldUpdate({
      reading: (read, change) => {
        if (read === 1) for (const n of [1, 2, 3]) change(idOf(n), { Phone: `typed ${n}` });
      },
    });

    const outcomes = await target.give();

    expect(target.sent).toEqual([]);
    expect(target.phones()).toEqual(['typed 1', 'typed 2', 'typed 3']);
    expect(outcomes.map(({ id, success }) => [id, success])).toEqual(
      [1, 2, 3].map((n) => [idOf(n), true]),
    );
    expect(target.recorder.writing).not.toHaveBeenCalled();
  });

  it('names as written over a record its update may have reached before someone changed it, and sends it no more', async () => {
    const target = heldUpdate({ mayHold: idOf(3) });

    const outcomes = await target.give();

    expect(target.phones()).toEqual(['01', '02', 'typed']);
    expect(target.sent).toHaveLength(1);
    expect(outcomes[2]).toMatchObject({
      success: false,
      errors: [expect.stringContaining('MAY_BE_WRITTEN_THEN_CHANGED')],
    });
    // Its removal then finds it changed, with the phone it had before the run.
    expect(target.writtenOver()).toEqual([idOf(1), idOf(2), idOf(3)]);
    expect(target.kept.map((row) => row.Phone)).toEqual([null, null, null]);
  });

  it('leaves a record the org changes again each time, and says why', async () => {
    const target = heldUpdate({
      arriving: (call, change) => {
        change(idOf(1), {
          LastModifiedDate: `2026-10-10T10:00:${String(call * 5).padStart(2, '0')}.000+0000`,
        });
      },
    });

    const outcomes = await target.give();

    expect(target.phones()).toEqual([null, '02', '03']);
    expect(target.sent).toHaveLength(4);
    expect(outcomes.map(({ success }) => success)).toEqual([false, true, true]);
    expect(outcomes[0].errors[0]).toContain(CHANGED_SINCE_REFUSAL.statusCode);
    expect(target.writtenOver()).toEqual([idOf(2), idOf(3)]);
  });

  it('refuses a changed record it can no longer read, with why, and keeps the others’ answers', async () => {
    const target = heldUpdate({
      arriving: (call, change) => {
        if (call === 1) change(idOf(3), { Phone: 'typed' });
      },
      reading: (read) => {
        if (read > 1) throw new Error('REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.');
      },
    });

    const outcomes = await target.give();

    expect(target.phones()).toEqual(['01', '02', 'typed']);
    expect(outcomes.map(({ success }) => success)).toEqual([true, true, false]);
    expect(outcomes[2].errors[0]).toContain('REQUEST_LIMIT_EXCEEDED');
  });

  it('goes held to nothing where the org dates no change of the object', async () => {
    const target = heldUpdate({ dated: false });

    await target.give();

    expect(target.phones()).toEqual(['01', '02', '03']);
    expect(target.sent.map(({ since }) => since)).toEqual([undefined]);
    expect(target.asked().clock).toBe(0);
  });

  it('goes again without the date, its records read again, where the org fails the call for it', async () => {
    const target = heldUpdate({
      refusesTheDate: Object.assign(new Error('An unexpected error occurred.'), {
        errorCode: 'UNKNOWN_EXCEPTION',
      }),
      arriving: (call, change) => {
        if (call === 1) change(idOf(1), { Phone: 'typed' });
      },
    });

    const outcomes = await target.give();

    expect(target.phones()).toEqual(['typed', '02', '03']);
    expect(target.sent.map(({ since }) => since === undefined)).toEqual([false, true]);
    expect(outcomes.every(({ success }) => success)).toBe(true);
  });

  it('writes nothing once the run is stopped as it reads, and names nothing as written over', async () => {
    const stop = new AbortController();
    const target = heldUpdate({ signal: stop.signal, reading: () => stop.abort() });

    await expect(target.give()).rejects.toMatchObject({ written: [] });

    expect(target.sent).toEqual([]);
    expect(target.writtenOver()).toEqual([]);
    expect(target.recorder.overwriteBroke).not.toHaveBeenCalled();
  });
});
