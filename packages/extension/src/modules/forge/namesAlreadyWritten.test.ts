import { describe, expect, it, vi } from 'vitest';

import { logger } from '../../logger.js';
import {
  copiesInTheTarget,
  NamesAlreadyWritten,
  requestsForTheCopies,
  type CopiesInTheTarget,
} from './namesAlreadyWritten.js';
import { WrittenBefore } from './stages/ForgeStageConfig.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const id = (org: string, at: number): string => `003${org}${String(at).padStart(11, '0')}AAA`;
const NAMES = [
  { name: 'FirstName', writtenAs: 'FirstName' },
  { name: 'LastName', writtenAs: 'LastName' },
  { name: 'Nom__c', writtenAs: 'Name_of_birth__c' },
];
const person = (at: number): Record<string, unknown> => ({
  Id: id('S', at),
  FirstName: 'Ines',
  LastName: 'Brulgant',
});

/** A target that holds the copies of `held`, by their place. */
function target(
  held: Record<number, Record<string, unknown>>,
  more: Partial<CopiesInTheTarget> = {},
) {
  const asked: string[] = [];
  const names = new NamesAlreadyWritten({
    copyOf: (source) => {
      const at = Number(source.slice(4, 15));
      return held[at] ? id('T', at) : undefined;
    },
    describe: async () => [{ name: 'Id' }, { name: 'FirstName' }, { name: 'LastName' }],
    query: async (soql) => {
      asked.push(soql);
      return Object.entries(held)
        .filter(([at]) => soql.includes(id('T', Number(at))))
        .map(([at, row]) => ({ Id: id('T', Number(at)), ...row }));
    },
    stopped: () => false,
    ...more,
  });
  return { names, asked };
}

describe('the names the copies of a run hold', () => {
  it('reads them by the ids of the copies, two hundred a request, of the fields the target shows', async () => {
    const held = Object.fromEntries(
      Array.from({ length: 201 }, (_, at) => [at + 1, { FirstName: 'Logan', LastName: 'Ashford' }]),
    );
    const { names, asked } = target(held);
    const rows = Array.from({ length: 202 }, (_, at) => person(at + 1));

    await names.readFor('Contact', NAMES, rows);

    expect(asked).toHaveLength(2);
    expect(asked[0]).toMatch(/^SELECT Id, FirstName, LastName FROM Contact WHERE Id IN \('/);
    expect([...names.of(rows[200])!]).toEqual([
      ['FirstName', 'Logan'],
      ['LastName', 'Ashford'],
    ]);
    // One the run did not write has no copy: nothing is asked nor known of it.
    expect(asked.join()).not.toContain(id('T', 202));
    expect(names.of(rows[201])).toBeUndefined();
  });

  it('takes a name a run makes up alone, and an address no email reaches', async () => {
    const { names } = target(
      {
        1: { FirstName: 'Zoé', LastName: 'Quarantelli', Email: 'zoe@acme.example' },
        2: {
          FirstName: 'LOGAN',
          LastName: 'Quarantelli',
          Email: 'logan.ashford.12ab@example.invalid',
        },
        3: { FirstName: 'fake_0a1b2c3d', LastName: null },
      },
      { describe: async () => ['FirstName', 'LastName', 'Email'].map((name) => ({ name })) },
    );
    const rows = [1, 2, 3].map(person);

    await names.readFor('Contact', [...NAMES, { name: 'Email', writtenAs: 'Email' }], rows);

    expect(names.of(rows[0])).toBeUndefined();
    expect(Object.fromEntries(names.of(rows[1])!)).toEqual({
      FirstName: 'LOGAN',
      Email: 'logan.ashford.12ab@example.invalid',
    });
    expect(Object.fromEntries(names.of(rows[2])!)).toEqual({ FirstName: 'fake_0a1b2c3d' });
  });

  it('asks nothing for a record that holds no name, nor twice for one, nor once the run is stopped', async () => {
    const { names, asked } = target({ 1: { FirstName: 'Logan', LastName: 'Ashford' } });
    const row = person(1);
    await names.readFor('Contact', NAMES, [{ Id: id('S', 1), FirstName: null, LastName: '' }]);
    expect(asked).toHaveLength(0);
    await names.readFor('Contact', NAMES, [row]);
    await names.readFor('Contact', NAMES, [row]);
    expect(asked).toHaveLength(1);

    const stopped = target({ 1: {} }, { stopped: () => true });
    await stopped.names.readFor('Contact', NAMES, [person(1)]);
    expect(stopped.asked).toHaveLength(0);
  });

  it('says once, by its code and no value, an object the target refuses', async () => {
    const refused = Object.assign(new Error("INVALID_FIELD: WHERE LastName = 'Brulgant'"), {
      errorCode: 'INVALID_FIELD',
    });
    const query = vi.fn(async () => Promise.reject(refused));
    const { names } = target({ 1: {}, 2: {} }, { query });

    await names.readFor('Contact', NAMES, [person(1)]);
    await names.readFor('Contact', NAMES, [person(2)]);

    expect(query).toHaveBeenCalledOnce();
    expect(logger.warn).toHaveBeenCalledOnce();
    const said = String(vi.mocked(logger.warn).mock.calls[0][0]);
    expect(said).toContain('Contact could not be read (INVALID_FIELD)');
    expect(said).not.toContain('Brulgant');
  });

  it('counts a request for two hundred copies, those of a page apart, and none for none', () => {
    expect(requestsForTheCopies(0, 3)).toBe(0);
    expect(requestsForTheCopies(450, 1)).toBe(3);
    expect(requestsForTheCopies(450, 4)).toBe(6);
    expect(requestsForTheCopies(2, 40)).toBe(2);
  });
});

describe('the copies a run goes on from', () => {
  const org = { describeFields: async () => [], queryRecords: async () => [] };
  const of = (written: Record<string, string>, linkedOnly: string[] = []) =>
    copiesInTheTarget(
      {
        config: {
          writtenBefore: new WrittenBefore(new Map(Object.entries(written)), undefined, {
            linkedOnly,
          } as never),
        },
        targetOrgId: 'tgt',
      },
      org,
      () => false,
    );

  it('are those the run before wrote, and no record it only linked to', () => {
    const { copies } = of({ [id('S', 1)]: id('T', 1), [id('S', 2)]: id('T', 2) }, [id('S', 2)]);
    expect(copies!.copyOf(id('S', 1))).toBe(id('T', 1));
    expect(copies!.copyOf(id('S', 2))).toBeUndefined();
    expect(copies!.copyOf(id('S', 3))).toBeUndefined();
  });

  it('are none for a run that goes on from no other', () => {
    expect(of({})).toEqual({});
  });
});
