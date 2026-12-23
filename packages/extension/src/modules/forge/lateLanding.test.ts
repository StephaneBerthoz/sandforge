import { describe, expect, it, vi } from 'vitest';
import { landingAfter, withinLanding } from './lateLanding';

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

  it('is from the first of its records created to ten seconds after the last', async () => {
    const landing = await landingAfter(
      org({ [cases[0].ids[0]]: at('10:00:43'), [cases[0].ids[1]]: at('10:00:41') }),
      cases,
      ms('10:00:13'),
    );

    expect(landing).toEqual({
      start: ms('10:00:41'),
      end: ms('10:00:53'),
      created: new Set(cases[0].ids.slice(0, 2).map((one) => one.slice(0, 15))),
    });
    expect(withinLanding(ms('10:00:41'), landing)).toBe(true);
    expect(withinLanding(ms('10:00:40'), landing)).toBe(false);
    expect(withinLanding(ms('10:00:54'), landing)).toBe(false);
    expect(withinLanding(ms('10:00:43'), undefined)).toBe(false);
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
      end: ms('10:01:10'),
      created: new Set([cases[0].ids[2].slice(0, 15)]),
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
