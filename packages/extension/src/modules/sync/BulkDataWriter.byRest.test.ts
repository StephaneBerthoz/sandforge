/**
 * A write that opens no Bulk API job however many rows it is of
 * (`BulkDataWriterDeps.byRest`), emails that name their task, and a delete what goes around each call of
 * which may keep records from (`DeleteOptions.over`): what a Real-Time session
 * sends, a job taking neither a date for its updates nor a record back once it
 * is closed.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';
import { fakeId } from '../../test/sampleSource.js';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import { BulkDataWriter, type DestroyCall } from './BulkDataWriter.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

type Row = Record<string, unknown>;

const LOCKED = {
  success: false,
  errors: [{ statusCode: 'UNABLE_TO_LOCK_ROW', message: 'unable to obtain exclusive access' }],
};

/** A writer whose every write is large enough for a job, and what it sent. */
function writerOf(
  answer: (call: number) => unknown = () => undefined,
  deps: Partial<ConstructorParameters<typeof BulkDataWriter>[0]> = {},
) {
  const sent: Array<[call: string, rows: number]> = [];
  const take = (call: string) => async (rows: unknown[]) => {
    sent.push([call, rows.length]);
    return (
      answer(sent.length) ??
      rows.map((row) => ({
        id: typeof row === 'string' ? row : ((row as Row).Id ?? fakeId('001', 1)),
        success: true,
        errors: [],
      }))
    );
  };
  const writer = new BulkDataWriter({
    connection: {
      sobject: () => ({
        create: take('insert'),
        upsert: take('upsert'),
        update: take('update'),
        destroy: take('delete'),
      }),
      bulk2: {
        createJob: () => {
          sent.push(['job', 0]);
          throw new Error('a job was opened');
        },
      },
    } as unknown as Connection,
    bulkExecutor: new BulkApiExecutor(1),
    bulkManager: new BulkApiManager(),
    retryConfig: { maxRetries: 1, initialDelay: 0, jitter: false },
    onProgress: () => undefined,
    log: () => undefined,
    splitOnLimits: true,
    wait: async () => undefined,
    byRest: true,
    ...deps,
  });
  return { writer, sent };
}

const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => fakeId('001', i + 1));

describe('BulkDataWriter, asked to open no job', () => {
  it.each([
    ['insert', (writer: BulkDataWriter, rows: Row[]) => writer.insert('Account', rows, 200)],
    ['upsert', (writer: BulkDataWriter, rows: Row[]) => writer.upsert('Account', 'Id', rows, 200)],
    ['update', (writer: BulkDataWriter, rows: Row[]) => writer.update('Account', rows, 200)],
    [
      'delete',
      (writer: BulkDataWriter, rows: Row[]) =>
        writer.delete(
          'Account',
          rows.map(({ Id }) => String(Id)),
          200,
        ),
    ],
  ])('sends an %s of any size in calls of two hundred', async (call, write) => {
    const { writer, sent } = writerOf();

    const outcomes = await write(
      writer,
      ids(450).map((Id) => ({ Id, Name: 'A' })),
    );

    expect(outcomes.every(({ success }) => success)).toBe(true);
    expect(sent).toEqual([
      [call, 200],
      [call, 200],
      [call, 50],
    ]);
  });

  it('opens none past the ten thousand rows a job is read in chunks from', async () => {
    const { writer, sent } = writerOf();

    await writer.update(
      'Account',
      ids(10_001).map((Id) => ({ Id, Name: 'A' })),
      200,
    );

    expect(sent).toHaveLength(51);
    expect(sent.at(-1)).toEqual(['update', 1]);
  });
});

describe('BulkDataWriter, sent emails that name their task', () => {
  const emails = (n: number, more: Row = {}): Row[] =>
    Array.from({ length: n }, (_, at) => ({ Subject: `Email ${at}`, ...more }));
  const ITS_TASK = { ActivityId: fakeId('00T', 1) };

  it.each([
    ['past the rows a job is opened from', 450, 3],
    ['past the rows a job is read in chunks from', 10_001, 51],
  ])('opens no job, which would have the org write their tasks again: %s', async (_, n, calls) => {
    const { writer, sent } = writerOf(undefined, { byRest: undefined });

    const outcomes = await writer.insert('EmailMessage', emails(n, ITS_TASK), 200);

    expect(outcomes.every(({ success }) => success)).toBe(true);
    expect(sent).toHaveLength(calls);
    expect(sent[0]).toEqual(['insert', 200]);
  });

  it('opens one still for those that name none', async () => {
    const { writer, sent } = writerOf(undefined, { byRest: undefined });

    await writer.insert('EmailMessage', emails(450), 200).catch(() => undefined);

    expect(sent[0]).toEqual(['job', 0]);
  });
});

describe('BulkDataWriter.delete, each call kept from some records', () => {
  /** Keeps from each call the records `kept` names as it goes. */
  const keepingOut =
    (kept: ReadonlySet<string>) =>
    (destroy: DestroyCall): DestroyCall =>
    async (objectName, asked) => {
      const going = asked.filter((id) => !kept.has(id));
      const answers = going.length > 0 ? await destroy(objectName, going) : [];
      return asked.map((id) => {
        const at = going.indexOf(id);
        return at === -1 ? { success: false, errors: [{ message: 'kept' }] } : answers[at];
      });
    };

  it('asks before each of its calls, and answers of each record in its place', async () => {
    const kept = new Set<string>();
    const all = ids(202);
    const { writer, sent } = writerOf((call) => {
      // Kept from the second call as the first goes.
      if (call === 1) kept.add(all[200]);
      return undefined;
    });

    const outcomes = await writer.delete('Account', all, 200, { over: keepingOut(kept) });

    expect(sent).toEqual([
      ['delete', 200],
      ['delete', 1],
    ]);
    expect(outcomes[200]).toMatchObject({ success: false, errors: ['kept'] });
    expect(outcomes[201]).toMatchObject({ success: true });
  });

  it('asks again before records refused for a lock go once more, and before a call that failed does', async () => {
    const [one] = ids(1);
    const kept = new Set<string>();
    const locked = writerOf((call) => {
      if (call > 1) return undefined;
      kept.add(one);
      return [LOCKED];
    });
    const [outcome] = await locked.writer.delete('Account', [one], 200, { over: keepingOut(kept) });
    expect(outcome).toMatchObject({ success: false, errors: ['kept'] });
    expect(locked.sent).toEqual([['delete', 1]]);

    kept.clear();
    const failed = writerOf((call) => {
      if (call > 1) return undefined;
      kept.add(one);
      throw Object.assign(new Error('Service Unavailable'), { statusCode: 503 });
    });
    await failed.writer.delete('Account', [one], 200, { over: keepingOut(kept) });
    expect(failed.sent).toEqual([['delete', 1]]);
  });
});
