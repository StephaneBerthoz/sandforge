import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { restoreHeldWords } from '@sandforge/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import {
  MaskingCheckpointStore,
  sentValuesDigest,
  unconfirmedRowOf,
  valueDigest,
} from './MaskingCheckpointStore.js';
import { askedOfMasking } from './maskingLine.js';
import type { IngestJobReading } from '../../core/engine/ingestJobRead.js';
import { MACHINE_KEY_FILE } from '../forge/machinePrintKey.js';
import { settleUnreadJobs } from '../sync/settledJobs.js';
import { CALLS_OUT_FOLDER, CallsOut, type CallerKind, type CallGoing } from '../sync/callsOut.js';
import { MaskingJournals, type MaskingJournalsDeps } from './maskingWriteAhead.js';

const ORG = 'org-1';
const TEMPLATE = 'tpl-1';
const contact = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;
const minutesAgo = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();
/** What a masking sends of the contacts 1 to 3. */
const MASKED = [1, 2, 3].map((n) => ({ Id: contact(n), Email: `masked-${n}@example.invalid` }));

/** Where the calls are noted, whatever the store of the handler that sends them. */
const NOTES = path.join(process.env['SANDFORGE_JOURNAL_DIR'] as string, CALLS_OUT_FOLDER);

let folder: string;
let checkpoints: MaskingCheckpointStore;
let logged: string[];

beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), 'sandforge-masking-calls-'));
  const config = new ConfigStore(new InMemoryConfigStoreBackend());
  config.initialize();
  checkpoints = new MaskingCheckpointStore(config);
  logged = [];
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

/** The journals of a handler of its own: the ones of the next process read what the last one left. */
const journalsOf = (more: Partial<MaskingJournalsDeps> = {}): MaskingJournals =>
  new MaskingJournals({
    backups: () => path.join(folder, 'backups'),
    checkpoints: () => checkpoints,
    log: (line) => logged.push(line),
    checks: { isAlive: () => false },
    snapshots: () => ({ taken: [], has: () => false }),
    setOpen: () => false,
    writtenByOthers: () => [],
    ...more,
  });

/** What a restore that waits is refused with, none when it goes on. */
const wordsOf = async (
  waiting: ReturnType<MaskingJournals['calls']['waitBefore']>,
): Promise<string | undefined> => (await waiting)?.message;

/** An org that holds `rows`, its clock `aheadMs` ahead of this machine's. */
function orgOf(rows: ReadonlyArray<Record<string, unknown>>, aheadMs = 0) {
  const getServerTimestamp = vi.fn(async () => ({
    timestamp: new Date(Date.now() + aheadMs).toISOString(),
  }));
  const query = vi.fn(async (soql: string) => {
    const records = rows.filter(({ Id }) => soql.includes(`'${String(Id)}'`));
    return { records, done: true, totalSize: records.length };
  });
  return {
    getServerTimestamp,
    query,
    conn: { query, queryMore: vi.fn(), soap: { getServerTimestamp } } as unknown as Parameters<
      MaskingJournals['calls']['waitBefore']
    >[1],
  };
}

/** The contacts `ns` in a backup, one a batch. */
const backupOf = (ns: number[], objectApiName = 'Contact') => ({
  parts: [{ snapshotId: 'bk-1', objectApiName }],
  batches: async () => ({
    async *[Symbol.asyncIterator]() {
      for (const n of ns) yield [{ Id: contact(n), Email: `person${n}@example.com` }];
    },
  }),
});

const ORIGINAL = [1, 2, 3].map((n) => ({ Id: contact(n), Email: `person${n}@example.com` }));
const call = (runId = 'run-1') => ({ orgId: ORG, runId, objectApiName: 'Contact', rows: MASKED });

/** Send a call whose process is killed during it: it never answers. */
const killedDuring = (journals: MaskingJournals, runId?: string): void => {
  void journals.calls.through(call(runId), () => new Promise<never>(() => undefined));
};

/** A masking stopped `minutes` ago, the answer of its last call never come. */
const stopped = (minutes: number): void =>
  checkpoints.save({
    id: 'mask-1',
    orgId: ORG,
    templateId: TEMPLATE,
    fingerprint: 'a'.repeat(64),
    savedAt: minutesAgo(minutes),
    objects: [
      {
        objectApiName: 'Contact',
        done: true,
        afterId: contact(3),
        refused: [],
        unconfirmed: MASKED.flatMap(unconfirmedRowOf),
      },
    ],
  });

describe('a restore after a masking stopped during a call', () => {
  it('waits while the org may still run it, and says how many records and until when', async () => {
    stopped(2);
    const { conn } = orgOf(ORIGINAL);

    const wait = await wordsOf(journalsOf().calls.waitBefore(ORG, conn, backupOf([1, 2, 9])));
    expect(wait).toMatch(
      /^A masking of this org stopped as it was writing over records this backup holds, .*Nothing was restored\. 2 Contact record\(s\): their update got no answer: .*ask again from \S+, in about 8 minute\(s\)$/,
    );
    expect(restoreHeldWords(wait ?? '')).toMatchObject([
      { key: 'common.callsRunning.restoreMasking' },
      { key: 'common.callsRunning.nothingRestored' },
      { key: 'common.callsRunning.noAnswer', params: { count: 2, apiName: 'Contact' } },
    ]);
  });

  it('waits for the call of each masking of a template that stopped, not of the last alone', async () => {
    stopped(2);
    checkpoints.save({
      id: 'mask-2',
      orgId: ORG,
      templateId: TEMPLATE,
      fingerprint: 'b'.repeat(64),
      savedAt: minutesAgo(1),
      asked: askedOfMasking({ objects: ['Lead'] }, ['Lead']),
      objects: [{ objectApiName: 'Lead', done: false, refused: [] }],
    });

    expect(
      await wordsOf(journalsOf().calls.waitBefore(ORG, orgOf(ORIGINAL).conn, backupOf([1]))),
    ).toContain('1 Contact record(s)');
  });

  it('goes on once ten minutes have gone by, by the clock of the org', async () => {
    stopped(11);
    expect(
      await wordsOf(journalsOf().calls.waitBefore(ORG, orgOf(ORIGINAL).conn, backupOf([1, 2]))),
    ).toBeUndefined();
    // The date is this machine's, whose clock stands five minutes behind the org's.
    stopped(6);
    const { conn } = orgOf(ORIGINAL, 5 * 60_000);
    expect(await wordsOf(journalsOf().calls.waitBefore(ORG, conn, backupOf([1, 2])))).toContain(
      'in about 4 minute(s)',
    );
  });

  it('goes on when the org holds what the call sent in every row of it, and waits when it does in some', async () => {
    stopped(1);
    const calls = journalsOf().calls;
    expect(
      await wordsOf(calls.waitBefore(ORG, orgOf(MASKED).conn, backupOf([1, 2, 3]))),
    ).toBeUndefined();
    const some = orgOf([MASKED[0], ...ORIGINAL.slice(1)]);
    expect(await wordsOf(calls.waitBefore(ORG, some.conn, backupOf([1, 2, 3])))).toContain(
      '3 Contact record(s)',
    );
  });

  it('goes on when its backup holds none of the records of the call, and asks the org nothing when no masking stopped so', async () => {
    const { conn, query, getServerTimestamp } = orgOf(ORIGINAL);
    expect(await wordsOf(journalsOf().calls.waitBefore(ORG, conn, backupOf([1])))).toBeUndefined();
    expect(getServerTimestamp).not.toHaveBeenCalled();

    stopped(1);
    const calls = journalsOf().calls;
    expect(await wordsOf(calls.waitBefore(ORG, conn, backupOf([8, 9])))).toBeUndefined();
    expect(await wordsOf(calls.waitBefore(ORG, conn, backupOf([1], 'Lead')))).toBeUndefined();
    expect(await wordsOf(calls.waitBefore('org-2', conn, backupOf([1])))).toBeUndefined();
    expect(query).not.toHaveBeenCalled();
  });
});

describe('the calls of a masking', () => {
  const notes = (): string[] => {
    try {
      return readdirSync(NOTES);
    } catch {
      return [];
    }
  };

  it('are noted while they are out, with no value, and not once the org answered or refused them whole', async () => {
    const { calls } = journalsOf();
    let held = '';
    const answer = await calls.through(call(), async () => {
      const [name, ...others] = notes();
      expect(others).toEqual([]);
      held = readFileSync(path.join(NOTES, name), 'utf8');
      return 'answered';
    });
    expect(answer).toBe('answered');
    expect(held).toContain(contact(1));
    expect(held).not.toContain('example.invalid');
    expect(notes()).toEqual([]);

    const refused = Object.assign(new Error('INVALID_FIELD: no such column'), {
      errorCode: 'INVALID_FIELD',
    });
    await expect(calls.through(call(), () => Promise.reject(refused))).rejects.toBe(refused);
    expect(notes()).toEqual([]);

    const broken = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    await expect(calls.through(call(), () => Promise.reject(broken))).rejects.toBe(broken);
    expect(notes()).toHaveLength(1);
  });

  it('hold a restore back whatever became of the run they are of: given up, or taken the place of', async () => {
    const { conn } = orgOf(ORIGINAL);
    killedDuring(journalsOf());

    const next = journalsOf();
    next.giveUp(ORG, TEMPLATE);
    await next.calls.through(call('run-2'), async () => undefined);
    expect(await wordsOf(next.calls.waitBefore(ORG, conn, backupOf([1, 2, 3])))).toContain(
      '. 3 Contact record(s): their update got no answer: ',
    );
    expect(
      await wordsOf(next.calls.waitBefore('org-2', conn, backupOf([1, 2, 3]))),
    ).toBeUndefined();

    // Named by the checkpoint of the run too, the call is counted once.
    stopped(0);
    expect(
      (await wordsOf(next.calls.waitBefore(ORG, conn, backupOf([1]))))?.split('got no'),
    ).toHaveLength(2);
  });

  it('are read of one masking alone, each record once, with those its checkpoint names', () => {
    killedDuring(journalsOf());
    killedDuring(journalsOf(), 'run-2');
    const { calls } = journalsOf();
    const of = (runs: string[], checkpoint?: Parameters<typeof calls.ofMasking>[2]) =>
      calls.ofMasking(ORG, runs, checkpoint).map(({ objectApiName, ids }) => [objectApiName, ids]);
    const all = MASKED.map(({ Id }) => Id);

    expect(of(['run-1'])).toEqual([['Contact', all]]);
    expect(of(['run-3'])).toEqual([]);
    expect(calls.ofMasking('org-2', ['run-1'], undefined)).toEqual([]);

    stopped(3);
    const [kept] = checkpoints.points(ORG, TEMPLATE);
    // The note dates the call better than its checkpoint, which the run wrote as it stopped.
    expect(of(['run-1'], kept.checkpoint)).toEqual([['Contact', all]]);
    expect(calls.ofMasking(ORG, ['run-3'], kept.checkpoint)).toEqual([
      { objectApiName: 'Contact', at: kept.checkpoint.savedAt, ids: all },
    ]);

    // Kept since the call went without a record of it: a resume read them back.
    const later = {
      ...kept.checkpoint,
      savedAt: new Date(Date.now() + 1_000).toISOString(),
      objects: [{ objectApiName: 'Contact', done: false, refused: [] }],
    };
    expect(of(['run-1'], later)).toEqual([]);

    // One that does not read names no record: the restore waits for it, and nothing is counted of it.
    for (const name of notes()) writeFileSync(path.join(NOTES, name), 'not a note');
    expect(of(['run-1'])).toEqual([]);
  });

  it('are waited for when the note does not read, and forgotten a day after', async () => {
    killedDuring(journalsOf());
    const file = path.join(NOTES, notes()[0]);
    writeFileSync(file, 'not a note');
    const { conn } = orgOf(ORIGINAL);
    const { calls } = journalsOf();
    const wait = await wordsOf(calls.waitBefore(ORG, conn, backupOf([1])));
    expect(restoreHeldWords(wait ?? '')?.map(({ key }) => key)).toEqual([
      'common.callsRunning.restoreRun',
      'common.callsRunning.nothingRestored',
      'common.callsRunning.noteUnread',
    ]);
    expect(wait).toMatch(
      /Nothing was restored\. Records not known, the note of the call that names them not read \(.*\): .*ask again from /,
    );

    const twoDaysAgo = new Date(Date.now() - 48 * 60 * 60_000);
    utimesSync(file, twoDaysAgo, twoDaysAgo);
    expect(await wordsOf(calls.waitBefore(ORG, conn, backupOf([1])))).toBeUndefined();
    killedDuring(journalsOf(), 'run-2');
    expect(notes()).toHaveLength(1);
    expect(readFileSync(path.join(NOTES, notes()[0]), 'utf8')).toContain('Contact');
  });

  it('hold back a restore asked of another store of this machine, whichever name each knows the org by', async () => {
    const organizationId = '00D000000000001AAA';
    // The command line masks an org it names by its alias, and is killed.
    const commandLine = journalsOf({
      backups: () => path.join(folder, 'command-line', 'backups'),
      filedUnder: () => organizationId,
    });
    void commandLine.calls.through(
      { ...call(), orgId: 'DEV-ED' },
      () => new Promise<never>(() => undefined),
    );

    const editor = journalsOf({ backups: () => path.join(folder, 'editor', 'backups') });
    const { conn } = orgOf(ORIGINAL);
    expect(
      await wordsOf(editor.calls.waitBefore(organizationId, conn, backupOf([1, 2]))),
    ).toContain('. 2 Contact record(s): their update got no answer: ');
    expect(await wordsOf(editor.calls.waitBefore(ORG, conn, backupOf([1, 2])))).toBeUndefined();
  });

  it('go on where the note cannot be written, which the log says once a run', async () => {
    mkdirSync(path.dirname(NOTES), { recursive: true });
    writeFileSync(NOTES, 'a file in the place of the folder');
    const { calls } = journalsOf();
    expect(await calls.through(call(), async () => 'answered')).toBe('answered');
    expect(await calls.through(call(), async () => 'answered')).toBe('answered');
    expect(logged).toEqual([expect.stringContaining('its calls are not noted as they go')]);
  });

  it('of a restore hold back the next one the same way, those that bring records back from the bin too', async () => {
    const values = ORIGINAL.map((row) => ({ ...row }));
    const restore = { orgId: ORG, runId: 'rb-1', objectApiName: 'Contact' };
    const never = () => new Promise<never>(() => undefined);
    void journalsOf().calls.through({ ...restore, rows: values, by: 'restore' }, never);
    const { calls } = journalsOf();

    expect(await wordsOf(calls.waitBefore(ORG, orgOf(MASKED).conn, backupOf([1, 2])))).toMatch(
      /^A restore of this org stopped as it was putting back records this backup holds, .* Nothing was restored\. 2 Contact record\(s\): their update got no answer: /,
    );
    // The org put them back: nothing is left to wait for.
    expect(
      await wordsOf(calls.waitBefore(ORG, orgOf(values).conn, backupOf([1, 2]))),
    ).toBeUndefined();

    void calls.broughtBack({ ...restore, runId: 'rb-2' }, [contact(7), contact(8)], never);
    const back = orgOf([...values, { Id: contact(7) }]);
    expect(await wordsOf(calls.waitBefore(ORG, back.conn, backupOf([7, 8])))).toContain(
      '2 Contact record(s): ',
    );
    const all = orgOf([...values, { Id: contact(7) }, { Id: contact(8) }]);
    expect(await wordsOf(calls.waitBefore(ORG, all.conn, backupOf([7, 8])))).toBeUndefined();
  });

  it('are forgotten once a resume read back that the org ran them, whole, and not in part', () => {
    killedDuring(journalsOf());
    const { calls } = journalsOf();
    const rows = MASKED.flatMap(unconfirmedRowOf);

    calls.foundDone(ORG, 'Contact', rows.slice(1));
    calls.foundDone(ORG, 'Lead', rows);
    calls.foundDone(
      ORG,
      'Contact',
      rows.map((row) => ({ ...row, digest: 'other values' })),
    );
    expect(notes()).toHaveLength(1);

    calls.foundDone(ORG, 'Contact', rows);
    expect(notes()).toEqual([]);
  });

  it('are forgotten once a restore that goes on found the org ran them, and kept by one that waits for another', async () => {
    const lead = (n: number): string => `00Q${String(n).padStart(12, '0')}AAA`;
    killedDuring(journalsOf());
    void journalsOf().calls.through(
      {
        orgId: ORG,
        runId: 'rb-1',
        objectApiName: 'Lead',
        rows: [{ Id: lead(1), Email: 'a@b.test' }],
      },
      () => new Promise<never>(() => undefined),
    );
    const { calls } = journalsOf();
    const both = {
      parts: [
        { snapshotId: 'bk-1', objectApiName: 'Contact' },
        { snapshotId: 'bk-1', objectApiName: 'Lead' },
      ],
      batches: async (_snapshotId: string, objectApiName: string) => ({
        async *[Symbol.asyncIterator]() {
          if (objectApiName === 'Lead') yield [{ Id: lead(1), Email: 'lead@example.com' }];
          else yield [1, 2, 3].map((n) => ({ Id: contact(n), Email: `person${n}@example.com` }));
        },
      }),
    };

    const masked = [...MASKED, { Id: lead(1), Email: 'lead@example.com' }];
    expect(await wordsOf(calls.waitBefore(ORG, orgOf(masked).conn, both))).toContain(
      '1 Lead record(s): ',
    );
    expect(notes()).toHaveLength(2);

    expect(
      await wordsOf(calls.waitBefore(ORG, orgOf(MASKED).conn, backupOf([1, 2, 3]))),
    ).toBeUndefined();
    expect(notes()).toHaveLength(1);
  });

  it('of a restore, which sends what people typed, hold nothing a value can be tried against without the key of the machine', async () => {
    const restore = { orgId: ORG, runId: 'rb-1', objectApiName: 'Contact' };
    const never = () => new Promise<never>(() => undefined);
    void journalsOf().calls.through({ ...restore, rows: ORIGINAL, by: 'restore' }, never);

    const file = path.join(NOTES, notes()[0]);
    const held = readFileSync(file, 'utf8');
    expect(held).toContain(contact(1));
    for (const row of ORIGINAL) {
      expect(held).not.toContain(sentValuesDigest(row, ['Email']));
      expect(held).not.toContain(valueDigest(row.Email));
    }
    const key = path.join(process.env['SANDFORGE_JOURNAL_DIR'] ?? '', MACHINE_KEY_FILE);
    const kept = readFileSync(key, 'utf8');
    expect(held).not.toContain((JSON.parse(kept) as { key: string }).key);

    // Its key gone, whether the org ran the call is not known: the restore waits for it.
    const waits = () =>
      wordsOf(journalsOf().calls.waitBefore(ORG, orgOf(ORIGINAL).conn, backupOf([1, 2])));
    rmSync(key);
    expect(await waits()).toContain('2 Contact record(s): their update got no answer: ');
    writeFileSync(key, kept);
    // The org holds what the call sent: it is over, and its note goes.
    expect(await waits()).toBeUndefined();
    expect(notes()).toEqual([]);

    // A note of a version before 1.96.0, whose digests were made under none, reads as before.
    const note = JSON.parse(held) as { sent: Array<{ digest: string }> };
    note.sent.forEach((sent, i) => (sent.digest = sentValuesDigest(ORIGINAL[i], ['Email'])));
    writeFileSync(file, JSON.stringify(note));
    expect(notes()).toHaveLength(1);
    expect(await waits()).toBeUndefined();
  });

  it('of a masking and of a restore are each said, when both may still run', async () => {
    killedDuring(journalsOf());
    const restore = { orgId: ORG, runId: 'rb-1', objectApiName: 'Contact', by: 'restore' as const };
    const never = () => new Promise<never>(() => undefined);
    void journalsOf().calls.through({ ...restore, rows: ORIGINAL }, never);

    const said = await wordsOf(journalsOf().calls.waitBefore(ORG, orgOf([]).conn, backupOf([1])));
    expect(said).toContain('A masking of this org stopped');
    expect(said).toContain('A restore of this org stopped');
    expect(said?.split('Nothing was restored.')).toHaveLength(2);
    // Every word of it known to the page, which says it in its own language.
    expect(restoreHeldWords(said ?? '')?.map(({ key }) => key)).toEqual([
      'common.callsRunning.restoreMasking',
      'common.callsRunning.restoreRestore',
      'common.callsRunning.nothingRestored',
      'common.callsRunning.noAnswer',
      'common.callsRunning.noAnswer',
    ]);
  });
});

describe('a restore after another run left a call without an answer', () => {
  const killed = (by: CallerKind, going: Partial<CallGoing> = {}, runId = 'other-1'): CallsOut => {
    const run = new CallsOut({ orgId: ORG, runId, by });
    run.goes({ doing: 'update', objectApiName: 'Contact', rows: 200, ...going });
    return run;
  };

  it.each([
    ['sync', 'update', 'a Sync, 200 Contact record(s): their update got no answer'],
    ['removal', 'delete', 'the deletion of what a run wrote, 200 Contact record(s): their delete'],
  ] as const)('waits for that of a %s, by its object, and names it', async (by, doing, said) => {
    killed(by, { doing });

    const wait = await wordsOf(
      journalsOf().calls.waitBefore(ORG, orgOf(ORIGINAL).conn, backupOf([1])),
    );

    expect(wait).toMatch(
      /^A run of SandForge got no answer for a call over records of an object this backup holds, and the org may still be running it, which would come after the restored values\. Nothing was restored\. /,
    );
    expect(wait).toContain(said);
    expect(restoreHeldWords(wait ?? '')).toMatchObject([
      { key: 'common.callsRunning.restoreOther' },
      { key: 'common.callsRunning.nothingRestored' },
      {
        key: 'common.callsRunning.ofRun',
        params: {
          run: [{ key: `common.callsRunning.by.${by}` }],
          call: [{ key: 'common.callsRunning.noAnswer', params: { count: 200 } }],
        },
      },
    ]);
  });

  it('waits, in a backup that holds users, for those a run of sandforge users was setting as it was killed', async () => {
    killed('users', { objectApiName: 'User', rows: 3 });
    const { calls } = journalsOf();
    const users = {
      parts: [{ snapshotId: 'backup-1', objectApiName: 'User' }],
      batches: async () => [[{ Id: '005000000000001AAA' }]],
    } as unknown as Parameters<typeof calls.waitBefore>[2];

    const wait = await wordsOf(calls.waitBefore(ORG, orgOf([]).conn, users));

    expect(wait).toContain('a run of sandforge users, 3 User record(s): their update got no');
    expect(restoreHeldWords(wait ?? '')?.at(-1)).toMatchObject({
      key: 'common.callsRunning.ofRun',
      params: { run: [{ key: 'common.callsRunning.by.users' }] },
    });
    // A backup of the contacts goes on.
    expect(
      await wordsOf(calls.waitBefore(ORG, orgOf(ORIGINAL).conn, backupOf([1]))),
    ).toBeUndefined();
  });

  it('goes on past an insert, a call of an object it holds none of, one ten minutes old and one of the run its backup is of', async () => {
    killed('clone', { doing: 'insert' });
    killed('empty', { doing: 'delete', objectApiName: 'Lead' });
    killed('sync', {}, 'sync-of-the-backup');
    const { calls } = journalsOf();
    const records = { ...backupOf([1]), notOf: 'sync-of-the-backup' };
    expect(await wordsOf(calls.waitBefore(ORG, orgOf(ORIGINAL).conn, records))).toBeUndefined();

    killed('seed');
    expect(await wordsOf(calls.waitBefore(ORG, orgOf(ORIGINAL).conn, records))).toContain(
      'a Seed run',
    );
    vi.useFakeTimers({ now: Date.now() + 11 * 60_000, toFake: ['Date'] });
    expect(await wordsOf(calls.waitBefore(ORG, orgOf(ORIGINAL).conn, records))).toBeUndefined();
  });

  it('asks the org for the Bulk API job it is, and goes on once that has ended', async () => {
    const job = '750000000000001AAA';
    killed('load').opened('Contact', job);
    let state = 'InProgress';
    const abort = vi.fn();
    const conn = {
      ...orgOf(ORIGINAL).conn,
      bulk2: {
        job: () => ({
          check: async () => ({ id: job, state }),
          getSuccessfulResults: async () => [],
          abort,
        }),
      },
    } as unknown as Parameters<MaskingJournals['calls']['waitBefore']>[1];

    expect(await wordsOf(journalsOf().calls.waitBefore(ORG, conn, backupOf([1])))).toContain(
      `Bulk API job ${job} is still writing them`,
    );
    state = 'JobComplete';
    expect(await wordsOf(journalsOf().calls.waitBefore(ORG, conn, backupOf([1])))).toBeUndefined();
    expect(abort).not.toHaveBeenCalled();
  });

  it('goes on past a Bulk API job the org no longer holds, and names one it cannot be asked about, which a person settles', async () => {
    const job = '750000000000001AAA';
    killed('load').opened('Contact', job);
    let answers = Object.assign(new Error('no such job'), { errorCode: 'NOT_FOUND' }) as Error;
    const bulk2 = { job: () => ({ check: () => Promise.reject(answers) }) };
    const { conn } = orgOf(ORIGINAL);
    const org = { ...conn, bulk2 } as unknown as typeof conn;
    const asked = () => journalsOf().calls.waitBefore(ORG, org, backupOf([1]));

    // Lately sent, it may be queued still, whatever the org says of it.
    const early = await asked();
    expect(early?.message).toContain('could not be read back (NOT_FOUND: no such job), and is');
    expect(early).not.toHaveProperty('unreadJobs');
    vi.useFakeTimers({ now: Date.now() + 5 * 60_000, toFake: ['Date'] });
    expect(await asked()).toBeUndefined();

    answers = new Error('connect ETIMEDOUT');
    expect(await asked()).toMatchObject({ unreadJobs: [job] });
    await settleUnreadJobs([job], org as unknown as IngestJobReading);
    expect(await asked()).toBeUndefined();
  });
});
