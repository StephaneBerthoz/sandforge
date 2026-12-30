import { describe, expect, it, vi } from 'vitest';
import {
  FILLED_PER_CALL,
  fillWhereLeft,
  OrgToFill,
  whatIsLeftToFill,
  type RowToFill,
  type WhereLeft,
} from './fillWhereLeft.js';
import { monotonicNow } from './monotonic.js';
import { OrgClock } from './orgClock.js';
import { CHANGED_SINCE_REFUSAL, type WriteCondition } from './updateUnlessChanged.js';

/*
 * An org whose records were made by a run at eight, and where a colleague
 * types while the run writes the rest. It dates each write to its second,
 * names who made it, and refuses alone the record modified after the date an
 * update is held to.
 */

const RUN = '005000000000001AAA';
const COLLEAGUE = '005000000000002AAA';
const EIGHT = Date.parse('2026-10-14T08:00:00.000Z');
const NINE = Date.parse('2026-10-14T09:00:00.400Z');
const dated = (at: number): string =>
  new Date(Math.floor(at / 1_000) * 1_000).toISOString().replace('Z', '+0000');
const idOf = (n: number): string => `003000000000${String(n).padStart(3, '0')}AAA`;
const manager = (n: number): string => `003MANAGER000${String(n).padStart(2, '0')}AAA`;

class SharedOrg {
  readonly records = new Map<string, Record<string, unknown>>();
  readonly sent: RowToFill[] = [];
  readonly conditions: Array<WriteCondition | undefined> = [];
  readonly asked: string[] = [];
  /** Run once the records were read, before the run hears of it. */
  afterRead: (() => void) | undefined;
  /** The columns its objects do not have. */
  lacks: string[] = [];
  refuses: unknown;
  private readonly began = monotonicNow();

  constructor(count: number) {
    for (let n = 1; n <= count; n++) {
      this.records.set(idOf(n), {
        Id: idOf(n),
        ReportsToId: null,
        CreatedDate: dated(EIGHT),
        CreatedById: RUN,
        LastModifiedDate: dated(EIGHT),
        LastModifiedById: RUN,
      });
    }
  }

  now(): number {
    return NINE + (monotonicNow() - this.began);
  }

  edit(id: string, values: Record<string, unknown>, by = COLLEAGUE): void {
    Object.assign(this.records.get(id) ?? {}, values, {
      LastModifiedDate: dated(this.now()),
      LastModifiedById: by,
    });
  }

  readonly user = vi.fn(async (): Promise<string | undefined> => RUN);
  readonly org = new OrgToFill(
    async (soql) => {
      this.asked.push(soql);
      if (this.refuses) throw this.refuses;
      const lacking = this.lacks.find((column) => soql.includes(column));
      if (lacking) {
        throw Object.assign(new Error(`No such column '${lacking}' on entity 'Contact'.`), {
          errorCode: 'INVALID_FIELD',
        });
      }
      const rows = [...this.records.values()]
        .filter(({ Id }) => soql.includes(`'${String(Id)}'`))
        .map((row) =>
          Object.fromEntries(Object.entries(row).filter(([field]) => soql.includes(field))),
        );
      this.afterRead?.();
      return rows;
    },
    new OrgClock({ serverTime: async () => new Date(this.now()).toISOString() }),
    this.user,
  );

  /** The update of one call, which it takes but for the records changed since the date it is held to. */
  readonly send = async (rows: readonly RowToFill[], condition: WriteCondition | undefined) => {
    this.conditions.push(condition);
    return rows.map((row) => {
      const record = this.records.get(String(row['Id']));
      const since = condition?.unmodifiedSince ?? Infinity;
      if (Date.parse(String(record?.['LastModifiedDate'])) > since) {
        const { statusCode, message } = CHANGED_SINCE_REFUSAL;
        return { success: false, errors: [`${statusCode}: ${message}`] };
      }
      this.sent.push({ ...row });
      this.edit(String(row['Id']), row, RUN);
      return { success: true, errors: [] };
    });
  };
}

const owing = (...ids: number[]): RowToFill[] =>
  ids.map((n) => ({ Id: idOf(n), ReportsToId: manager(n) }));
const fill = (org: SharedOrg, rows: RowToFill[], left: WhereLeft = {}) =>
  fillWhereLeft({ objectApiName: 'Contact', rows, org: org.org, send: org.send, ...left });

describe('the values a run gives the records it made', () => {
  it('go where the record still lacks them, in one read a call, held to that read', async () => {
    const org = new SharedOrg(3);
    const rows = owing(1, 2, 3);
    const came = await fill(org, rows);

    expect(org.asked).toEqual([
      `SELECT Id, ReportsToId, LastModifiedDate, LastModifiedById, CreatedDate, CreatedById ` +
        `FROM Contact WHERE Id IN ('${idOf(1)}', '${idOf(2)}', '${idOf(3)}')`,
    ]);
    expect(org.sent).toEqual(owing(1, 2, 3));
    expect(org.conditions).toEqual([{ unmodifiedSince: expect.any(Number) }]);
    expect(rows.map((row) => came.get(row))).toEqual(
      rows.map(() => ({ answer: { success: true, errors: [] } })),
    );
  });

  it('leave what someone set since, and tell it', async () => {
    const org = new SharedOrg(2);
    org.edit(idOf(1), { ReportsToId: manager(9) });
    const kept = vi.fn();
    const rows = owing(1, 2);
    const came = await fill(org, rows, { kept });

    expect(org.sent).toEqual(owing(2));
    expect(org.records.get(idOf(1))).toMatchObject({ ReportsToId: manager(9) });
    expect(kept.mock.calls).toEqual([[rows[0], 'ReportsToId', manager(9)]]);
    expect(came.get(rows[0])).toEqual({ theirs: 'nothing left' });
  });

  it('leave what someone set between the read and the write, the org refusing that record alone', async () => {
    const org = new SharedOrg(2);
    org.afterRead = () => {
      org.afterRead = undefined;
      org.edit(idOf(1), { ReportsToId: manager(9) });
    };
    const kept = vi.fn();
    await fill(org, owing(1, 2), { kept });

    expect(org.records.get(idOf(1))).toMatchObject({ ReportsToId: manager(9) });
    expect(org.records.get(idOf(2))).toMatchObject({ ReportsToId: manager(2) });
    expect(kept).toHaveBeenCalledTimes(1);
  });

  it('go beside what someone typed in another field of the record, and tell who had changed it', async () => {
    const org = new SharedOrg(1);
    org.edit(idOf(1), { Title: 'Head of sales' });
    const changed = vi.fn();
    const [row] = owing(1);
    await fill(org, [row], { changed });

    expect(org.records.get(idOf(1))).toMatchObject({
      Title: 'Head of sales',
      ReportsToId: manager(1),
    });
    expect(changed.mock.lastCall).toEqual([row, { at: dated(NINE), by: COLLEAGUE }]);
  });

  it('give of a record only the fields nobody set', async () => {
    const org = new SharedOrg(1);
    org.edit(idOf(1), { ReportsToId: manager(9), Second__c: null });
    await fill(org, [{ Id: idOf(1), ReportsToId: manager(1), Second__c: manager(2) }]);
    expect(org.sent).toEqual([{ Id: idOf(1), Second__c: manager(2) }]);
  });

  it('are not sent again where the record holds them already, by an Id of either length', async () => {
    const org = new SharedOrg(1);
    org.edit(idOf(1), { ReportsToId: manager(1).slice(0, 15) }, RUN);
    const [kept, already] = [vi.fn(), vi.fn()];
    const rows = owing(1);
    await fill(org, rows, { kept, already });
    expect(org.sent).toEqual([]);
    expect(kept).not.toHaveBeenCalled();
    expect(already.mock.calls).toEqual([[rows[0], 'ReportsToId']]);
  });

  it("go over a default the org's own automation gave as the record was made", async () => {
    const org = new SharedOrg(1);
    Object.assign(org.records.get(idOf(1)) ?? {}, { ReportsToId: manager(9) });
    await fill(org, owing(1));
    expect(org.sent).toEqual(owing(1));
  });

  it('go over the value a matched record held of old, and not over one given it since the run wrote it', async () => {
    const org = new SharedOrg(3);
    const matched = () => true;
    // Written by the run, last; by someone since; and by nobody the org names.
    org.edit(idOf(1), { ReportsToId: manager(9) }, RUN);
    org.edit(idOf(2), { ReportsToId: manager(9) });
    org.edit(idOf(3), { ReportsToId: manager(9), LastModifiedById: null });
    const kept = vi.fn();
    await fill(org, owing(1, 2, 3), { matched, kept });
    expect(org.sent).toEqual(owing(1));
    expect(kept).toHaveBeenCalledTimes(2);
    expect(org.user).toHaveBeenCalledTimes(1);
  });

  it('keep what a matched record holds when the org will not say who the run writes as', async () => {
    const org = new SharedOrg(1);
    org.user.mockRejectedValue(new Error('No'));
    org.edit(idOf(1), { ReportsToId: manager(9) }, RUN);
    await fill(org, owing(1), { matched: () => true });
    expect(org.sent).toEqual([]);
  });

  it('go where the field still holds what the run left there, when that is not nothing', async () => {
    const org = new SharedOrg(3);
    org.edit(idOf(1), { Status: 'Draft' }, RUN);
    org.edit(idOf(2), { Status: 'Cancelled' });
    org.edit(idOf(3), { Status: null });
    const kept = vi.fn();
    const rows = [1, 2, 3].map((n) => ({ Id: idOf(n), Status: 'Activated' }));
    await fill(org, rows, { asLeft: (held) => held === 'Draft', kept });
    expect(org.sent).toEqual([{ Id: idOf(1), Status: 'Activated' }]);
    expect(kept.mock.calls.map(([row, , held]) => [row['Id'], held])).toEqual([
      [idOf(2), 'Cancelled'],
      [idOf(3), null],
    ]);
  });

  it('are not sent to a record the org would not say of', async () => {
    const org = new SharedOrg(1);
    org.refuses = new Error('socket hang up');
    const rows = owing(1);
    const came = await fill(org, rows);
    expect(org.sent).toEqual([]);
    expect(came.get(rows[0])).toMatchObject({ unread: org.refuses });
  });

  it('are sent to a record the org no longer shows, whose refusal says why', async () => {
    const org = new SharedOrg(1);
    const rows = owing(1, 7);
    org.records.delete(idOf(7));
    const came = await fill(org, rows);
    expect(came.get(rows[1])).toMatchObject({ answer: { success: true } });
  });

  it('are read without the dates an object does not keep, asked once', async () => {
    const org = new SharedOrg(2);
    org.lacks = ['CreatedDate', 'CreatedById', 'LastModifiedById'];
    await fill(org, owing(1));
    await fill(org, owing(2));
    expect(org.sent).toEqual(owing(1, 2));
    expect(org.asked).toHaveLength(3);
    expect(org.asked[2]).toContain('SELECT Id, ReportsToId, LastModifiedDate FROM Contact');
  });
});

describe('the rows of a job, which no date can hold', () => {
  it('are looked at a call at a time, and only those with something left go', async () => {
    const org = new SharedOrg(450);
    org.edit(idOf(1), { ReportsToId: manager(9) });
    org.edit(idOf(2), { ReportsToId: manager(2) }, RUN);
    const rows = owing(...Array.from({ length: 450 }, (_, i) => i + 1));
    const [kept, already] = [vi.fn(), vi.fn()];
    const left = await whatIsLeftToFill({
      objectApiName: 'Contact',
      rows,
      org: org.org,
      kept,
      already,
    });
    expect(org.asked).toHaveLength(Math.ceil(450 / FILLED_PER_CALL));
    expect(left.toSend).toEqual(rows.slice(2));
    expect(left.nothingLeft).toEqual(rows.slice(0, 2));
    expect(left.unread).toEqual([]);
    expect(kept).toHaveBeenCalledTimes(1);
    expect(already).toHaveBeenCalledTimes(1);
  });

  it('give back those the org would not say of, and why', async () => {
    const org = new SharedOrg(2);
    org.refuses = new Error('socket hang up');
    const rows = owing(1, 2);
    expect(await whatIsLeftToFill({ objectApiName: 'Contact', rows, org: org.org })).toEqual({
      toSend: [],
      nothingLeft: [],
      unread: rows,
      why: org.refuses,
    });
  });
});

it('waits for the second under way to be over, once a run is about to read what it just wrote', async () => {
  const org = new SharedOrg(1);
  const before = org.now();
  await org.org.pastWhatWasJustWritten();
  expect(Math.floor(org.now() / 1_000)).toBeGreaterThan(Math.floor(before / 1_000));
});
