import { describe, expect, it, vi } from 'vitest';

import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import { AnonymizationEngine } from './AnonymizationEngine.js';
import {
  PeopleNotMasked,
  readsOfPeopleNotMasked,
  readsOfPeopleThrough,
  type NotMaskedField,
  type PeopleNotMaskedReads,
} from './peopleNotMasked.js';
import { RunNames } from './runNames.js';

type Row = Record<string, unknown>;

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const ASTRID = id('003', 1);
const MARC = id('003', 2);
const NADIA = id('005', 1);
const CASE = id('500', 1);

const at = (name: string, ...referenceTo: string[]): NotMaskedField => ({ name, referenceTo });
const PERSON: NotMaskedField[] = [
  { name: 'Id' },
  { name: 'FirstName', length: 40 },
  { name: 'LastName', length: 80 },
];
const FIELDS: Record<string, NotMaskedField[]> = {
  Case: [at('ContactId', 'Contact'), at('OwnerId', 'Group', 'User')],
  Contact: PERSON,
  User: [...PERSON, { name: 'UserType' }],
};
const ROWS: Record<string, Row[]> = {
  Contact: [
    { Id: ASTRID, FirstName: 'Astrid', LastName: 'Lindqvist' },
    { Id: MARC, FirstName: 'Marc', LastName: 'Delorme' },
  ],
  User: [{ Id: NADIA, FirstName: 'Nadia', LastName: 'Ferrand', UserType: 'Standard' }],
  CaseContactRole: [{ Id: id('03j', 1), CasesId: CASE, ContactId: MARC }],
};
const POINTING = [{ Id: CASE, ContactId: ASTRID, OwnerId: NADIA }];

function reading(more: Partial<PeopleNotMaskedReads> = {}, fail?: (soql: string) => void) {
  const names = new RunNames();
  const soql: string[] = [];
  const refused = vi.fn();
  const engine = new AnonymizationEngine(undefined, 'the key of a run', true);
  const query = vi.fn(async (statement: string) => {
    soql.push(statement);
    fail?.(statement);
    const parsed = parseSoql(statement);
    const records = selectFrom(ROWS[parsed.object] ?? [], parsed);
    return { totalSize: records.length, records, done: true };
  });
  const people = new PeopleNotMasked({
    names,
    describe: async (name) => ({ fields: FIELDS[name] ?? [] }),
    conn: { query, queryMore: vi.fn() } as never,
    engine,
    refused,
    halted: () => false,
    ...more,
  });
  const read = (text: string): string =>
    [...names.around(POINTING[0]!).foundIn(text, [])]
      .reverse()
      .reduce((out, f) => out.slice(0, f.start) + f.replacement + out.slice(f.end), text);
  return { people, soql, refused, read, engine };
}

describe('PeopleNotMasked', () => {
  it('takes whom a record points at and whom a relation ties to it, under the name made up for their record', async () => {
    const { people, read, engine, soql } = reading();
    await people.readFor('Case', FIELDS.Case!, POINTING);
    await people.readFor('Case', FIELDS.Case!, POINTING);

    const rules = ['FirstName', 'LastName'].map((fieldApiName) => ({
      objectApiName: 'Contact',
      fieldApiName,
      method: 'fake' as const,
      config: {},
    }));
    const [astrid] = engine.anonymize([ROWS.Contact![0]!], rules);
    expect(read('Astrid Lindqvist')).toBe(`${astrid!.FirstName} ${astrid!.LastName}`);
    expect(read('Marc Delorme, Nadia Ferrand')).not.toMatch(/Marc|Delorme|Nadia|Ferrand/);
    expect(soql).toHaveLength(3);
  });

  it('asks nothing of someone the run holds', async () => {
    const { people, soql } = reading();
    people.hold('Contact', ROWS.Contact!);
    people.hold('User', ROWS.User!);
    await people.readFor('Case', FIELDS.Case!, POINTING);

    expect(soql).toEqual([expect.stringMatching(/ FROM CaseContactRole /)]);
  });

  it('takes the people of ids, each once, and asks nothing of what is no one', async () => {
    const { people, soql } = reading();
    const by = [{ name: 'Who__c', referenceTo: ['Contact'] }];
    const naming = (...ids: Array<string | null>) => ids.map((Who__c) => ({ Who__c }));
    await people.readNamed(by, naming(ASTRID, CASE, null));
    await people.readNamed(by, naming(ASTRID, MARC));
    expect(soql.map((each) => /FROM (\w+)/.exec(each)?.[1])).toEqual(['Contact', 'Contact']);
    expect(soql[1]).not.toContain(ASTRID);
  });

  it('tells an object the org refuses, and fails on a read that may pass by the next run', async () => {
    const denied = reading({}, (statement) => {
      if (/ FROM Contact /.test(statement)) {
        throw Object.assign(new Error('no'), { errorCode: 'INSUFFICIENT_ACCESS' });
      }
    });
    await denied.people.readFor('Case', FIELDS.Case!, POINTING);
    expect(denied.refused).toHaveBeenCalledWith('Contact', expect.anything());

    vi.useFakeTimers();
    try {
      const down = reading({}, () => {
        throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
      });
      const failed = expect(down.people.readFor('Case', FIELDS.Case!, POINTING)).rejects.toThrow(
        'socket hang up',
      );
      await vi.runAllTimersAsync();
      await failed;
      expect(down.refused).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks for no page more once the run is to stop, and tells nothing of what it left', async () => {
    let halted = false;
    const queryMore = vi.fn();
    const { people, refused } = reading({
      halted: () => halted,
      conn: {
        query: vi.fn(async () => {
          halted = true;
          return { totalSize: 3_000, records: [], done: false, nextRecordsUrl: 'next' };
        }),
        queryMore,
      } as never,
    });
    await people.readFor('Case', FIELDS.Case!, POINTING);

    expect(queryMore).not.toHaveBeenCalled();
    expect(refused).not.toHaveBeenCalled();
  });
});

describe('readsOfPeopleNotMasked', () => {
  it('counts the relations of the rows, then who they and the lookups lead to', () => {
    // The roles, the contacts by the lookup or by them, and the owners.
    expect(readsOfPeopleNotMasked('Case', FIELDS.Case!, new Set())).toBe(3);
    expect(
      readsOfPeopleNotMasked(
        'Asset',
        [at('ContactId', 'Contact'), at('By__c', 'Contact')],
        new Set(),
      ),
    ).toBe(2);
    // A contact the run masks is read as it masks them; one tied by a role may be another.
    expect(
      readsOfPeopleNotMasked('Asset', [at('ContactId', 'Contact')], new Set(['Contact'])),
    ).toBe(0);
    expect(readsOfPeopleNotMasked('Case', FIELDS.Case!, new Set(['Contact']))).toBe(3);
  });
});

describe('readsOfPeopleThrough', () => {
  it('counts the case of a comment, then its contact and its owner, and nothing for a record on none', () => {
    const comment = [at('ParentId', 'Case')];
    expect(readsOfPeopleThrough(comment, (name) => FIELDS[name])).toBe(1 + 2);
    expect(readsOfPeopleThrough([at('ContactId', 'Contact')], (name) => FIELDS[name])).toBe(0);
    // An object the org does not describe is not read.
    expect(readsOfPeopleThrough(comment, () => undefined)).toBe(0);
  });
});
