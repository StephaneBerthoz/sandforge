import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ForgeUpdateSent } from '@sandforge/shared';

import type { IngestJobReading } from '../../core/engine/ingestJobRead.js';
import { ForgeRunStore, journalLines, memoryRunFile } from './ForgeRunStore.js';
import { laterPartOf, machineSpanOf, runPartsSaid } from './runParts.js';
import {
  landedAsSent,
  updateRowsOf,
  UpdatesKept,
  UpdatesSentRead,
  updatesKeptIn,
  updatesLanded,
} from './updatesSent.js';

const id = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;
const key = (n: number): string => id(n).slice(0, 15);
const USER = '005000000000001';
const COLLEAGUE = '005000000000077';
const JOB = '750000000000001AAA';

/** The updates of a journal, and the lines it holds of them. */
function kept() {
  const lines: string[] = [];
  const onDisk: number[] = [];
  const updates = new UpdatesKept((line, now) => {
    lines.push(line);
    if (now) onDisk.push(lines.length);
  });
  const read = () => {
    const said = new UpdatesSentRead();
    for (const line of lines) said.take(line);
    return said;
  };
  return { updates, lines, onDisk, read };
}

describe('the updates a run keeps in its journal while they are out', () => {
  it('are on the disk before they go, with a digest of what each record is sent, never the value', () => {
    const { updates, lines, onDisk, read } = kept();

    updates.goes('0.1', 'Contact', [
      { Id: id(1), ReportsToId: id(3), Phone: '+33 1 00 00 00 00' },
      { Id: id(2), ReportsToId: id(3) },
    ]);

    expect(onDisk).toEqual([1]);
    expect(lines.join()).not.toContain(id(3));
    expect(lines.join()).not.toContain('+33');
    expect(read().unanswered).toEqual(updates.unanswered);
    expect(read().unanswered.updatesSent).toMatchObject([
      {
        objectApiName: 'Contact',
        rows: [
          { fields: ['Phone', 'ReportsToId'], records: [[id(1), expect.any(String)]] },
          { fields: ['ReportsToId'], records: [[id(2), expect.any(String)]] },
        ],
      },
    ]);
  });

  it('are none once answered, which says until when the run was writing', () => {
    const { updates, read } = kept();
    const one = updates.goes('0.1', 'Contact', [{ Id: id(1), ReportsToId: id(3) }]);
    const other = updates.goes('0.2', 'Contact', [{ Id: id(2), ReportsToId: id(3) }]);

    one.answered(id(1));

    expect(read().unanswered.updatesSent?.map(({ rows }) => rows[0]?.records[0]?.[0])).toEqual([
      id(2),
    ]);
    expect(read().lastWritten).toEqual({ objectApiName: 'Contact', id: id(1) });
    other.answered();
    expect(read().unanswered).toEqual({});
    expect(updates.unanswered).toEqual({});
    // One the org wrote no record of dates none.
    expect(read().lastWritten?.id).toBe(id(1));
    expect(Date.parse(read().answeredAt ?? '')).toBeGreaterThan(0);
  });

  it('say when they went once more, and as which job', () => {
    const { updates, read } = kept();
    const call = updates.goes('0.1', 'Contact', [{ Id: id(1), ReportsToId: id(3) }]);

    call.again();
    call.opened(JOB);

    expect(read().unanswered).toEqual(updates.unanswered);
    expect(read().unanswered.updatesSent).toMatchObject([
      { lastAt: expect.stringContaining('T'), job: JOB },
    ]);
  });

  it('leave a status given back to the line that says it, and keep it for the window of the run', () => {
    const { updates, lines, read } = kept();

    const call = updates.goes('0.1', 'Order', [{ Id: id(1), Status: 'Activated' }]);

    expect(lines).toEqual([]);
    expect(updates.unanswered).toEqual({
      statusesSent: [
        {
          objectApiName: 'Order',
          id: id(1),
          status: 'Activated',
          at: expect.stringContaining('T'),
        },
      ],
    });
    call.answered();
    expect(updates.unanswered).toEqual({});
    // The run was writing until then all the same.
    expect(read().answeredAt).toBeDefined();
    expect(read().unanswered).toEqual({});
  });

  it('tell a status given back as any other value, dated by the clock given, for a journal with no line of its own for it', () => {
    const lines: string[] = [];
    const updates = new UpdatesKept((line) => void lines.push(line), {
      statusesToo: true,
      now: () => new Date('2026-10-13T10:00:04.000Z'),
    });
    updates.goes('1', 'Order', [{ Id: id(1), Status: 'Activated' }]);

    expect(updates.unanswered).toEqual({
      updatesSent: [
        {
          objectApiName: 'Order',
          at: '2026-10-13T10:00:04.000Z',
          rows: [{ fields: ['Status'], records: [[id(1), expect.any(String)]] }],
        },
      ],
    });
    const said = new UpdatesSentRead();
    for (const line of lines) said.take(line);
    expect(said.unanswered).toEqual(updates.unanswered);
  });

  it('are read past a line cut as it was written', () => {
    const { updates, lines, read } = kept();
    updates.goes('0.1', 'Contact', [{ Id: id(1), ReportsToId: id(3) }]);
    lines[0] = lines[0]?.slice(0, -6) ?? '';

    expect(read().unanswered).toEqual({});
    expect(new UpdatesSentRead().take('["c","a","b","Contact"]')).toBe(false);
  });
});

describe('the digest of what an update sends', () => {
  const relation = '07k000000000001AAA';
  const TYPED = { Id: relation, Roles: 'Treasurer', IsActive: true };
  /** Which of the records of `rows` hold what they were sent, read back as `held`. */
  const heldOf = async (
    rows: ReturnType<typeof updateRowsOf>,
    held: Record<string, unknown>,
  ): Promise<string[]> => {
    const read = { LastModifiedDate: '2026-10-13T10:00:08.000Z', LastModifiedById: USER, ...held };
    const org = { query: async () => ({ totalSize: 1, records: [read] }) };
    const window = { from: 0, until: Date.parse('2026-10-13T11:00:00.000Z') };
    const asked = { objectApiName: 'AccountContactRelation', rows };
    return [...(await landedAsSent(org, asked, USER, window)).keys()];
  };
  /** Runs `act` on a machine that has made no key yet. */
  async function onAnotherMachine<T>(act: () => Promise<T>): Promise<T> {
    const home = mkdtempSync(join(tmpdir(), 'updates-sent-'));
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(home, 'journals'));
    try {
      return await act();
    } finally {
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  }

  it('is made under the key of the machine for a value someone typed, and tells the record that holds it', async () => {
    const rows = updateRowsOf([TYPED]);
    const tried = (value: string): string =>
      createHash('sha256')
        .update(
          JSON.stringify([
            ['IsActive', 'true'],
            ['Roles', value],
          ]),
        )
        .digest('hex');

    const [, digest] = rows[0]?.records[0] ?? ['', ''];
    // Tried without the key, the right value gives another digest.
    expect(digest.slice(0, 16)).not.toBe(tried('Treasurer').slice(0, 16));
    expect(digest).toMatch(/^k/);
    expect(await heldOf(rows, TYPED)).toEqual([relation.slice(0, 15)]);
    expect(await heldOf(rows, { ...TYPED, Roles: 'Secretary' })).toEqual([]);
  });

  it('tells no record on a machine that does not hold that key: what it was sent stays as changed since', async () => {
    const rows = updateRowsOf([TYPED]);

    expect(await onAnotherMachine(() => heldOf(rows, TYPED))).toEqual([]);
  });

  it('is told on any machine for ids, flags and a status, which nobody typed', async () => {
    const link = { Id: id(1), ReportsToId: id(3), IsActive: false, OwnerId: null };
    const rows = updateRowsOf([link]);

    expect(rows[0]?.records[0]?.[1]).toMatch(/^[0-9a-f]{16}$/);
    expect(await onAnotherMachine(() => heldOf(rows, link))).toEqual([key(1)]);
    // Fifteen letters are a word as well as an id.
    expect(updateRowsOf([{ Id: id(1), Name: 'Antidisestablis' }])[0]?.records[0]?.[1]).toMatch(
      /^k/,
    );
  });

  it('is kept for no record sent a typed value where the disk keeps no key', () => {
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(process.execPath, 'journals'));
    try {
      expect(updateRowsOf([TYPED])).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('the updates of a run sent through its writes', () => {
  /** A run's writes, whose update ends as `end` says; what its journal has open after. */
  async function sent(
    end: (options?: { onOpened?: (job: string) => void }) => Promise<unknown>,
    property: 'updateRecords' | 'bulkWriteRecords' = 'updateRecords',
  ) {
    const { updates } = kept();
    const onOpened = vi.fn();
    const deps = {
      updateRecords: async (..._args: unknown[]) => end(),
      bulkWriteRecords: async (...args: unknown[]) =>
        end(args[4] as { onOpened?: (job: string) => void }),
    };
    const writes = updatesKeptIn(deps, () => ({
      updating: (object, records) => updates.goes('0.1', object, records),
    }));
    const rows = [{ Id: id(1), ReportsToId: id(3) }];
    const call =
      property === 'updateRecords'
        ? writes.updateRecords('tgt', 'Contact', rows)
        : writes.bulkWriteRecords('tgt', 'Contact', 'update', rows, { onOpened });
    const answer = await call.catch((err: unknown) => (err as Error).message);
    return { answer, open: updates.unanswered.updatesSent, onOpened };
  }
  const refused = (code: string): Error => Object.assign(new Error(code), { code });

  it.each([
    ['answered', async () => 'taken', 'taken'],
    ['that never left', () => Promise.reject(refused('ECONNREFUSED')), 'ECONNREFUSED'],
  ])('are closed when they are %s', async (_what, end, answer) => {
    expect(await sent(end)).toMatchObject({ answer, open: undefined });
  });

  it('stay open when the answer is lost', async () => {
    const { answer, open } = await sent(() => Promise.reject(refused('ECONNRESET')));

    expect(answer).toBe('ECONNRESET');
    expect(open).toHaveLength(1);
  });

  it('stay open as a job the org opened, by its id, and not as one it never did', async () => {
    const opened = await sent((options) => {
      options?.onOpened?.(JOB);
      return Promise.reject(new Error('the job is read no more'));
    }, 'bulkWriteRecords');

    expect(opened.open).toMatchObject([{ job: JOB }]);
    expect(opened.onOpened).toHaveBeenCalledWith(JOB);
    const never = await sent(() => Promise.reject(new Error('no job')), 'bulkWriteRecords');
    expect(never.open).toBeUndefined();
  });

  it('leave the other writes, and a run that keeps no journal, as they are', async () => {
    const write = vi.fn(async (..._args: unknown[]) => 'taken');
    const deps = { insertRecords: write, updateRecords: write, bulkWriteRecords: write };
    const updating = vi.fn();
    const writes = updatesKeptIn(deps, () => ({ updating }));

    await writes.insertRecords('tgt', 'Contact', [{}]);
    await writes.bulkWriteRecords('tgt', 'Contact', 'insert', [{}], {});
    await updatesKeptIn(deps, () => undefined).updateRecords('tgt', 'Contact', [{ Id: id(1) }]);

    expect(updating).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledTimes(3);
  });
});

describe('a part of a run killed during an update', () => {
  it('goes with it into its removal, its end the last update answered, not that one', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const at = (time: string): Date => new Date(`2026-10-13T${time}.000Z`);
      const file = memoryRunFile(
        `${JSON.stringify({ run: { journalId: 'j', targetOrgId: 'tgt', startedAt: at('10:00:00') } })}\n`,
      );
      const store = ForgeRunStore.open(file);
      store.beginPart(at('10:00:00'));
      store.sent('Contact', [], [], at('10:00:02'));
      vi.setSystemTime(at('10:00:40'));
      const answered = store.updating('Contact', [{ Id: id(1), ReportsToId: id(3) }]);
      vi.setSystemTime(at('10:00:41'));
      answered.answered();
      vi.setSystemTime(at('10:00:42'));
      store.updating('Contact', [{ Id: id(2), ReportsToId: id(3) }]);
      async function* lines(): AsyncGenerator<string> {
        for (const { text } of journalLines(file)) yield text;
      }

      const [part] = await runPartsSaid(lines());

      expect(part?.endedAt).toBe(at('10:00:41').toISOString());
      const updatesSent = [{ objectApiName: 'Contact', at: at('10:00:42').toISOString() }];
      expect(part && machineSpanOf(part)?.updatesSent).toMatchObject(updatesSent);
      expect(part && laterPartOf(part)?.updatesSent).toMatchObject(updatesSent);
      expect(store.updatesUnanswered.updatesSent).toMatchObject(updatesSent);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('what an update no line answers left in the org', () => {
  const SENT = '2026-10-13T10:00:04.000Z';
  const LANDED = '2026-10-13T10:00:08.000Z';
  /** When the user the run wrote as, back in the org, typed in another field. */
  const BACK = '2026-10-13T10:05:30.000Z';

  /** An update of the first `n` contacts, all given the same manager. */
  function update(n: number, more: Partial<ForgeUpdateSent> = {}): ForgeUpdateSent {
    const { updates } = kept();
    const rows = Array.from({ length: n }, (_, i) => ({ Id: id(i + 1), ReportsToId: id(900) }));
    updates.goes('0.1', 'Contact', rows);
    const [sent] = updates.unanswered.updatesSent ?? [];
    if (!sent) throw new Error('no update');
    return { ...sent, at: SENT, ...more };
  }

  /** What `held` says of the contacts, each as the update left it unless told. */
  const rowOf = (n: number, more: Record<string, unknown> = {}) => ({
    Id: id(n),
    ReportsToId: id(900),
    LastModifiedDate: LANDED,
    LastModifiedById: `${USER}AAA`,
    ...more,
  });

  /** Which of `asked`, by number and date, the update left so, of an org that holds `held`. */
  async function leftBy(
    held: ReadonlyArray<Record<string, unknown>>,
    asked: ReadonlyArray<readonly [number, string]>,
    sent = update(2),
    more: {
      aheadMs?: number;
      user?: string;
      jobs?: IngestJobReading;
      refuses?: boolean;
    } = {},
  ): Promise<number[]> {
    const landed = await updatesLanded(
      {
        query: async () => {
          if (more.refuses) throw new Error('INVALID_FIELD');
          return { totalSize: held.length, records: [...held] };
        },
      },
      more.jobs,
      [{ sent: [sent], aheadMs: more.aheadMs ?? 0 }],
      async () => ('user' in more ? more.user : USER),
    );
    return asked.flatMap(([n, date]) => (landed?.left(key(n), Date.parse(date)) ? [n] : []));
  }
  const both = [
    [1, LANDED],
    [2, LANDED],
  ] as const;

  it('is each record it was sent, holding what it was sent, and what the org dated in that save', async () => {
    const landed = [rowOf(1), rowOf(2)];

    expect(await leftBy(landed, both)).toEqual([1, 2]);
    // The account whose total the org recalculated in that save.
    expect(await leftBy(landed, [[7, LANDED]])).toEqual([7]);
    expect(await leftBy(landed, [[7, '2026-10-13T10:00:50.000Z']])).toEqual([]);
  });

  it.each<[string, Record<string, unknown>]>([
    ['given another value since', { ReportsToId: id(901) }],
    ['emptied since', { ReportsToId: null }],
    ['changed since by someone else', { LastModifiedById: `${COLLEAGUE}AAA` }],
    [
      'changed since, by the user it wrote as, well after the others of the call',
      { LastModifiedDate: '2026-10-13T10:01:30.000Z' },
    ],
    ['changed before the call went', { LastModifiedDate: '2026-10-13T09:58:00.000Z' }],
    ['dated later than the call could last', { LastModifiedDate: '2026-10-13T10:15:00.000Z' }],
  ])('is not a record %s', async (_what, more) => {
    const date = String(more['LastModifiedDate'] ?? LANDED);

    expect(
      await leftBy(
        [rowOf(1), rowOf(2, more)],
        [
          [1, LANDED],
          [2, date],
        ],
      ),
    ).toEqual([1]);
  });

  it.each<[string, ForgeUpdateSent, ReadonlyArray<readonly [number, string]>, number[]]>([
    ['a record alone in its call', update(1), [[1, BACK]], []],
    [
      'each record of a call',
      update(2),
      [
        [1, BACK],
        [2, '2026-10-13T10:05:33.000Z'],
      ],
      [],
    ],
    [
      'one of a call sent again',
      update(2, { lastAt: '2026-10-13T10:00:30.000Z' }),
      [
        [1, '2026-10-13T10:00:32.000Z'],
        [2, BACK],
      ],
      [1],
    ],
    [
      'the one of a call sent again',
      update(1, { lastAt: '2026-10-13T10:00:30.000Z' }),
      [[1, BACK]],
      [],
    ],
  ])(
    'is not %s that the user it wrote as came back to minutes after',
    async (_what, sent, asked, left) => {
      const held = asked.map(([n, LastModifiedDate]) => rowOf(n, { LastModifiedDate }));

      expect(await leftBy(held, asked, sent)).toEqual(left);
      // Nor is what the org dated with that change the update's.
      expect(await leftBy(held, [[7, BACK]], sent)).toEqual([]);
    },
  );

  it('is the record alone in its call the org dated as it went, the first time or the last', async () => {
    const again = update(1, { lastAt: '2026-10-13T10:03:00.000Z' });
    for (const date of [LANDED, '2026-10-13T10:03:15.000Z']) {
      expect(await leftBy([rowOf(1, { LastModifiedDate: date })], [[1, date]], again)).toEqual([1]);
    }
    const between = '2026-10-13T10:01:30.000Z';
    expect(await leftBy([rowOf(1, { LastModifiedDate: between })], [[1, between]], again)).toEqual(
      [],
    );
  });

  it('is nothing where the org does not let it be read, or says of no user', async () => {
    const landed = [rowOf(1), rowOf(2)];

    expect(await leftBy(landed, both, update(2), { refuses: true })).toEqual([]);
    expect(await leftBy(landed, both, update(2), { user: undefined })).toEqual([]);
  });

  it('is read against when it went on the org’s clock, the last time it did', async () => {
    const landed = [rowOf(1), rowOf(2)];

    // A machine an hour behind the org.
    const behind = update(2, { at: '2026-10-13T09:00:04.000Z' });
    expect(await leftBy(landed, both, behind)).toEqual([]);
    expect(await leftBy(landed, both, behind, { aheadMs: 3_600_000 })).toEqual([1, 2]);
    const again = update(2, { at: '2026-10-13T09:45:00.000Z', lastAt: SENT });
    expect(await leftBy(landed, both, again)).toEqual([1, 2]);
  });

  it('is, of a Bulk API job, what it wrote until the org ended it, and nothing of one not read', async () => {
    const landed = [
      rowOf(1),
      rowOf(2, { LastModifiedDate: '2026-10-13T10:25:00.000Z' }),
      rowOf(3, { LastModifiedDate: '2026-10-13T10:40:00.000Z' }),
    ];
    const asked = [
      [1, LANDED],
      [2, '2026-10-13T10:25:00.000Z'],
      [3, '2026-10-13T10:40:00.000Z'],
    ] as const;
    const jobs: IngestJobReading = {
      bulk2: {
        job: () => ({
          check: async () => ({
            state: 'JobComplete',
            numberRecordsProcessed: 3,
            systemModstamp: '2026-10-13T10:25:00.000Z',
          }),
          getSuccessfulResults: async () => [],
          abort: async () => undefined,
        }),
      },
    };

    expect(await leftBy(landed, asked, update(3, { job: JOB }), { jobs })).toEqual([1, 2]);
    expect(await leftBy(landed, asked, update(3, { job: JOB }))).toEqual([]);
  });

  it('asks the org nothing of a run whose every update was answered', async () => {
    const query = vi.fn();

    expect(
      await updatesLanded({ query }, undefined, [{ sent: undefined, aheadMs: 0 }], query),
    ).toBeUndefined();
    expect(query).not.toHaveBeenCalled();
  });
});
