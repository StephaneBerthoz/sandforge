import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MEMORY_ORG_USER } from '../../test/memoryRemovalOrg';
import { MemoryRestoreOrg } from '../../test/memoryRestoreOrg';
import { MOVED_DATES_FOLDER, MovedDates, READS_AT_MOST, datesIn } from './movedDates';
import { noteStorageBegun, noteStorageWritten, storageWrittenDirOf } from './storageWritten';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const ORG = '00D000000000001AAA';
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const COLLEAGUE = fakeId('005', 77);
const ACCOUNT = fakeId('001', 1);
const OPPORTUNITY = fakeId('006', 1);
const CONTACT = fakeId('003', 1);
const REPORT = fakeId('003', 2);
const FILE = fakeId('069', 1);

/** An hour ago, to the second, as the org dates. */
const WRITTEN = new Date(Math.floor(Date.now() / 1000) * 1000 - 3_600_000).toISOString();
const list = (): string =>
  join(dirname(storageWrittenDirOf()), MOVED_DATES_FOLDER, `${ORG.slice(0, 15)}.ndjson`);
const kept = (): Array<Record<string, string>> =>
  existsSync(list())
    ? readFileSync(list(), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as Record<string, string>)
    : [];

let org: MemoryRestoreOrg;

const lookup = (name: string, to: string) => ({
  name,
  label: name,
  type: 'reference',
  referenceTo: [to],
});
const line = (n: number, opportunity = OPPORTUNITY): Record<string, unknown> => ({
  OpportunityId: opportunity,
  Quantity: n,
});

beforeEach(() => {
  org = new MemoryRestoreOrg(
    {
      Contact: [{ childSObject: 'Contact', field: 'ReportsToId' }],
      Opportunity: [{ childSObject: 'OpportunityLineItem', field: 'OpportunityId' }],
    },
    // Its clock is this machine's, moved with it by a test.
    { now: () => Date.now() },
  );
  org.changeSchema('OpportunityLineItem', [lookup('OpportunityId', 'Opportunity')]);
  org.changeSchema('Contact', [
    lookup('AccountId', 'Account'),
    lookup('ReportsToId', 'Contact'),
    lookup('OwnerId', 'User'),
  ]);
  const by = { LastModifiedById: MEMORY_ORG_USER };
  org.add('Account', { Id: ACCOUNT, ...by }, WRITTEN);
  org.add('Opportunity', { Id: OPPORTUNITY, AccountId: ACCOUNT, ...by }, WRITTEN);
  org.add('OpportunityLineItem', { Id: fakeId('00k', 1), OpportunityId: OPPORTUNITY }, WRITTEN);
  org.datesAbove.set('OpportunityLineItem', ['OpportunityId']);
  noteStorageWritten(ORG, { Account: 1, Opportunity: 1 }, { over: [] });
});

afterEach(() => void vi.useRealTimers());

/** The dates the org says of an opportunity, read as a removal does. */
async function dateRead(id = OPPORTUNITY, dates = datesIn(ORG)): Promise<unknown> {
  const { records } = await dates
    .reading(org)
    .query(`SELECT Id, LastModifiedDate, LastModifiedById FROM Opportunity WHERE Id IN ('${id}')`);
  return (records[0] as Record<string, unknown>).LastModifiedDate;
}

describe('a run that writes under the records of another', () => {
  it('keeps the date its line moved of an opportunity, which reads by the one it had', async () => {
    const writer = datesIn(ORG, 'mine').writing(org, org);
    await writer.create('OpportunityLineItem', [line(1), line(2)]);

    const [{ LastModifiedDate: now }] = org.all('Opportunity');
    expect(now).not.toBe(WRITTEN);
    expect(kept()).toEqual([
      { id: OPPORTUNITY, was: WRITTEN, wasBy: MEMORY_ORG_USER, now, nowBy: MEMORY_ORG_USER },
    ]);
    expect(await dateRead()).toBe(WRITTEN);
  });

  it('keeps it of the account the opportunity is summed in too, where the org dates it', async () => {
    org.datesAbove.set('Opportunity', ['AccountId']);
    await datesIn(ORG, 'mine')
      .writing(org, org)
      .create('OpportunityLineItem', [line(1)]);

    expect(kept().map(({ id }) => id)).toEqual([OPPORTUNITY, ACCOUNT]);
  });

  it("does the same through a seed's insert, and through an update and a delete", async () => {
    const dates = datesIn(ORG, 'mine');
    const insert = dates.inserting(org, async (_orgId, objectApiName, rows) => {
      const made = (await org.create(objectApiName, rows)) as Array<{ id: string }>;
      return { successIds: made.map(({ id }) => id), errors: [] } as never;
    });
    await insert(ORG, 'OpportunityLineItem', [line(1)], 200);
    expect(kept()).toHaveLength(1);

    org.touch('Opportunity', OPPORTUNITY, WRITTEN);
    await dates.watching(org).destroy('OpportunityLineItem', [fakeId('00k', 1)]);
    expect(kept()).toHaveLength(2);
    expect(await dateRead()).toBe(WRITTEN);
  });

  it('keeps nothing of a record it made itself, nor of one a colleague changes meanwhile', async () => {
    const writer = datesIn(ORG, 'mine').writing(org, org);
    const [mine] = (await writer.create('Opportunity', [{ AccountId: ACCOUNT }])) as Array<{
      id: string;
    }>;
    await writer.create('OpportunityLineItem', [line(1, mine.id)]);
    expect(kept()).toEqual([]);

    const create = org.create.bind(org);
    vi.spyOn(org, 'create').mockImplementation(async (objectApiName, rows) => {
      const answer = await create(objectApiName, rows);
      org.edit('Opportunity', OPPORTUNITY, { Name: 'Theirs' }, COLLEAGUE);
      return answer;
    });
    await writer.create('OpportunityLineItem', [line(2)]);
    expect(kept()).toEqual([]);
  });

  it('answers as the org does, a write that throws included, and still keeps what it dated', async () => {
    const create = org.create.bind(org);
    vi.spyOn(org, 'create').mockImplementation(async (objectApiName, rows) => {
      await create(objectApiName, rows);
      throw new Error('socket hang up');
    });
    const writer = datesIn(ORG, 'mine').writing(org, org);

    await expect(writer.create('OpportunityLineItem', [line(1)])).rejects.toThrow('socket hang up');
    expect(kept()).toHaveLength(1);
  });
});

describe('a write of three minutes, the records it goes under changed meanwhile', () => {
  const byHand = (id = OPPORTUNITY) => org.edit('Opportunity', id, { Name: 'Theirs' });
  type Acts = ReadonlyArray<readonly [second: number, act: () => unknown]>;

  /** What a write lasting three minutes answers, its rows written at `second`, while `acts` go on beside it. */
  const lasting = (second: number, write: () => Promise<unknown>, acts: Acts) => () =>
    new Promise((answer) => {
      let answered: unknown;
      for (const [at, act] of [...acts, [second, () => (answered = write())] as const]) {
        setTimeout(act, at * 1000);
      }
      setTimeout(() => answer(answered), 180_000);
    });
  const through = async (write: Promise<unknown>): Promise<unknown> => {
    await vi.advanceTimersByTimeAsync(181_000);
    return write;
  };
  /** Lines made by a job, `second` seconds after it began. */
  const job = (second: number, acts: Acts, rows = [line(1)]) => {
    vi.useFakeTimers({ now: Date.now() });
    const insert = lasting(second, () => org.create('OpportunityLineItem', rows), acts);
    const writer = datesIn(ORG, 'mine').writing(org, { insert } as {
      insert: (...sent: unknown[]) => Promise<unknown>;
    });
    return through(writer.insert('OpportunityLineItem', rows));
  };

  it('keeps the date of the row under each, and of no other', async () => {
    const other = fakeId('006', 2);
    org.add('Opportunity', { Id: other, LastModifiedById: MEMORY_ORG_USER }, WRITTEN);
    await job(100, [[40, () => byHand(other)]], [line(1), line(2, other)]);

    expect(kept()).toEqual([expect.objectContaining({ id: OPPORTUNITY, was: WRITTEN })]);
  });

  it.each([
    ['before the row that dates it', 100, 40, true],
    ['after the row that dates it', 40, 100, true],
    ['before a row that dates nothing', 100, 40, false],
    ['after a row that dates nothing', 40, 100, false],
  ])('keeps none of one its own login edits %s', async (_when, second, edited, dates) => {
    if (!dates) org.datesAbove.clear();
    await job(second, [[edited, byHand]]);

    expect(org.all('OpportunityLineItem')).toHaveLength(2);
    expect(kept()).toEqual([]);
  });

  it('reads every record its login dated meanwhile, two thousand at a time', async () => {
    const last = fakeId('006', 9_999);
    org.add('Opportunity', { Id: last, LastModifiedById: MEMORY_ORG_USER }, WRITTEN);
    const many = Array.from({ length: 2_000 }, (_, n) => fakeId('006', n + 10));
    const others = () => {
      for (const Id of many) org.add('Opportunity', { Id, LastModifiedById: MEMORY_ORG_USER });
      byHand(last);
    };
    await job(100, [[40, others]], [line(1), line(2, last)]);

    expect(kept().map(({ id }) => id)).toEqual([OPPORTUNITY]);
  });

  it.each([
    ['keeps the date a delete gave it', 100, [], 1],
    ['keeps none of one its own login edits after the delete', 40, [[100, byHand]], 0],
  ] as ReadonlyArray<[string, number, Acts, number]>)('%s', async (_what, second, acts, lines) => {
    vi.useFakeTimers({ now: Date.now() });
    const destroy = org.destroy.bind(org);
    const ids = [fakeId('00k', 1)];
    vi.spyOn(org, 'destroy').mockImplementation(
      lasting(second, () => destroy('OpportunityLineItem', ids), acts) as typeof destroy,
    );
    await through(datesIn(ORG, 'mine').watching(org).destroy('OpportunityLineItem', ids));

    expect(org.all('OpportunityLineItem')).toEqual([]);
    expect(kept()).toHaveLength(lines);
  });

  it('keeps none of one edited by hand where every row was refused', async () => {
    org.refuseCreate = () => ({ statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: 'No' });
    await job(40, [[40, byHand]]);

    expect(org.all('OpportunityLineItem')).toHaveLength(1);
    expect(kept()).toEqual([]);
  });
});

describe('a link of a file to a record, which keeps no date but its stamp and is read by no id', () => {
  it('is found by the record it dated', async () => {
    org.add('ContentDocument', { Id: FILE }, WRITTEN);
    org.changeSchema('ContentDocumentLink', [lookup('LinkedEntityId', 'Opportunity')]);
    org.datesAbove.set('ContentDocumentLink', ['LinkedEntityId']);
    const query = org.query.bind(org);
    vi.spyOn(org, 'query').mockImplementation(async (soql, ...rest) => {
      if (/FROM ContentDocumentLink WHERE Id\b/.test(soql)) throw new Error('MALFORMED_QUERY');
      return query(soql, ...rest);
    });
    await datesIn(ORG, 'mine')
      .writing(org, org)
      .create('ContentDocumentLink', [
        { ContentDocumentId: FILE, LinkedEntityId: OPPORTUNITY, ShareType: 'V' },
      ]);

    expect(kept()).toEqual([expect.objectContaining({ id: OPPORTUNITY, was: WRITTEN })]);
  });
});

describe('what it costs', () => {
  const sentBy = async (write: () => Promise<unknown>): Promise<number> => {
    const before = org.requests;
    await write();
    return org.requests - before;
  };
  const alone = (): Promise<number> => sentBy(() => org.create('OpportunityLineItem', [line(1)]));

  it('is nothing where no other run wrote to the org, or the org is not named by its id', async () => {
    const plain = await alone();
    const other = datesIn('00D000000000009AAA', 'mine').writing(org, org);
    expect(await sentBy(() => other.create('OpportunityLineItem', [line(1)]))).toBe(plain);

    expect(datesIn('trap').writing(org, org)).toBe(org);
    expect(datesIn('trap').watching(org)).toBe(org);
    expect(datesIn('trap').reading(org)).toBe(org);
    expect(kept()).toEqual([]);
  });

  it('is nothing for its own note, and for the objects no other run wrote', async () => {
    const plain = await alone();
    const third = '00D000000000003AAA';
    noteStorageBegun(third, 'run-1', 0, { action: 'sync_execute', keptAs: 'mine' });
    noteStorageWritten(third, { Account: 1 }, { run: 'run-1', over: [] });
    const mine = datesIn(third, 'mine').writing(org, org);
    expect(await sentBy(() => mine.create('OpportunityLineItem', [line(1)]))).toBe(plain);

    // Another run made leads: a task under an account is read for nobody.
    noteStorageWritten(third, { Lead: 1 }, { over: [] });
    org.changeSchema('Task', [lookup('WhatId', 'Account')]);
    const task = [{ WhatId: ACCOUNT }];
    org.add('Task', { Id: fakeId('00T', 1) }, WRITTEN);
    expect(await sentBy(() => mine.create('Task', task))).toBe(plain);
  });

  it('stops for an object its writes leave as it is, after five of them', async () => {
    org.datesAbove.clear();
    const plain = await alone();
    const writer = datesIn(ORG, 'mine').writing(org, org);
    const costs: number[] = [];
    for (let n = 0; n < 7; n++) {
      costs.push(await sentBy(() => writer.create('OpportunityLineItem', [line(n)])));
    }

    expect(costs.slice(0, 5).every((cost) => cost > plain)).toBe(true);
    expect(costs.slice(5)).toEqual([plain, plain]);
    expect(kept()).toEqual([]);
  });

  it(`stays under ${READS_AT_MOST} requests, the writes made all the same`, async () => {
    // An org of thirty thousand opportunities, each dated anew by its line.
    const dated = new Map<string, string>();
    const under = new Map<string, unknown>();
    let asked = 0;
    const wide = {
      query: async (soql: string) => {
        asked++;
        const ids = [...(soql.split(' IN ')[1] ?? '').matchAll(/'(\w{18})'/g)].map(([, id]) => id);
        const LastModifiedById = MEMORY_ORG_USER;
        return {
          totalSize: ids.length,
          records: ids.map((Id) => ({
            Id,
            LastModifiedDate: dated.get(Id) ?? WRITTEN,
            LastModifiedById,
            OpportunityId: under.get(Id),
          })),
        };
      },
      describe: (objectApiName: string) => {
        asked++;
        return org.describe(objectApiName);
      },
      userId: async () => MEMORY_ORG_USER,
    };
    const create = vi.fn(async (_object: string, rows: Array<Record<string, unknown>>) => {
      const now = new Date().toISOString();
      return rows.map(({ OpportunityId }) => {
        const id = fakeId('00k', under.size + 1);
        under.set(id, OpportunityId);
        for (const one of [id, String(OpportunityId)]) dated.set(one, now);
        return { id, success: true, errors: [] };
      });
    });
    const writer = datesIn(ORG, 'mine').writing(wide, { create });
    for (let from = 0; from < 30_000; from += 200) {
      const rows = Array.from({ length: 200 }, (_, n) => line(n, fakeId('006', from + n + 10)));
      await writer.create('OpportunityLineItem', rows);
    }

    expect(create).toHaveBeenCalledTimes(150);
    expect(asked).toBeLessThanOrEqual(READS_AT_MOST);
    expect(kept().length).toBeGreaterThan(10_000);
    expect(kept().length).toBeLessThan(30_000);
  });
});

describe('a lookup the delete of what it named clears', () => {
  beforeEach(() => {
    noteStorageWritten(ORG, { Contact: 2 }, { over: [] });
    org.add('Contact', { Id: CONTACT, LastModifiedById: MEMORY_ORG_USER }, WRITTEN);
    org.add(
      'Contact',
      { Id: REPORT, ReportsToId: CONTACT, LastModifiedById: MEMORY_ORG_USER },
      WRITTEN,
    );
  });

  it('keeps the date of the record that held it, and again as an undelete puts it back', async () => {
    const { dates, destroy } = datesIn(ORG, 'mine').watching(org) as ReturnType<
      MovedDates['watching']
    > & { destroy: (objectApiName: string, ids: string[]) => Promise<unknown> };
    await destroy('Contact', [CONTACT]);
    expect(kept()).toEqual([
      expect.objectContaining({ id: REPORT, was: WRITTEN, named: CONTACT, of: 'Contact' }),
    ]);

    const [cleared] = kept();
    org.touch('Contact', REPORT, cleared.now);
    await dates?.undeleting('Contact', [CONTACT], () => org.undelete([CONTACT]));
    expect(org.all('Contact').find(({ Id }) => Id === REPORT)?.ReportsToId).toBe(CONTACT);

    const { records } = await datesIn(ORG)
      .reading(org)
      .query(`SELECT Id, LastModifiedDate FROM Contact WHERE Id IN ('${REPORT}')`);
    expect(records).toEqual([expect.objectContaining({ LastModifiedDate: WRITTEN })]);
  });
});

describe('a file, whose links the org reads by their document', () => {
  it('keeps the dates of the records it was tied to as it is deleted', async () => {
    org.add('ContentDocument', { Id: FILE }, WRITTEN);
    org.add('ContentDocumentLink', {
      Id: fakeId('06A', 1),
      ContentDocumentId: FILE,
      LinkedEntityId: OPPORTUNITY,
    });
    const destroy = org.destroy.bind(org);
    vi.spyOn(org, 'destroy').mockImplementation(async (objectApiName, ids) => {
      const answer = await destroy(objectApiName, ids);
      org.edit('Opportunity', OPPORTUNITY, {});
      return answer;
    });
    await datesIn(ORG, 'mine').watching(org).destroy('ContentDocument', [FILE]);

    expect(kept()).toEqual([expect.objectContaining({ id: OPPORTUNITY, was: WRITTEN })]);
  });
});

describe('the list', () => {
  it('is left out where it cannot be written, the write made all the same', async () => {
    mkdirSync(dirname(dirname(list())), { recursive: true });
    // A file stands where the folder would be made.
    writeFileSync(dirname(list()), '');
    await datesIn(ORG, 'mine')
      .writing(org, org)
      .create('OpportunityLineItem', [line(1)]);

    expect(org.all('OpportunityLineItem')).toHaveLength(2);
    expect(await dateRead()).not.toBe(WRITTEN);
  });

  it('passes over a line the machine went down on', async () => {
    await datesIn(ORG, 'mine')
      .writing(org, org)
      .create('OpportunityLineItem', [line(1)]);
    writeFileSync(list(), `{"id":"006\n${readFileSync(list(), 'utf8')}{"id"`);
    expect(await dateRead()).toBe(WRITTEN);
  });

  it.skipIf(process.platform === 'win32')('is readable by its owner alone', async () => {
    await datesIn(ORG, 'mine')
      .writing(org, org)
      .create('OpportunityLineItem', [line(1)]);
    const { statSync } = await import('node:fs');
    expect(statSync(list()).mode & 0o777).toBe(0o600);
    chmodSync(list(), 0o600);
  });
});
