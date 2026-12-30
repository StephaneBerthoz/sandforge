import { describe, expect, it } from 'vitest';

import { WriteCancelledError } from '../../modules/sync/WriteCancelledError.js';
import { monotonicNow } from './monotonic.js';
import { OrgClock } from './orgClock.js';
import { CHANGED_SINCE_REFUSAL, type WriteCondition } from './updateUnlessChanged.js';
import {
  directRelationsFell,
  directRelationsLines,
  directRelationsSum,
  findDirectRelations,
  fixedFieldsOf,
  giveRelationsTheirFields,
  givenFieldsOf,
  relationsGiven,
  relationWritesOf,
  relationWritesSum,
  type ContactOfTheRun,
  type DirectRelation,
  type RelationAnswer,
  type RelationRow,
} from './directRelations.js';

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const ACCOUNT = id('001', 1);
const CONTACT = id('003', 1);
const RELATION = id('07k', 1);
const MADE = '2026-01-05T10:00:00.000+0000';
const LATER = '2026-01-05T11:00:00.000+0000';
const row = (at: number, payload: Record<string, unknown> = {}): RelationRow => ({
  at,
  payload: { AccountId: ACCOUNT, ContactId: CONTACT, ...payload },
});
const held = (values: Record<string, unknown> = {}): Record<string, unknown> => ({
  Id: RELATION,
  AccountId: ACCOUNT,
  ContactId: CONTACT,
  ...values,
});

/** The relation found for the one row, the target holding `relation` and the run knowing `contact`. */
async function foundOf(relation: Record<string, unknown>, contact: ContactOfTheRun | undefined) {
  const asked: string[] = [];
  const found = await findDirectRelations({
    rows: [row(0, { Roles: 'Decision Maker', IsActive: false })],
    fields: ['IsActive', 'Roles'],
    contactOf: () => contact,
    query: async (soql) => {
      asked.push(soql);
      return [relation];
    },
  });
  return { asked, relation: found.get(0) };
}

describe('when the target dated the updates of the relations a run wrote', () => {
  const [ME, YOU] = [id('005', 1), id('005', 2)];
  const [FIRST, LAST] = ['2026-01-05T11:00:00.000Z', '2026-01-05T11:00:09.000Z'];

  it('is read of the first and of the last of them, whatever their number', async () => {
    const asked: string[] = [];
    const writes = await relationWritesOf(
      async (soql) => {
        asked.push(soql);
        return [
          { Id: id('07k', 9), LastModifiedDate: LAST, LastModifiedById: ME },
          { Id: id('07k', 1), LastModifiedDate: FIRST, LastModifiedById: ME },
        ];
      },
      Array.from({ length: 9 }, (_, n) => id('07k', n + 1)),
    );

    expect(asked).toEqual([
      'SELECT Id, LastModifiedDate, LastModifiedById FROM AccountContactRelation ' +
        `WHERE Id IN ('${id('07k', 1)}', '${id('07k', 9)}')`,
    ]);
    expect(writes).toEqual({ first: FIRST, last: LAST, by: ME });
  });

  it('is not known where the target does not say, or none was written', async () => {
    const said = (rows: Record<string, unknown>[]) => relationWritesOf(async () => rows, ['x']);
    expect(await said([])).toBeUndefined();
    expect(await said([{ Id: 'x', LastModifiedDate: null, LastModifiedById: ME }])).toBeUndefined();
    const refused = relationWritesOf(() => Promise.reject(new Error('no access')), ['x']);
    expect(await refused).toBeUndefined();
    expect(await relationWritesOf(async () => [], [])).toBeUndefined();
  });

  it('covers every page of them once summed', () => {
    const page = { first: LAST, last: LAST, by: ME };
    expect(relationWritesSum(undefined, page)).toEqual(page);
    expect(relationWritesSum(page, { first: FIRST, last: FIRST, by: ME })).toEqual({
      first: FIRST,
      last: LAST,
      by: ME,
    });
  });

  it.each([
    ['within them, by the user of the run', LAST, ME, true],
    ['after them, by that user', '2026-01-05T11:00:10.000Z', ME, false],
    ['before them, by that user', '2026-01-05T10:59:59.000Z', ME, false],
    ['within them, by another user', LAST, YOU, false],
  ])('tells a relation last written %s', async (_, at, by, ofTheRun) => {
    const found = await findDirectRelations({
      rows: [row(0, { Roles: 'Evaluator', IsActive: false })],
      fields: ['IsActive', 'Roles'],
      contactOf: () => ({ created: true, earlier: true }),
      query: async () => [
        held({ CreatedDate: MADE, LastModifiedDate: at, LastModifiedById: by, IsActive: true }),
      ],
      ownWrites: [{ first: FIRST, last: LAST, by: ME }],
    });

    expect(found.get(0)?.ofItsContact).toBe(ofTheRun);
  });
});

describe('the relation of a contact the run created before it was taken up', () => {
  it('is the platform’s while nobody wrote to it, read with its dates', async () => {
    const { asked, relation } = await foundOf(held({ CreatedDate: MADE, LastModifiedDate: MADE }), {
      created: true,
      earlier: true,
    });
    expect(asked[0]).toContain('CreatedDate, LastModifiedDate');
    expect(relation?.ofItsContact).toBe(true);
  });

  it('is somebody’s once written to since, or when its dates do not say', async () => {
    const earlier = { created: true, earlier: true };
    const written = await foundOf(held({ CreatedDate: MADE, LastModifiedDate: LATER }), earlier);
    expect(written.relation?.ofItsContact).toBe(false);
    expect((await foundOf(held(), earlier)).relation?.ofItsContact).toBe(false);
  });

  it('is not asked its dates where the target held the contact', async () => {
    const { asked, relation } = await foundOf(held(), undefined);
    expect(asked[0]).not.toContain('CreatedDate');
    expect(relation?.ofItsContact).toBe(false);
  });
});

describe('the relation of a contact the run has just created', () => {
  const made = { CreatedDate: MADE, LastModifiedDate: MADE };
  const given = (relation: DirectRelation | undefined) =>
    relationsGiven(
      [row(0, { Roles: 'Decision Maker', IsActive: false })],
      new Map(relation ? [[0, relation]] : []),
      ['IsActive', 'Roles'],
    );

  it('is given the source’s fields over those the platform made it with', async () => {
    const { asked, relation } = await foundOf(held({ ...made, IsActive: true }), { created: true });

    expect(asked[0]).toContain('CreatedDate, LastModifiedDate');
    expect(relation).toMatchObject({ ofItsContact: true });
    expect(relation).not.toHaveProperty('changed');
    expect(given(relation).updates).toEqual([
      { Id: RELATION, IsActive: false, Roles: 'Decision Maker' },
    ]);
  });

  it('keeps the role someone has given it since, and is given only what it holds empty', async () => {
    const theirs = { ...made, LastModifiedDate: LATER, IsActive: null, Roles: 'Influencer' };
    const { relation } = await foundOf(held(theirs), { created: true });

    expect(relation).toMatchObject({ ofItsContact: true, changed: true });
    expect(given(relation)).toEqual({
      updates: [{ Id: RELATION, IsActive: false }],
      kept: { records: 1, fields: ['Roles'] },
    });
  });

  it('is the platform’s still where the target gives no date of it', async () => {
    const { relation } = await foundOf(held({ IsActive: true }), { created: true });
    expect(relation).not.toHaveProperty('changed');
  });
});

describe('the relation the target holds of a contact with another account', () => {
  const OTHER = id('001', 2);
  const relations = [
    held({ IsDirect: true }),
    held({ Id: id('07k', 2), AccountId: OTHER, IsDirect: false }),
  ];
  const rows = [row(0), row(1, { AccountId: OTHER })];

  /** What the read of `rows` finds, the run knowing `contact`, and what it asked. */
  const read = async (contact: ContactOfTheRun | undefined) => {
    const asked: string[] = [];
    const others = new Map<number, string>();
    const found = await findDirectRelations({
      rows,
      fields: ['Roles'],
      contactOf: () => contact,
      query: async (soql) => {
        asked.push(soql);
        return soql.includes('IsDirect = true') ? relations.slice(0, 1) : relations;
      },
      others,
    });
    return { asked, direct: [...found.keys()], others: [...others] };
  };

  it('is told apart from the direct one, by the same read', async () => {
    const { asked, direct, others } = await read(undefined);

    expect(asked).toEqual([
      'SELECT Id, AccountId, ContactId, Roles, IsDirect FROM AccountContactRelation ' +
        `WHERE ContactId IN ('${CONTACT}')`,
    ]);
    expect([direct, others]).toEqual([[0], [[1, id('07k', 2)]]]);
  });

  it('is not looked for of a contact the run has just created: it writes the others', async () => {
    const { asked, others } = await read({ created: true });

    expect(asked[0]).toContain('WHERE IsDirect = true AND ContactId IN');
    expect(others).toEqual([]);
  });
});

describe('the fields of a relation no update sets', () => {
  const rows = [row(0, { Roles: 'Buyer', Once__c: 'x' })];
  const target = {
    creatable: new Set(['AccountId', 'ContactId', 'Roles', 'Once__c']),
    updatable: new Set(['Roles']),
  };

  it('are told apart from those an update gives', () => {
    expect(givenFieldsOf(rows, target)).toEqual(['Roles']);
    expect(fixedFieldsOf(rows, target)).toEqual(['Once__c']);
    expect(fixedFieldsOf(rows, null)).toEqual([]);
  });

  it('are said lost where the relation lacks them, and the others are given', async () => {
    const found = new Map([
      [0, { id: RELATION, held: held({ Once__c: null }), ofItsContact: true }],
    ]);
    expect(relationsGiven(rows, found, ['Roles'], ['Once__c']).fixed).toEqual({
      records: 1,
      fields: ['Once__c'],
    });
    const said = await giveRelationsTheirFields({
      rows,
      found,
      fields: ['Roles'],
      fixedFields: ['Once__c'],
      update: async (records) => records.map(() => ({ success: true, errors: [] })),
    });
    expect(said).toMatchObject({
      records: 1,
      given: 1,
      without: { records: 1, fields: ['Once__c'] },
    });
    expect(directRelationsFell(said)).toBe(true);
    const holdsIt = new Map([
      [0, { id: RELATION, held: held({ Once__c: 'y' }), ofItsContact: true }],
    ]);
    expect(relationsGiven(rows, holdsIt, ['Roles'], ['Once__c']).fixed).toBeUndefined();
  });
});

describe('what an update is to give', () => {
  const rows = [row(0, { Roles: 'Buyer', IsActive: false })];
  const found = new Map([
    [0, { id: RELATION, held: held({ IsActive: true }), ofItsContact: true }],
  ]);

  it('is told before each update goes, without the fields refused the time before', async () => {
    const told: unknown[] = [];
    const order: string[] = [];
    const said = await giveRelationsTheirFields({
      rows,
      found,
      fields: ['IsActive', 'Roles'],
      beforeUpdate: (records) => {
        order.push('told');
        told.push(...records.map((record) => Object.keys(record).sort()));
      },
      update: async (records) => {
        order.push('sent');
        return records.map((record) =>
          'IsActive' in record
            ? { success: false, errors: ['UNKNOWN_EXCEPTION: no'] }
            : { success: true, errors: [] },
        );
      },
    });
    expect(order).toEqual(['told', 'sent', 'told', 'sent']);
    expect(told).toEqual([
      ['Id', 'IsActive', 'Roles'],
      ['Id', 'Roles'],
    ]);
    expect(said.without).toMatchObject({ records: 1, fields: ['IsActive'] });
  });

  it.each([
    ['a record it could not lock', 'UNABLE_TO_LOCK_ROW: unable to obtain exclusive access'],
    [
      'a limit its automation met',
      'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: T: System.LimitException: Too many SOQL queries: 101',
    ],
  ])('is not sent without IsActive when the target refused it for %s', async (_, words) => {
    const sent: unknown[] = [];

    const said = await giveRelationsTheirFields({
      rows,
      found,
      fields: ['IsActive', 'Roles'],
      update: async (records) => {
        sent.push(...records.map((record) => Object.keys(record).sort()));
        return records.map(() => ({ success: false, errors: [words] }));
      },
    });

    expect(sent).toEqual([['Id', 'IsActive', 'Roles']]);
    expect(said).toEqual({ records: 1, given: 0, refusal: `${RELATION}: ${words}` });
  });

  it('counts what a stop left written, and says it as a refusal', async () => {
    const said = await giveRelationsTheirFields({
      rows,
      found,
      fields: ['Roles'],
      update: async () => {
        throw new WriteCancelledError('AccountContactRelation', [
          { id: RELATION, success: true, errors: [] },
        ]);
      },
    });
    expect(said.given).toBe(1);
    expect(said.refusal).toBeTruthy();
  });
});

describe('the relations taken for the source’s, as their update goes', () => {
  const BEGAN = Date.parse('2026-01-05T12:00:00.000Z');
  const [MINE, HELD, OTHER] = [id('07k', 1), id('07k', 2), id('07k', 3)];
  const refusal = CHANGED_SINCE_REFUSAL;

  /**
   * A target that holds three relations, the first of a contact the run made
   * at `BEGAN`, active, and the update of the source's fields they lack.
   * `meanwhile` is what someone does there once it read them, as the first
   * call goes.
   */
  async function given(
    meanwhile: (relations: Map<string, Record<string, unknown>>, at: string) => void = () =>
      undefined,
    dated = true,
  ) {
    const from = monotonicNow();
    const now = (): string =>
      `${new Date(BEGAN + monotonicNow() - from).toISOString().slice(0, 19)}.000Z`;
    const relation = (Id: string, LastModifiedDate: string): Record<string, unknown> => ({
      Id,
      Roles: null,
      StartDate: null,
      ...(dated ? { LastModifiedDate } : {}),
    });
    const relations = new Map([
      [MINE, { ...relation(MINE, now()), IsActive: true }],
      [HELD, relation(HELD, MADE)],
      [OTHER, relation(OTHER, LATER)],
    ]);
    const found = new Map(
      [...relations].map(([Id, row], at): [number, DirectRelation] => [
        at,
        { id: Id, held: { ...row }, ofItsContact: Id === MINE },
      ]),
    );
    const [sent, read, told]: [
      Array<{ records: Record<string, unknown>[]; condition?: WriteCondition }>,
      string[],
      unknown[],
    ] = [[], [], []];
    let clocks = 0;
    let goes = meanwhile;
    const clock = new OrgClock({
      serverTime: async () => {
        clocks++;
        return now();
      },
    });
    if (dated) await clock.pastNow();
    const said = await giveRelationsTheirFields({
      rows: [...relations.keys()].map((Id, at) =>
        row(at, {
          Roles: 'Buyer',
          StartDate: '2026-01-01',
          ...(Id === MINE ? { IsActive: false } : {}),
        }),
      ),
      found,
      fields: ['IsActive', 'Roles', 'StartDate'],
      beforeUpdate: (records) => told.push(records.map((record) => ({ ...record }))),
      heldTo: {
        began: monotonicNow(),
        clock,
        query: async (soql) => {
          read.push(soql);
          return [...relations.values()].filter((one) => soql.includes(`'${String(one['Id'])}'`));
        },
      },
      update: async (records, condition) => {
        goes(relations, now());
        goes = () => undefined;
        sent.push({ records: records.map((one) => ({ ...one })), ...(condition && { condition }) });
        return records.map((record): RelationAnswer => {
          const one = relations.get(String(record['Id']));
          if (
            condition &&
            Date.parse(String(one?.['LastModifiedDate'])) > condition.unmodifiedSince
          )
            return {
              success: false,
              errors: [`${refusal.statusCode}: ${refusal.message}`],
              errorDetails: [{ ...refusal, fields: [] }],
            };
          Object.assign(one ?? {}, record, { LastModifiedDate: now() });
          return { success: true, errors: [] };
        });
      },
    });
    return { said, relations, sent, read, told, clocks: () => clocks };
  }

  const all = { Roles: 'Buyer', StartDate: '2026-01-01' };

  it('go in one call held to the latest of their dates, those of the run’s contacts in another, nothing read again', async () => {
    const { said, sent, read, clocks } = await given();

    expect(sent).toEqual([
      {
        records: [
          { Id: HELD, ...all },
          { Id: OTHER, ...all },
        ],
        condition: { unmodifiedSince: Date.parse(LATER) },
      },
      {
        records: [{ Id: MINE, ...all, IsActive: false }],
        condition: { unmodifiedSince: BEGAN },
      },
    ]);
    expect(said).toEqual({ records: 3, given: 3 });
    expect(read).toEqual([]);
    expect(clocks()).toBe(1);
  });

  it('keep the role someone gives that of a contact the run made, made inactive all the same', async () => {
    const { said, relations } = await given((target, at) => {
      Object.assign(target.get(MINE) ?? {}, { Roles: 'Influencer', LastModifiedDate: at });
    });

    expect(relations.get(MINE)).toMatchObject({
      Roles: 'Influencer',
      StartDate: '2026-01-01',
      IsActive: false,
    });
    expect(said).toEqual({ records: 3, given: 3, kept: { records: 1, fields: ['Roles'] } });
  });

  it('keep the role someone gives one of them between its read and its update, given the rest', async () => {
    const { said, relations, sent, read, told } = await given((target, at) => {
      Object.assign(target.get(HELD) ?? {}, { Roles: 'Influencer', LastModifiedDate: at });
    });

    expect(relations.get(HELD)).toMatchObject({ Roles: 'Influencer', StartDate: '2026-01-01' });
    expect(relations.get(OTHER)).toMatchObject(all);
    expect(sent[1]?.records).toEqual([{ Id: HELD, StartDate: '2026-01-01' }]);
    expect(read).toEqual([
      'SELECT Id, LastModifiedDate, Roles, StartDate FROM AccountContactRelation ' +
        `WHERE Id IN ('${HELD}')`,
    ]);
    // What the run keeps of what it filled is told anew: a removal empties the date alone.
    expect(told[1]).toEqual([{ Id: HELD, StartDate: '2026-01-01' }]);
    expect(said).toEqual({ records: 3, given: 3, kept: { records: 1, fields: ['Roles'] } });
  });

  it('send nothing to one someone filled whole, and count it kept', async () => {
    const { said, relations, sent, told } = await given((target, at) => {
      const theirs = { Roles: 'Influencer', StartDate: '2025-12-01', LastModifiedDate: at };
      Object.assign(target.get(HELD) ?? {}, theirs);
    });

    expect(relations.get(HELD)).toMatchObject({ Roles: 'Influencer', StartDate: '2025-12-01' });
    expect(sent.map(({ records }) => records.map(({ Id }) => Id))).toEqual([[HELD, OTHER], [MINE]]);
    expect(told[1]).toEqual([{ Id: HELD }]);
    expect(said).toEqual({
      records: 3,
      given: 2,
      kept: { records: 1, fields: ['Roles', 'StartDate'] },
    });
  });

  it('are filled all the same where someone changed something else of them, and keep that', async () => {
    const { said, relations } = await given((target, at) => {
      Object.assign(target.get(HELD) ?? {}, { EndDate: '2026-02-01', LastModifiedDate: at });
    });

    expect(relations.get(HELD)).toMatchObject({ ...all, EndDate: '2026-02-01' });
    expect(said).toEqual({ records: 3, given: 3 });
  });

  it('go held to nothing where the target gives no date of them, and its clock is not asked', async () => {
    const { said, sent, clocks } = await given(undefined, false);

    expect(sent.map(({ condition }) => condition)).toEqual([undefined, undefined]);
    expect(said).toEqual({ records: 3, given: 3 });
    expect(clocks()).toBe(0);
  });

  it('say what a call that failed left, those before it standing', async () => {
    const said = await giveRelationsTheirFields({
      rows: [row(0, { Roles: 'Buyer' }), row(1, { Roles: 'Buyer' })],
      found: new Map([
        [0, { id: HELD, held: { Roles: null, LastModifiedDate: MADE }, ofItsContact: false }],
        [1, { id: MINE, held: { Roles: null, LastModifiedDate: MADE }, ofItsContact: true }],
      ]),
      fields: ['Roles'],
      heldTo: { began: monotonicNow(), clock: new OrgClock({}), query: async () => [] },
      update: async ([{ Id }]) => {
        if (Id === MINE) throw new Error('socket hang up');
        return [{ success: true, errors: [] }];
      },
    });

    expect(said).toEqual({ records: 2, given: 1, refusal: 'socket hang up' });
  });
});

describe('the writes of a run, summed', () => {
  it('add their counts and their fields, the first words of the target standing for them', () => {
    const first = {
      records: 2,
      given: 1,
      without: { records: 1, fields: ['IsActive'], refusal: 'first' },
    };
    const second = {
      records: 3,
      given: 2,
      refusal: 'locked',
      without: { records: 2, fields: ['EndDate', 'IsActive'], refusal: 'second' },
      kept: { records: 1, fields: ['Roles'] },
    };

    expect(directRelationsSum(undefined, first)).toEqual(first);
    expect(directRelationsSum(first, second)).toEqual({
      records: 5,
      given: 3,
      refusal: 'locked',
      without: { records: 3, fields: ['EndDate', 'IsActive'], refusal: 'first' },
      kept: { records: 1, fields: ['Roles'] },
    });
    expect(directRelationsSum({ records: 0, given: 0 }, { records: 1, given: 0 })).toEqual({
      records: 1,
      given: 0,
    });
  });
});

describe('the lines of the command', () => {
  it('say why a relation keeps its own value, as the module that writes it knows it', () => {
    const said = { records: 1, given: 0, kept: { records: 1, fields: ['Roles'] } };
    expect(directRelationsLines(said)[1]).toContain('the target held the contact before the run');
    expect(directRelationsLines(said, 'somebody wrote to it since')[1]).toContain(
      'source holds another of: somebody wrote to it since',
    );
  });
});
