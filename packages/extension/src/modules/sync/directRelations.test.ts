import { describe, it, expect } from 'vitest';
import type { SyncObjectConfig, SyncObjectResult } from '@sandforge/shared';
import {
  directRelationsAtTheGate,
  directRelationsCheckLines,
  directRelationsFell,
  directRelationsNotes,
  directRelationsOf,
  giveDirectRelations,
  givenFieldsOf,
  linkedOfTheResult,
  linkedToThePlatformLines,
  mayMeetDirectRelations,
  relationsGiven,
  relationsThePlatformMayMake,
  simulatedDirectRelations,
  withDirectRelations,
  withoutTaken,
  writtenContactOf,
  type RelationRow,
} from './directRelations.js';
import { directRelationsLines } from '../../core/common/directRelations.js';
import type { OperationOutcome } from './DataSync.js';
import { SyncRunLinks } from './syncRowPreparation.js';
import { WriteCancelledError } from './WriteCancelledError.js';
import { ContactPointNeutralizer } from '../forge/stages/ContactPointNeutralizer.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const ACCOUNT = id('001', 1);
const OTHER = id('001', 2);
const CONTACT = id('003', 1);
const RELATION = id('07k', 1);
const row = (at: number, payload: Record<string, unknown>): RelationRow => ({ at, payload });

const relationConfig = (overrides: Partial<SyncObjectConfig> = {}): SyncObjectConfig => ({
  objectApiName: 'AccountContactRelation',
  operation: 'insert',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder: 0,
  ...overrides,
});

/** A target that holds these direct relations, and what it was asked. */
function holding(...relations: Array<Record<string, unknown>>) {
  const asked: string[] = [];
  return {
    asked,
    query: async (soql: string) => {
      asked.push(soql);
      return relations;
    },
  };
}

describe('the rows a write sends a relation the platform made for', () => {
  it('is an insert or an upsert of relations, and nothing else', () => {
    expect(mayMeetDirectRelations(relationConfig())).toBe(true);
    expect(mayMeetDirectRelations(relationConfig({ operation: 'upsert' }))).toBe(true);
    expect(mayMeetDirectRelations(relationConfig({ operation: 'update' }))).toBe(false);
    expect(mayMeetDirectRelations(relationConfig({ operation: 'delete' }))).toBe(false);
    expect(mayMeetDirectRelations(relationConfig({ objectApiName: 'Contact' }))).toBe(false);
  });

  it('gives no field that tells the relation, nor one the target takes only as it is created', () => {
    const rows = [row(0, { AccountId: ACCOUNT, ContactId: CONTACT, Roles: 'Buyer', Once__c: 1 })];
    expect(
      givenFieldsOf(rows, {
        creatable: new Set(['AccountId', 'ContactId', 'Roles', 'Once__c']),
        updatable: new Set(['Roles']),
      }),
    ).toEqual(['Roles']);
    expect(givenFieldsOf(rows, null)).toEqual(['Once__c', 'Roles']);
  });
});

describe('directRelationsOf', () => {
  it('finds the relation of the same contact and account, an id by either of its lengths', async () => {
    const target = holding({ Id: RELATION, AccountId: ACCOUNT, ContactId: CONTACT, Roles: null });
    const found = await directRelationsOf({
      config: relationConfig(),
      rows: [
        row(3, { AccountId: ACCOUNT.slice(0, 15), ContactId: CONTACT.slice(0, 15) }),
        row(4, { AccountId: OTHER, ContactId: CONTACT }),
        row(5, { AccountId: ACCOUNT, ContactId: null }),
      ],
      fields: ['Roles'],
      links: new SyncRunLinks(),
      query: target.query,
    });

    expect([...found.keys()]).toEqual([3]);
    expect(found.get(3)).toMatchObject({ id: RELATION, ofItsContact: false });
    expect(target.asked[0]).toMatch(
      /^SELECT Id, AccountId, ContactId, Roles FROM AccountContactRelation WHERE IsDirect = true AND ContactId IN \(/,
    );
  });

  it('asks two hundred contacts a statement', async () => {
    const target = holding();
    await directRelationsOf({
      config: relationConfig(),
      rows: Array.from({ length: 401 }, (_, n) =>
        row(n, { AccountId: ACCOUNT, ContactId: id('003', n + 1) }),
      ),
      fields: [],
      links: new SyncRunLinks(),
      query: target.query,
    });
    expect(target.asked.map((soql) => soql.match(/'/g)?.length)).toEqual([400, 400, 2]);
  });

  it('leaves to an upsert the relation that holds the row’s key, whatever the key', async () => {
    const target = holding({
      Id: RELATION,
      AccountId: ACCOUNT,
      ContactId: CONTACT,
      Key__c: 'R-1',
    });
    const find = (config: Partial<SyncObjectConfig>, payload: Record<string, unknown>) =>
      directRelationsOf({
        config: relationConfig({ operation: 'upsert', ...config }),
        rows: [row(0, { AccountId: ACCOUNT, ContactId: CONTACT, ...payload })],
        fields: [],
        links: new SyncRunLinks(),
        query: target.query,
      });

    expect((await find({ externalIdField: 'Key__c' }, { Key__c: 'R-1' })).size).toBe(0);
    expect((await find({ externalIdField: 'Key__c' }, { Key__c: 'R-2' })).size).toBe(1);
    expect((await find({}, { Id: RELATION.slice(0, 15) })).size).toBe(0);
    expect((await find({}, { Id: id('07k', 9) })).size).toBe(1);
    // Matched on the two it relates, the key's own read finds it.
    expect((await find({ matchKey: ['AccountId', 'ContactId'] }, {})).size).toBe(0);
  });

  it('tells, in a simulation, the relation of a contact the run would write without asking the target', async () => {
    const links = new SyncRunLinks();
    links.noteContactWritten(CONTACT, { account: ACCOUNT, created: true });
    links.noteContactWritten(id('003', 2), { account: ACCOUNT, created: false });
    const target = holding();
    const found = await directRelationsOf({
      config: relationConfig(),
      rows: [
        row(0, { AccountId: ACCOUNT, ContactId: CONTACT }),
        row(1, { AccountId: OTHER, ContactId: CONTACT }),
        row(2, { AccountId: ACCOUNT, ContactId: id('003', 2) }),
      ],
      fields: [],
      links,
      query: target.query,
      simulated: true,
    });
    expect([...found]).toEqual([
      [0, { ofItsContact: true }],
      [2, { ofItsContact: false }],
    ]);
    expect(target.asked).toEqual([]);
  });
});

describe('relationsGiven', () => {
  const held = { Id: RELATION, Roles: 'Sponsor', IsActive: true, Note__c: null };
  const rows = [
    row(0, { Roles: 'Buyer', IsActive: false, Note__c: 'met at the fair', MetBy__c: null }),
  ];
  const fields = ['IsActive', 'MetBy__c', 'Note__c', 'Roles'];

  it('gives the relation of a contact the run created every field it holds another value of', () => {
    const found = new Map([[0, { id: RELATION, held, ofItsContact: true }]]);
    expect(relationsGiven(rows, found, fields)).toEqual({
      updates: [{ Id: RELATION, IsActive: false, Note__c: 'met at the fair', Roles: 'Buyer' }],
      kept: { records: 0, fields: [] },
    });
  });

  it('fills only what the relation of an earlier contact holds empty, and names what it keeps', () => {
    const found = new Map([[0, { id: RELATION, held, ofItsContact: false }]]);
    expect(relationsGiven(rows, found, fields)).toEqual({
      updates: [{ Id: RELATION, Note__c: 'met at the fair' }],
      kept: { records: 1, fields: ['IsActive', 'Roles'] },
    });
  });

  it('sends one update for a relation two rows stand for, and none for one that lacks nothing', () => {
    const relation = { id: RELATION, held: { Roles: null }, ofItsContact: true };
    const two = [row(0, { Roles: 'Buyer' }), row(1, { Roles: 'Sponsor' })];
    expect(
      relationsGiven(
        two,
        new Map([
          [0, relation],
          [1, relation],
        ]),
        ['Roles'],
      ).updates,
    ).toEqual([{ Id: RELATION, Roles: 'Buyer' }]);
    const same = { id: RELATION, held: { Roles: 'Buyer' }, ofItsContact: true };
    expect(relationsGiven([two[0]], new Map([[0, same]]), ['Roles']).updates).toEqual([]);
  });
});

describe('giveDirectRelations', () => {
  const found = new Map([
    [0, { id: id('07k', 1), held: { Roles: null }, ofItsContact: true }],
    [1, { id: id('07k', 2), held: { Roles: null }, ofItsContact: true }],
  ]);
  const rows = [row(0, { Roles: 'Buyer' }), row(1, { Roles: 'Sponsor' })];

  it('counts what was given and says the first refusal, in the target’s words', async () => {
    const said = await giveDirectRelations({
      rows,
      found,
      fields: ['Roles'],
      target: null,
      update: async () => [
        { id: id('07k', 1), success: true, errors: [] },
        { success: false, errors: ['INVALID_FIELD: no'] },
      ],
    });
    expect(said).toEqual({ records: 2, given: 1, refusal: `${id('07k', 2)}: INVALID_FIELD: no` });
  });

  it('leaves what someone gave a relation since it was read, told from what each call reads, and counts it kept', async () => {
    const before = { Roles: null, IsActive: true, Rank__c: null };
    const said = await giveDirectRelations({
      rows: [0, 1, 2].map((at) => row(at, { Roles: 'Buyer', IsActive: false, Rank__c: 1 })),
      found: new Map([
        [0, { id: id('07k', 1), held: before, ofItsContact: false }],
        [1, { id: id('07k', 2), held: before, ofItsContact: true }],
        [2, { id: id('07k', 3), held: before, ofItsContact: false }],
      ]),
      fields: ['IsActive', 'Rank__c', 'Roles'],
      target: null,
      update: async (records, leaves) => {
        const now = [
          { ...before, Roles: 'Sponsor' },
          { ...before, Roles: 'Influencer' },
          { ...before, Roles: 'Owner', Rank__c: 9 },
        ];
        const left = records.map((record, at) => leaves(record, now[at]));
        expect(left).toEqual([['Roles'], ['Roles'], ['Rank__c', 'Roles']]);
        records.forEach((record, at) => left[at].forEach((field) => delete record[field]));
        return records.map(() => ({ success: true, errors: [] }));
      },
    });
    // The third, whole theirs, was given nothing.
    expect(said).toEqual({
      records: 3,
      given: 2,
      kept: { records: 3, fields: ['IsActive', 'Rank__c', 'Roles'] },
    });
  });

  it('sends a refused one again without the fields named, as often as another is, and stops when none is left', async () => {
    const sent: Array<Array<Record<string, unknown>>> = [];
    const refuse = (field: string): OperationOutcome => ({
      success: false,
      errors: [`INVALID: ${field}`],
      errorDetails: [{ statusCode: 'INVALID', message: field, fields: [field.toLowerCase()] }],
    });
    const said = await giveDirectRelations({
      rows: [
        row(0, { Roles: 'Buyer', IsActive: false, Rank__c: 1 }),
        row(1, { IsActive: false, Rank__c: 2 }),
      ],
      found,
      fields: ['IsActive', 'Rank__c', 'Roles'],
      target: null,
      update: async (records) => {
        sent.push(records);
        return records.map((record): OperationOutcome => {
          const refused = ['IsActive', 'Rank__c'].find((field) => field in record);
          return refused ? refuse(refused) : { success: true, errors: [] };
        });
      },
    });
    expect(sent).toEqual([
      [
        { Id: id('07k', 1), IsActive: false, Rank__c: 1, Roles: 'Buyer' },
        { Id: id('07k', 2), IsActive: false, Rank__c: 2 },
      ],
      [
        { Id: id('07k', 1), Rank__c: 1, Roles: 'Buyer' },
        { Id: id('07k', 2), Rank__c: 2 },
      ],
      [{ Id: id('07k', 1), Roles: 'Buyer' }],
    ]);
    expect(said).toEqual({
      records: 2,
      given: 1,
      refusal: `${id('07k', 2)}: INVALID: IsActive`,
      without: {
        records: 1,
        fields: ['IsActive', 'Rank__c'],
        refusal: `${id('07k', 1)}: INVALID: IsActive`,
      },
    });
  });

  it('tells apart a run whose every relation holds what the source holds', () => {
    expect(directRelationsFell(undefined)).toBe(false);
    expect(directRelationsFell({ records: 2, given: 2 })).toBe(false);
    expect(
      directRelationsFell({ records: 2, given: 1, kept: { records: 1, fields: ['Roles'] } }),
    ).toBe(false);
    expect(directRelationsFell({ records: 2, given: 1, refusal: 'no' })).toBe(true);
    expect(
      directRelationsFell({
        records: 2,
        given: 2,
        without: { records: 1, fields: ['IsActive'], refusal: 'no' },
      }),
    ).toBe(true);
  });

  it('keeps what a cancel left written, and says why the others went without', async () => {
    const said = await giveDirectRelations({
      rows,
      found,
      fields: ['Roles'],
      target: null,
      update: async () => {
        throw new WriteCancelledError('AccountContactRelation', [
          { id: id('07k', 1), success: true, errors: [] },
        ]);
      },
    });
    expect(said).toMatchObject({ records: 2, given: 1 });
    expect(said.refusal).toMatch(/cancelled after 1/);
  });

  it('makes an address it gives unreachable, as the rows the write sends are', async () => {
    const target = targetWriteFieldsOf({
      name: 'AccountContactRelation',
      fields: [{ name: 'Mail__c', createable: true, updateable: true, type: 'email' }],
    });
    const sent: Array<Record<string, unknown>> = [];
    const contactPoints = new ContactPointNeutralizer();
    const held = { Mail__c: null };
    await giveDirectRelations({
      // The second holds an address of its own, which the run leaves it.
      rows: [row(0, { Mail__c: 'jane@example.com' }), row(1, { Mail__c: 'john@example.com' })],
      found: new Map([
        [0, { id: RELATION, held, ofItsContact: true }],
        [1, { id: id('07k', 9), held: { Mail__c: 'its@own.test' }, ofItsContact: false }],
      ]),
      fields: ['Mail__c'],
      target,
      contactPoints,
      update: async (records) => {
        sent.push(...records);
        return records.map(() => ({ success: true, errors: [] }));
      },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0].Mail__c).not.toBe('jane@example.com');
    expect(contactPoints.report().values).toBe(1);
  });
});

describe('what a run and a simulation say of them', () => {
  const result: SyncObjectResult = {
    objectApiName: 'AccountContactRelation',
    operation: 'insert',
    processed: 0,
    success: 0,
    failed: 0,
    skipped: 1,
    conflictCount: 0,
    errors: [],
  };

  it('counts them skipped, and says nothing when none was taken', () => {
    expect(withDirectRelations(result, undefined)).toBe(result);
    expect(withDirectRelations(result, { records: 0, given: 0 })).toBe(result);
    expect(withDirectRelations(result, { records: 2, given: 1 })).toMatchObject({
      skipped: 3,
      directRelations: { records: 2, given: 1 },
    });
    expect(withDirectRelations(result, { unread: 'QUERY_TIMEOUT' }).errors[0]).toContain(
      'QUERY_TIMEOUT',
    );
    expect(simulatedDirectRelations(0)).toEqual({});
    expect(simulatedDirectRelations(2)).toEqual({ directRelations: 2 });
  });

  it('prints the target’s refusal and what a relation keeps', () => {
    expect(directRelationsLines(undefined)).toEqual([]);
    expect(
      directRelationsLines({
        records: 3,
        given: 1,
        refusal: 'INVALID_FIELD: no',
        kept: { records: 1, fields: ['Roles'] },
      }),
    ).toEqual([
      '3 record(s) linked to the relation the platform makes of their contact with its account, ' +
        "not written; 1 given the source's fields it lacked, the others left as they are " +
        '(INVALID_FIELD: no).',
      '1 of them keeps its own value of Roles, which the source holds another of: the target ' +
        'held the contact before the run, or someone has written to the relation since it was made.',
    ]);
    expect(
      directRelationsLines({
        records: 2,
        given: 2,
        without: { records: 1, fields: ['IsActive'], refusal: 'INVALID_FIELD: no' },
      }),
    ).toEqual([
      '2 record(s) linked to the relation the platform makes of their contact with its account, ' +
        "not written; 2 given the source's fields they lacked.",
      '1 of them given without IsActive, which the target refused (INVALID_FIELD: no).',
    ]);
    expect(directRelationsCheckLines({})).toEqual([]);
  });

  it('prints the contact roles linked to the ones the platform wrote before the relations', () => {
    expect(linkedToThePlatformLines({})).toEqual([]);
    expect(
      linkedToThePlatformLines({
        writtenByThePlatform: { records: 2, given: 1, refusal: 'INVALID_FIELD: no' },
        directRelations: { records: 1, given: 1 },
      }),
    ).toEqual([
      '2 record(s) linked to the contact role the platform wrote with their opportunity, for ' +
        "its contact, not written; 1 given the source's fields it lacked, the others left as " +
        'the platform wrote them (INVALID_FIELD: no).',
      '1 record(s) linked to the relation the platform makes of their contact with its account, ' +
        "not written; 1 given the source's fields it lacked.",
    ]);
  });

  it('prints the tasks linked to the ones the platform wrote for their email, and what they went without', () => {
    expect(
      linkedToThePlatformLines({
        objectApiName: 'Task',
        writtenByThePlatform: { records: 2, given: 1 },
        linkedWithout: [
          {
            field: 'Status',
            records: 1,
            why: 'refused',
            refusal: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: no',
          },
        ],
      }),
    ).toEqual([
      '2 record(s) linked to the task the platform wrote for their email, not written; 1 given ' +
        "the source's fields. Removing the run deletes them with the rest.",
      expect.stringMatching(/^1 linked without Status: .*INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST/),
    ]);
  });

  it('counts the records linked rather than written, whatever they were linked to', () => {
    expect(linkedOfTheResult({})).toBe(0);
    expect(
      linkedOfTheResult({
        writtenByThePlatform: { records: 2, given: 1 },
        directRelations: { records: 3, given: 0 },
        linkedToExisting: { records: 4, refusal: 'DUPLICATE_VALUE: held' },
        linkedToCreated: { records: 5 },
      }),
    ).toBe(14);
  });

  it('says of a contact an upsert would update that its relation keeps what it holds', () => {
    expect(
      directRelationsNotes([row(0, { Roles: 'Buyer' })], new Map([[0, { ofItsContact: false }]]), [
        'Roles',
      ]),
    ).toEqual([
      '1 record(s) would be linked to the relation the target holds of their contact with its ' +
        'account, not inserted: an update gives it the fields it holds empty, and it keeps its ' +
        'own value of the others.',
    ]);
  });

  it('takes the rows out of what the write is handed, each list alike', () => {
    const prepared = {
      records: [1, 2],
      sourceIds: ['a', 'b'],
      sources: ['A', 'B'],
      unsettled: [] as number[],
    };
    const taken = new Set([0]);
    expect(withoutTaken(prepared, taken)).toEqual({
      records: [2],
      sourceIds: ['b'],
      sources: ['B'],
      unsettled: [],
    });
    expect(withoutTaken({ ...prepared, unsettled: [1, 2] }, taken).unsettled).toEqual([2]);
  });

  it('reads the account a contact went in with, none when it holds none', () => {
    expect(writtenContactOf({ AccountId: ACCOUNT }, true)).toEqual({
      account: ACCOUNT,
      created: true,
    });
    expect(writtenContactOf({ AccountId: null }, false)).toEqual({ created: false });
  });
});

describe('directRelationsAtTheGate', () => {
  const rows: Record<string, Array<Record<string, unknown>>> = {
    Account: [{ Id: ACCOUNT }],
    Contact: [
      { Id: CONTACT, AccountId: ACCOUNT },
      { Id: id('003', 2), AccountId: OTHER },
    ],
    AccountContactRelation: [
      { Id: RELATION, AccountId: ACCOUNT, ContactId: CONTACT },
      { Id: id('07k', 2), AccountId: OTHER, ContactId: id('003', 2) },
      { Id: id('07k', 3), AccountId: OTHER, ContactId: CONTACT },
    ],
  };
  const ordered = (contact: Partial<SyncObjectConfig> = {}): SyncObjectConfig[] => [
    relationConfig({ objectApiName: 'Account' }),
    relationConfig({ objectApiName: 'Contact', ...contact }),
    relationConfig(),
  ];
  const told = (overrides: Partial<Parameters<typeof directRelationsAtTheGate>[0]> = {}) =>
    directRelationsAtTheGate({
      ordered: ordered(),
      leftOut: () => false,
      copied: () => undefined,
      takesAccount: async () => true,
      read: async (object) => rows[object.objectApiName],
      ...overrides,
    });

  it('counts the relation of each contact it creates with an account the target will hold', async () => {
    expect(await told()).toBe(1);
    // An account an earlier run wrote is there too.
    expect(await told({ earlier: new Map([[OTHER, 'x']]) })).toBe(2);
    // What an earlier run copied is not counted again.
    expect(
      await told({
        copied: (name) => (name === 'Contact' ? new Set([CONTACT.slice(0, 15)]) : undefined),
      }),
    ).toBe(0);
    expect(
      await told({
        copied: (name) =>
          name === 'AccountContactRelation' ? new Set([RELATION.slice(0, 15)]) : undefined,
      }),
    ).toBe(0);
  });

  it('says none where the contacts go without their account', async () => {
    expect(await told({ takesAccount: async () => false })).toBe(0);
    expect(await told({ ordered: ordered({ excludedFields: ['AccountId'] }) })).toBe(0);
  });

  it('cannot tell where the rows do not say it, or could not be read', async () => {
    const unread = {
      ordered: ordered(),
      leftOut: () => false,
      copied: () => undefined,
      takesAccount: async () => true,
    };
    expect(await directRelationsAtTheGate(unread)).toBeUndefined();
    expect(await told({ ordered: ordered({ operation: 'upsert' }) })).toBeUndefined();
    expect(await told({ leftOut: (name) => name === 'Account' })).toBeUndefined();
    expect(await told({ takesAccount: async () => undefined })).toBeUndefined();
    expect(
      await told({
        ordered: ordered({
          fieldMappings: [
            { sourceField: 'A', targetField: 'B', transformRules: [] },
          ] as unknown as SyncObjectConfig['fieldMappings'],
        }),
      }),
    ).toBeUndefined();
    expect(await told({ ordered: ordered().slice(2) })).toBeUndefined();
    expect(
      await told({
        read: async () => {
          throw new Error('QUERY_TIMEOUT');
        },
      }),
    ).toBeUndefined();
  });

  it('counts at most one a contact, and none for contacts sent without their account', () => {
    const written = [
      { objectApiName: 'Contact', operation: 'upsert', rows: 3 },
      { objectApiName: 'AccountContactRelation', operation: 'insert', rows: 10 },
    ];
    expect(relationsThePlatformMayMake(ordered(), written)).toBe(3);
    expect(relationsThePlatformMayMake(ordered({ excludedFields: ['AccountId'] }), written)).toBe(
      0,
    );
    expect(relationsThePlatformMayMake(ordered(), written.slice(1))).toBe(0);
  });
});
