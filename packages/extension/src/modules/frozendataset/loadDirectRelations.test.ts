import { describe, expect, it, vi } from 'vitest';
import { OrgClock } from '../../core/common/orgClock.js';
import { editedRelation, THEIR_ROLE } from '../../test/editedRelation.js';
import {
  directRelationsNoteOf,
  linkDirectRelationsOfTheLoad,
  loadDirectRelationsLines,
  relationsHeldOfTheLoad,
  relationCurrencyOf,
  relationsToGiveOf,
} from './loadDirectRelations.js';

type Fields = Record<string, unknown>;

const ACCOUNT = '001000000000001AAA';
const CONTACT = '003000000000001AAA';
const RELATION = '07k000000000001AAA';

/** One contact and its relation, the target holding the relation it made with the contact. */
function load(over: Partial<Parameters<typeof linkDirectRelationsOfTheLoad>[0]> = {}) {
  const updates: Fields[][] = [];
  const input: Parameters<typeof linkDirectRelationsOfTheLoad>[0] = {
    relations: [
      {
        referenceId: 'R-1',
        fields: { AccountId: 'A-1', ContactId: 'C-1', Roles: 'Decision Maker', EndDate: '' },
      },
    ],
    contacts: [{ referenceId: 'C-1', fields: { AccountId: 'A-1' } }],
    refIndex: new Map([
      ['A-1', 'Account'],
      ['C-1', 'Contact'],
      ['R-1', 'AccountContactRelation'],
      ['Case-1', 'Case'],
    ]),
    mapping: new Map([
      ['A-1', ACCOUNT],
      ['C-1', CONTACT],
    ]),
    reused: new Set(),
    withTheirRecord: new Map(),
    pendingFk: [],
    fixedAtInsert: new Set(),
    query: async () => [
      { Id: RELATION, AccountId: ACCOUNT, ContactId: CONTACT, IsActive: true, Roles: null },
    ],
    clock: new OrgClock({}),
    judge: async () => undefined,
    update: async (records) => {
      updates.push(records);
      return records.map((record) => ({ id: String(record.Id), success: true, errors: [] }));
    },
    cancelled: () => false,
    ...over,
  };
  return { input, updates };
}

describe('linkDirectRelationsOfTheLoad', () => {
  it('links the relation, notes the contact it goes with, and gives it the fields it lacks', async () => {
    const { input, updates } = load();

    const said = await linkDirectRelationsOfTheLoad(input);

    expect(said).toEqual({ records: 1, given: 1 });
    // The field the dataset holds empty is left to the target, as on an insert.
    expect(updates).toEqual([[{ Id: RELATION, Roles: 'Decision Maker' }]]);
    expect(input.mapping.get('R-1')).toBe(RELATION);
    expect(input.reused).toEqual(new Set(['R-1']));
    expect(input.withTheirRecord).toEqual(new Map([['R-1', 'C-1']]));
  });

  it('gives a lookup at a record already written, and leaves one that waits to the pass after the inserts', async () => {
    const relations = [
      {
        referenceId: 'R-1',
        fields: { AccountId: 'A-1', ContactId: 'C-1', Met__c: 'C-1', Case__c: 'Case-1' },
      },
    ];
    const { input, updates } = load({ relations });

    await linkDirectRelationsOfTheLoad(input);

    expect(updates).toEqual([[{ Id: RELATION, Met__c: CONTACT }]]);
    expect(input.pendingFk).toEqual([
      {
        objectApiName: 'AccountContactRelation',
        referenceId: 'R-1',
        field: 'Case__c',
        targetReferenceId: 'Case-1',
      },
    ]);
  });

  it('leaves that of a contact the load reused as it is, a lookup that waits included', async () => {
    const relations = [
      {
        referenceId: 'R-1',
        fields: { AccountId: 'A-1', ContactId: 'C-1', IsActive: false, Case__c: 'Case-1' },
      },
    ];
    const { input, updates } = load({ relations, reused: new Set(['C-1']) });

    expect(await linkDirectRelationsOfTheLoad(input)).toEqual({
      records: 1,
      given: 0,
      kept: { records: 1, fields: ['IsActive'] },
    });
    expect(updates).toEqual([]);
    expect(input.pendingFk).toEqual([]);
  });

  it('asks the target nothing of a relation at another account, or whose contact is not in', async () => {
    const query = vi.fn(async () => []);
    const { input } = load({
      query,
      relations: [
        { referenceId: 'R-1', fields: { AccountId: 'A-2', ContactId: 'C-1' } },
        { referenceId: 'R-2', fields: { AccountId: 'A-1', ContactId: 'C-2' } },
      ],
    });

    expect(await linkDirectRelationsOfTheLoad(input)).toBeUndefined();
    expect(query).not.toHaveBeenCalled();
  });

  it('keeps the role someone gives the relation of a contact it loaded as its update goes', async () => {
    const target = editedRelation({
      Id: RELATION,
      AccountId: ACCOUNT,
      ContactId: CONTACT,
      Roles: null,
    });
    const { input } = load({ query: target.query, update: target.update });

    const said = await linkDirectRelationsOfTheLoad(input);

    expect(target.held()).toMatchObject({ Roles: THEIR_ROLE });
    expect(said).toEqual({ records: 1, given: 0, kept: { records: 1, fields: ['Roles'] } });
  });

  it('counts what was answered of an update the cancel cut short', async () => {
    const { input } = load({ update: async () => [] });

    expect(await linkDirectRelationsOfTheLoad(input)).toEqual({
      records: 1,
      given: 0,
      refusal: 'the load was cancelled before the update',
    });
  });
});

describe('relationsHeldOfTheLoad', () => {
  const OTHER = '001000000000002AAA';
  const relations = [
    { referenceId: 'R-1', fields: { AccountId: 'A-1', ContactId: 'C-1' } },
    { referenceId: 'R-2', fields: { AccountId: 'A-2', ContactId: 'C-1' } },
    { referenceId: 'R-3', fields: { AccountId: 'A-1', ContactId: 'C-2' } },
  ];
  const held = [
    { Id: RELATION, AccountId: ACCOUNT, ContactId: CONTACT, IsDirect: true },
    { Id: '07k000000000002AAA', AccountId: OTHER, ContactId: CONTACT, IsDirect: false },
  ];
  const input = {
    relations,
    mapping: new Map([
      ['A-1', ACCOUNT],
      ['A-2', OTHER],
      ['C-1', CONTACT],
    ]),
    reused: new Set(['A-1', 'A-2', 'C-1']),
  };

  it('names those the target holds of a contact the load reuses, and asks nothing of one it writes', async () => {
    const query = vi.fn(async () => held);

    expect(await relationsHeldOfTheLoad({ ...input, purged: new Set(), query })).toEqual(
      new Set(['R-1', 'R-2']),
    );
    expect(query).toHaveBeenCalledTimes(1);
    expect(
      await relationsHeldOfTheLoad({ ...input, reused: new Set(), purged: new Set(), query }),
    ).toEqual(new Set());
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('leaves to the load the one a reload’s purge deletes first, and keeps the contact’s own', async () => {
    const purged = new Set(held.map(({ Id }) => Id.slice(0, 15)));

    expect(await relationsHeldOfTheLoad({ ...input, purged, query: async () => held })).toEqual(
      new Set(['R-1']),
    );
  });
});

describe('relationCurrencyOf', () => {
  const asked = (fields: Record<string, unknown>) => {
    const query = vi.fn(async () => [{ DefaultCurrencyIsoCode: 'USD' }]);
    const aligned = new Map([['AccountContactRelation', [{ referenceId: 'R-1', fields }]]]);
    const runningUser = async (): Promise<string> => '005000000000001AAA';
    return { query, answer: relationCurrencyOf(aligned, { query, runningUser }) };
  };

  it('is that of the user who loads, where the dataset holds one of a relation', async () => {
    const { query, answer } = asked({ Roles: 'Evaluator', CurrencyIsoCode: 'EUR' });
    expect(await answer).toBe('USD');
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('asks nothing where the dataset holds none', async () => {
    const { query, answer } = asked({ Roles: 'Evaluator' });
    expect(await answer).toBeUndefined();
    expect(query).not.toHaveBeenCalled();
  });
});

describe('relationsToGiveOf', () => {
  const relations = [
    { referenceId: 'R-1', fields: { ContactId: 'C-1', IsActive: false, Origin__c: 'Fair' } },
    { referenceId: 'R-2', fields: { ContactId: 'C-2', IsActive: true } },
    { referenceId: 'R-3', fields: { ContactId: 'C-3', Roles: 'Evaluator' } },
  ];

  it('counts, of the relations linked, those that lack a field an update sets', () => {
    expect(relationsToGiveOf(relations, new Set(['R-1', 'R-2']), new Set(['Origin__c']))).toEqual({
      records: 1,
      fields: ['IsActive'],
    });
  });

  it('says nothing where none lacks one', () => {
    expect(relationsToGiveOf(relations, new Set(['R-2']), new Set())).toBeUndefined();
  });
});

describe('the words of a load for its direct relations', () => {
  it('says nothing on the object’s line of relations that lacked nothing', () => {
    expect(directRelationsNoteOf(undefined)).toBeUndefined();
    expect(directRelationsNoteOf({ records: 4, given: 0 })).toBeUndefined();
  });

  it('says why a relation keeps its own value', () => {
    const said = { records: 2, given: 1, kept: { records: 1, fields: ['Roles'] } };

    expect(loadDirectRelationsLines(said)[1]).toContain(
      'a load leaves a record it reuses as it is, and a relation someone has written to since',
    );
    expect(directRelationsNoteOf(said)).toBe(
      '2 record(s) linked to the relation the platform makes of their contact with its account, ' +
        "not written; 1 given the source's fields it lacked; 1 of them keeps its own value of " +
        'Roles, which the source holds another of: a load leaves a record it reuses as it is, and a relation someone has written to since',
    );
  });
});
