import { describe, expect, it, vi } from 'vitest';
import { changedOnceStopped, landingAfter } from './lateLanding';

const at = (time: string): string => `2026-12-22T${time}.000+0000`;
const ms = (time: string): number => Date.parse(at(time));
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** An org that says when each record of `created` was. */
function org(created: Record<string, string>) {
  const query = vi.fn(async (soql: string) => {
    const object = / FROM (\w+) /.exec(soql)?.[1];
    if (object === 'Refused__c') throw new Error('INVALID_TYPE');
    const records = Object.entries(created).flatMap(([Id, CreatedDate]) =>
      soql.includes(Id) ? [{ Id, CreatedDate }] : [],
    );
    return { totalSize: records.length, records };
  });
  return { query };
}

describe('when a call a run was killed during landed', () => {
  const cases = [{ objectApiName: 'Case', ids: [id('500', 1), id('500', 2), id('500', 3)] }];

  it('is from the first of its records created to the end of the save of the last, each read against its own', async () => {
    const landing = await landingAfter(
      org({ [cases[0].ids[0]]: at('10:00:43'), [cases[0].ids[1]]: at('10:00:41') }),
      cases,
      ms('10:00:13'),
    );

    expect(landing).toEqual({
      start: ms('10:00:41'),
      end: ms('10:00:45'),
      saves: [{ start: ms('10:00:41'), end: ms('10:00:45') }],
      created: new Map([
        [cases[0].ids[0].slice(0, 15), ms('10:00:45')],
        [cases[0].ids[1].slice(0, 15), ms('10:00:43')],
      ]),
    });
  });

  it('is told save by save when the org ended it in several, minutes apart', async () => {
    const created = {
      [cases[0].ids[0]]: at('10:05:00'),
      [cases[0].ids[1]]: at('10:00:43'),
      [cases[0].ids[2]]: at('10:05:00'),
    };

    expect(await landingAfter(org(created), cases, ms('10:00:13'))).toMatchObject({
      start: ms('10:00:43'),
      end: ms('10:05:02'),
      saves: [
        { start: ms('10:00:43'), end: ms('10:00:45') },
        { start: ms('10:05:00'), end: ms('10:05:02') },
      ],
    });
  });

  it('passes over those created before the part ended, or given the date of their source', async () => {
    const created = {
      [cases[0].ids[0]]: at('10:00:03'),
      [cases[0].ids[1]]: '2019-03-04T08:00:00.000+0000',
    };
    expect(await landingAfter(org(created), cases, ms('10:00:13'))).toBeUndefined();

    const last = { ...created, [cases[0].ids[2]]: at('10:01:00') };
    expect(await landingAfter(org(last), cases, ms('10:00:13'))).toEqual({
      start: ms('10:01:00'),
      end: ms('10:01:02'),
      saves: [{ start: ms('10:01:00'), end: ms('10:01:02') }],
      created: new Map([[cases[0].ids[2].slice(0, 15), ms('10:01:02')]]),
    });
  });

  it('is not known of records the org holds no more, or refuses to be read', async () => {
    expect(await landingAfter(org({}), cases, 0)).toBeUndefined();
    const refused = { objectApiName: 'Refused__c', ids: [id('a00', 1)] };
    expect(await landingAfter(org({}), [refused], 0)).toBeUndefined();
    expect(
      await landingAfter(org({ [cases[0].ids[0]]: at('10:00:43') }), [refused, ...cases], 0),
    ).toBeDefined();
  });

  it('asks the org nothing of a part no such call was found of', async () => {
    const target = org({});
    expect(await landingAfter(target, undefined, 0)).toBeUndefined();
    expect(target.query).not.toHaveBeenCalled();
  });
});

describe('of the records modified once a run had stopped, before its last call landed', () => {
  const RUN_USER = '005000000000001AAA';
  const COLLEAGUE = '005000000000002AAA';
  const [LANDED, CHANGED, REDATED] = [1, 2, 3].map((n) => id('500', n));
  const rows: Record<string, Record<string, string>> = {
    [LANDED]: { CreatedDate: at('10:00:43'), LastModifiedDate: at('10:00:43') },
    [CHANGED]: { CreatedDate: at('10:00:02'), LastModifiedDate: at('10:00:20') },
    [REDATED]: { CreatedDate: at('10:00:02'), LastModifiedDate: at('10:00:43') },
  };
  const by: Record<string, string> = {
    [LANDED]: RUN_USER,
    [CHANGED]: COLLEAGUE,
    [REDATED]: RUN_USER,
  };

  /** An org that says who modified each record last, unless the object keeps no word of it. */
  const saying = (columns: readonly string[]) => ({
    query: vi.fn(async (soql: string) => {
      const asked = (/^SELECT (.+) FROM /.exec(soql)?.[1] ?? '').split(', ').slice(1);
      if (!asked.every((column) => columns.includes(column))) throw new Error('No such column');
      const records = Object.entries(rows).map(([Id, dates]) => ({
        Id,
        ...dates,
        LastModifiedById: by[Id],
      }));
      return { totalSize: records.length, records };
    }),
  });
  const DATES = ['CreatedDate', 'LastModifiedDate'];
  const theirs = async (columns: readonly string[], user: string | undefined) =>
    [...(await changedOnceStopped(saying(columns), 'Case', Object.keys(rows), user)).theirs].sort();
  const keys = (...ids: string[]) => ids.map((one) => one.slice(0, 15));

  it('says the ones someone else than its user modified last are theirs', async () => {
    expect(await theirs([...DATES, 'LastModifiedById'], RUN_USER)).toEqual(keys(CHANGED));
  });

  it('takes for theirs any but the ones never modified, where the org or the run does not tell by whom', async () => {
    expect(await theirs(DATES, RUN_USER)).toEqual(keys(CHANGED, REDATED));
    expect(await theirs([...DATES, 'LastModifiedById'], undefined)).toEqual(keys(CHANGED, REDATED));
  });

  it('takes them all for theirs when the org does not answer', async () => {
    expect(await theirs([], RUN_USER)).toEqual(keys(LANDED, CHANGED, REDATED));
  });

  describe('that call having landed long after', () => {
    const late = { after: ms('10:00:13'), start: ms('10:00:00'), objects: ['Case'] };
    const redated = async (created: string, objects: readonly string[] = late.objects) => {
      const target = saying([...DATES, 'LastModifiedById']);
      const before = rows[REDATED].CreatedDate;
      rows[REDATED].CreatedDate = created;
      try {
        const once = await changedOnceStopped(target, 'Case', Object.keys(rows), RUN_USER, {
          ...late,
          objects,
        });
        expect([...once.theirs]).toEqual(keys(CHANGED));
        return [...once.redated];
      } finally {
        rows[REDATED].CreatedDate = before;
      }
    };

    it('says apart the ones there before it that it dated anew as the run’s user', async () => {
      expect(await redated(at('10:00:02'))).toEqual(keys(REDATED));
    });

    it('does not say so of one that keeps its source’s date, of an object that call wrote', async () => {
      expect(await redated('2019-03-04T08:00:00.000+0000')).toEqual([]);
      expect(await redated('2019-03-04T08:00:00.000+0000', ['Task'])).toEqual(keys(REDATED));
    });

    it('nor of one modified as the run was stopping', async () => {
      const target = saying([...DATES, 'LastModifiedById']);
      const once = await changedOnceStopped(target, 'Case', Object.keys(rows), RUN_USER, {
        ...late,
        after: ms('10:00:50'),
      });
      expect([...once.redated]).toEqual([]);
    });
  });
});
