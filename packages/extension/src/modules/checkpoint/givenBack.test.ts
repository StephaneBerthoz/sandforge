import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { paced } from '../../test/runnerPace.js';
import {
  COLLEAGUE,
  T0,
  account,
  changedSince,
  clock,
  contact,
  previewed,
  removeTaken,
  resultOf,
  rewound,
  stoppedAfter,
  taken,
  type Taken,
} from '../../test/rewindTestOrg.js';
import { MEMORY_ORG_USER, type MemoryRow } from '../../test/memoryRemovalOrg.js';
import { GIVEN_BACK_FILE, GivenBack, asGivenBack, givenBackOfRewind } from './givenBack.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * What a rewind gave back: what it writes beside its journal, read against the
 * memory org after a rewind, and what a removal handed the list reads.
 */

let dir: string;

beforeEach(() => {
  clock.now = T0;
  dir = mkdtempSync(join(tmpdir(), 'sandforge-given-back-'));
});

afterEach(() => {
  removeTaken();
  rmSync(dir, { recursive: true, force: true });
  vi.mocked(getJsforceConnection).mockReset();
});

const APPLIED = '2026-10-22T09:00:00.000Z';
const REWOUND = '2026-10-22T10:00:00.000Z';
const LATER = '2026-10-22T11:00:00.000Z';
const MOST_LATE = '2026-10-22T12:00:00.000Z';

/** A list, read from the lines a test gives. */
async function listOf(...lines: unknown[]): Promise<GivenBack> {
  const file = join(dir, `${Math.random()}.ndjson`);
  writeFileSync(file, lines.map((line) => `${JSON.stringify(line)}\n`).join(''));
  const list = await GivenBack.read(file);
  if (list === undefined) throw new Error('no list');
  return list;
}

/** An account's row as a removal reads it. */
const row = (n: number, at: string, by = MEMORY_ORG_USER): Record<string, unknown> => ({
  Id: account(n),
  CreatedDate: APPLIED,
  LastModifiedDate: at,
  LastModifiedById: by,
});

const givenBack = (n: number, was = APPLIED, now = REWOUND): Record<string, string> => ({
  id: account(n),
  was,
  wasBy: MEMORY_ORG_USER,
  now,
  nowBy: MEMORY_ORG_USER,
});

describe('the list of what a rewind gave back', () => {
  it('reads a record of it as it was before the rewind, as long as the rewind’s write is the last on it', async () => {
    const list = await listOf(givenBack(1));

    expect(list.asBefore(row(1, REWOUND))).toEqual(row(1, APPLIED));
    // Dated later, or by someone else in the rewind's own second, it is theirs.
    expect(list.asBefore(row(1, LATER))).toEqual(row(1, LATER));
    expect(list.asBefore(row(1, REWOUND, COLLEAGUE))).toEqual(row(1, REWOUND, COLLEAGUE));
    // One the rewind did not give back is read as it is.
    expect(list.asBefore(row(2, REWOUND))).toEqual(row(2, REWOUND));
  });

  it('reads one whose user the query did not ask, and one named by its 15 characters, by its date', async () => {
    const list = await listOf(givenBack(1));

    expect(list.asBefore({ Id: account(1).slice(0, 15), LastModifiedDate: REWOUND })).toEqual({
      Id: account(1).slice(0, 15),
      LastModifiedDate: APPLIED,
    });
    // A row with no date, or no Id, says nothing to read otherwise.
    expect(list.asBefore({ Id: account(1) })).toEqual({ Id: account(1) });
    expect(list.asBefore({ expr0: 3 })).toEqual({ expr0: 3 });
    expect(list.asBefore(null)).toBeNull();
  });

  it('reads as someone’s change one the checkpoint held with that change in it', async () => {
    const list = await listOf({ ...givenBack(1, LATER, MOST_LATE), wasBy: COLLEAGUE });

    expect(list.asBefore(row(1, MOST_LATE))).toEqual(row(1, LATER, COLLEAGUE));
  });

  it('keeps the first date of a record two rewinds gave back, the second to a checkpoint taken after the first', async () => {
    const list = await listOf(givenBack(1), givenBack(2));
    // The first account's checkpoint held the date the first rewind left on it; the
    // second's, a date someone gave it in between.
    list.add(await listOf(givenBack(1, REWOUND, MOST_LATE), givenBack(2, LATER, MOST_LATE)));

    expect(list.size).toBe(2);
    expect(list.asBefore(row(1, MOST_LATE))).toEqual(row(1, APPLIED));
    expect(list.asBefore(row(2, MOST_LATE))).toEqual(row(2, LATER));
  });

  it('is written whole and its owner’s alone, and reads back the same, its spans once each', async () => {
    const span = { first: REWOUND, last: LATER, userId: MEMORY_ORG_USER };
    const list = await listOf({ span }, givenBack(1));
    list.add(await listOf({ span }, givenBack(2)));
    const file = join(dir, GIVEN_BACK_FILE);

    await list.write(file);

    const read = await GivenBack.read(file);
    expect(read?.size).toBe(2);
    expect(read?.spans).toEqual([span]);
    expect(read?.asBefore(row(2, REWOUND))).toEqual(row(2, APPLIED));
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('is none without its file, and refused whole when a line of it does not read', async () => {
    expect(await GivenBack.read(join(dir, 'none.ndjson'))).toBeUndefined();
    await expect(
      listOf(givenBack(1), { id: 'not an id', was: APPLIED, now: LATER }),
    ).rejects.toThrow();
  });
});

/** The lines a rewind left beside its journal: the records by Id, and its spans. */
function linesOf(t: Taken, rewindId: string | undefined) {
  if (rewindId === undefined) throw new Error('no rewind');
  const lines = readFileSync(givenBackOfRewind(t.folder, rewindId), 'utf8')
    .split('\n')
    .filter((text) => text !== '')
    .map((text) => JSON.parse(text) as Record<string, unknown>);
  return {
    records: new Map(lines.flatMap((line) => ('id' in line ? [[String(line['id']), line]] : []))),
    spans: lines.flatMap((line) => ('span' in line ? [line['span']] : [])),
  };
}

const live = (t: Taken, objectApiName: string, id: string): MemoryRow => {
  const found = t.org.all(objectApiName).find((held) => held.Id === id);
  if (found === undefined) throw new Error(`no ${objectApiName} ${id}`);
  return found;
};

describe('what a rewind writes of what it gave back', () => {
  it('lists the records given back and brought back, each with its dates before and after, and when the rewind ran', async () => {
    const t = await taken();
    // The account renamed since, the one deleted, and the two contacts that went and came with it.
    const given: ReadonlyArray<readonly [object: string, id: string]> = [
      ['Account', account(1)],
      ['Account', account(2)],
      ['Contact', contact(1)],
      ['Contact', contact(2)],
    ];
    const dateOf = ([object, id]: readonly [string, string]): number =>
      Date.parse(String(live(t, object, id).LastModifiedDate));
    const before = given.map(dateOf);
    changedSince(t.org);
    const diff = await previewed(t);

    const result = resultOf(await rewound(t, diff.previewId));

    expect(result.status).toBe('success');
    const { records, spans } = linesOf(t, result.rewindId);
    // Those no one touched are in no list, nor are those the rewind deleted.
    expect([...records.keys()].sort()).toEqual(given.map(([, id]) => id));
    expect(given.map(([, id]) => Date.parse(String(records.get(id)?.['was'])))).toEqual(before);
    expect(given.map(([, id]) => Date.parse(String(records.get(id)?.['now'])))).toEqual(
      given.map(dateOf),
    );
    expect(spans).toContainEqual({
      first: expect.any(String),
      last: expect.any(String),
      userId: MEMORY_ORG_USER,
    });
  });

  it('lists no record someone changed while it ran: that change is theirs', async () => {
    const t = await taken();
    changedSince(t.org);
    t.org.edit('Account', account(3), { Industry: 'Retail' }, COLLEAGUE);
    const diff = await previewed(t);
    let changed = false;
    const undelete = async (ids: string[]): Promise<unknown> => {
      if (!changed) {
        changed = true;
        t.org.edit('Account', account(3), { Industry: 'Mining' }, COLLEAGUE);
      }
      return t.org.undelete(ids);
    };

    const result = resultOf(await rewound(t, diff.previewId, { deps: { undelete } }));

    expect(result.status).toBe('unstable');
    const listed = [...linesOf(t, result.rewindId).records.keys()];
    expect(listed).toContain(account(1));
    expect(listed).not.toContain(account(3));
  });

  it('lists no record someone wrote the checkpoint’s value back into: the last write on it is theirs', async () => {
    const t = await taken();
    const industry = live(t, 'Account', account(3)).Industry;
    changedSince(t.org);
    t.org.edit('Account', account(3), { Industry: 'Retail' }, COLLEAGUE);
    t.org.edit('Account', account(3), { Industry: industry }, COLLEAGUE);
    const diff = await previewed(t);

    const result = resultOf(await rewound(t, diff.previewId));

    expect([...linesOf(t, result.rewindId).records.keys()]).not.toContain(account(3));
  });

  it(
    'lists what a part of it stopped gave back too, wherever it was stopped, once it is taken up',
    async () => {
      const whole = await taken();
      changedSince(whole.org);
      const wholeDiff = await previewed(whole);
      const through = resultOf(await rewound(whole, wholeDiff.previewId));
      const asked = [...linesOf(whole, through.rewindId).records.keys()].sort();
      expect(asked.length).toBeGreaterThanOrEqual(4);

      for (let at = 3; at <= through.apiRequests.used; at += 3) {
        const t = await taken();
        changedSince(t.org);
        const diff = await previewed(t);
        const controller = new AbortController();
        const stopping = stoppedAfter(t.org, at, controller);
        await rewound(t, diff.previewId, {
          deps: {
            org: stopping,
            undelete: (ids) => stopping.undelete(ids),
            signal: controller.signal,
          },
        }).catch(() => undefined);

        const again = resultOf(await rewound(t, diff.previewId));

        expect(again.status, `at ${at}`).toBe('success');
        expect([...linesOf(t, again.rewindId).records.keys()].sort(), `at ${at}`).toEqual(asked);
      }
    },
    paced(60_000),
  );
});

describe('the org a removal reads, what a rewind gave back in hand', () => {
  const orgOf = () => ({
    asked: [] as string[],
    query(soql: string) {
      this.asked.push(soql);
      return Promise.resolve({ records: [row(1, REWOUND), row(2, LATER)], done: true });
    },
    queryDeleted(soql: string) {
      this.asked.push(soql);
      return Promise.resolve({ records: [row(1, REWOUND)] });
    },
    destroy(objectApiName: string) {
      this.asked.push(`delete ${objectApiName}`);
      return Promise.resolve([]);
    },
  });

  it('answers every query with those records as they were, and the rest of the answer and of the org as they are', async () => {
    const span = { first: REWOUND, last: LATER, userId: MEMORY_ORG_USER };
    const list = await listOf({ span }, givenBack(1), givenBack(2));
    const org = orgOf();
    const read = vi.fn(async () => list);
    const asked = asGivenBack(org as never, read) as unknown as ReturnType<typeof orgOf> & {
      givenBackSpans(): Promise<unknown>;
    };

    expect(await asked.query('SELECT Id FROM Account')).toEqual({
      records: [row(1, APPLIED), row(2, LATER)],
      done: true,
    });
    expect(await asked.queryDeleted('SELECT Id FROM Account')).toEqual({
      records: [row(1, APPLIED)],
    });
    await asked.destroy('Account');
    expect(await asked.givenBackSpans()).toEqual([span]);
    expect(org.asked).toEqual([
      'SELECT Id FROM Account',
      'SELECT Id FROM Account',
      'delete Account',
    ]);
  });

  it('is the org itself with no list to read, and reads as the org does when there is none', async () => {
    const org = orgOf();
    expect(asGivenBack(org as never, undefined)).toBe(org);

    const none = asGivenBack(org as never, async () => undefined) as unknown as ReturnType<
      typeof orgOf
    > & { givenBackSpans(): Promise<unknown> };
    expect((await none.query('SELECT Id FROM Account')).records).toEqual([
      row(1, REWOUND),
      row(2, LATER),
    ]);
    expect(await none.givenBackSpans()).toEqual([]);
  });
});
