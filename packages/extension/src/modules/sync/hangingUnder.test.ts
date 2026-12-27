import { describe, expect, it } from 'vitest';
import type { SyncObjectConfig } from '@sandforge/shared';
import { fakeId } from '../../test/sampleSource.js';
import { DeletionsSimulated, keptKeys, stillHanging, type HangingInput } from './hangingUnder.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';

type Row = Record<string, unknown>;

const lookup = (name: string, ...referenceTo: string[]) => ({
  name,
  type: 'reference',
  createable: true,
  referenceTo,
});
const cascade = (childSObject: string, field: string, cascadeDelete = true) => ({
  childSObject,
  field,
  cascadeDelete,
});
const DESCRIBES: Record<string, Parameters<typeof targetWriteFieldsOf>[0]> = {
  Account: {
    fields: [],
    childRelationships: [
      cascade('Contact', 'AccountId'),
      cascade('Task', 'WhatId'),
      // The platform empties this one, as it did in the source.
      cascade('Contact', 'Former_Account__c', false),
    ],
  },
  Contact: {
    fields: [lookup('AccountId', 'Account'), lookup('Former_Account__c', 'Account')],
    childRelationships: [cascade('Pledge__c', 'Contact__c')],
  },
  Task: { fields: [lookup('WhatId', 'Account', 'Opportunity')], childRelationships: [] },
  Pledge__c: { fields: [lookup('Contact__c', 'Contact')], childRelationships: [] },
};

const object = (objectApiName: string, where?: string): SyncObjectConfig => ({
  objectApiName,
  operation: 'upsert',
  externalIdField: 'Ext_Id__c',
  ...(where ? { where } : {}),
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder: 0,
});

const [A, B] = [fakeId('001', 1), fakeId('001', 2)];
const [C, D] = [fakeId('003', 1), fakeId('003', 2)];

/** What a target holding `rows` answers of what hangs from A and B. */
const asked = (rows: Record<string, Row[]>, more: Partial<HangingInput> = {}) => {
  const statements: string[] = [];
  const answer = stillHanging({
    objectApiName: 'Account',
    ids: [A, B],
    objects: [object('Account'), object('Contact', "LastName = 'C'"), object('Task')],
    kept: new Map(),
    describe: async (name) => targetWriteFieldsOf(DESCRIBES[name]),
    query: async (soql) => {
      statements.push(soql);
      const [, name, field] = /FROM (\w+) WHERE (\w+) IN/.exec(soql) ?? [];
      return (rows[name] ?? []).filter((row) => soql.includes(`'${String(row[field])}'`));
    },
    ...more,
  });
  return { statements, answer };
};

describe('stillHanging', () => {
  it('holds the records one of a filtered object hangs from, and no other', async () => {
    const { answer, statements } = asked({ Contact: [{ Id: C, AccountId: A }] });

    const under = await answer;

    expect([A, B].map(under.holds)).toEqual([true, false]);
    expect(under.said).toContain('1 record(s) of Account the source deleted are kept');
    // The object without a filter is not asked about, nor the lookup the platform empties.
    expect(statements).toHaveLength(1);
    expect(statements[0]).toMatch(/^SELECT Id, AccountId FROM Contact WHERE AccountId IN/);
  });

  it('holds nothing under a lookup the platform empties, whatever hangs there', async () => {
    const under = await asked({ Contact: [{ Id: C, Former_Account__c: A }] }).answer;

    expect(under.holds(A)).toBe(false);
    expect(under.said).toBeUndefined();
  });

  it('asks about every lookup when the target does not say which it empties', async () => {
    const under = await asked(
      { Contact: [{ Id: C, Former_Account__c: A }] },
      {
        describe: async (name) =>
          targetWriteFieldsOf({ ...DESCRIBES[name], childRelationships: undefined }),
      },
    ).answer;

    expect(under.holds(A)).toBe(true);
  });

  it('holds what a record the run keeps hangs from, though its object has no filter', async () => {
    const rows = {
      Contact: [
        { Id: C, AccountId: A },
        { Id: D, AccountId: B },
      ],
    };
    const { answer } = asked(rows, {
      objects: [object('Account'), object('Contact'), object('Pledge__c', 'Amount__c > 0')],
      kept: new Map([['Contact', keptKeys([C])]]),
    });

    const under = await answer;

    expect([A, B].map(under.holds)).toEqual([true, false]);
    expect(under.said).toContain('1 record(s) of Contact the run keeps in the target still hang');
    expect(under.said).toContain('or settle what the lines of Contact say of those it keeps');
  });

  it('asks nothing for a run with neither a filter nor a record kept', async () => {
    const { answer, statements } = asked(
      { Contact: [{ Id: C, AccountId: A }] },
      { objects: [object('Account', "Name != 'A'"), object('Contact')] },
    );

    expect((await answer).holds(A)).toBe(false);
    expect(statements).toEqual([]);
  });

  it('asks about 200 records a statement, and keeps those of a statement refused', async () => {
    const ids = Array.from({ length: 401 }, (_, at) => fakeId('001', at + 1));
    let statements = 0;
    const under = await stillHanging({
      objectApiName: 'Account',
      ids,
      objects: [object('Contact', "LastName = 'C'")],
      kept: new Map(),
      describe: async (name) => targetWriteFieldsOf(DESCRIBES[name]),
      query: async () => {
        statements += 1;
        if (statements === 2) throw new Error('UNABLE_TO_LOCK_ROW');
        return [];
      },
    });

    expect(statements).toBe(3);
    expect(ids.filter(under.holds)).toEqual(ids.slice(200, 400));
    expect(under.said).toContain('200 record(s) of Account');
    expect(under.said).toContain('UNABLE_TO_LOCK_ROW');
  });

  it('keeps every record when the object cannot be described, or nothing asked', async () => {
    const refused = await asked(
      {},
      {
        describe: async () => {
          throw new Error('no access');
        },
      },
    ).answer;
    const silent = await asked({}, { query: undefined }).answer;

    expect([refused, silent].map((under) => under.holds(A))).toEqual([true, true]);
  });

  it('leaves out, of a dry run, what the run would have moved or deleted by then', async () => {
    const simulated = new DeletionsSimulated();
    simulated.writes('Contact', 'Ext_Id__c', [
      { key: 'Moved', fields: ['Ext_Id__c', 'AccountId'] },
      { key: 'Without', fields: ['Ext_Id__c'] },
    ]);
    simulated.names('Contact', [D]);
    const [moved, without] = [fakeId('003', 3), fakeId('003', 4)];
    const rows = [
      { Id: moved, Ext_Id__c: 'moved', AccountId: A },
      { Id: D, Ext_Id__c: 'deleted', AccountId: A },
    ];

    const { answer, statements } = asked({ Contact: rows }, { settled: simulated.settled });
    expect((await answer).holds(A)).toBe(false);
    expect(statements[0]).toContain('SELECT Id, AccountId, Ext_Id__c FROM Contact');

    // Written without the lookup, the record stays where it is.
    const stays = [...rows, { Id: without, Ext_Id__c: 'Without', AccountId: A }];
    const under = await asked({ Contact: stays }, { settled: simulated.settled }).answer;
    expect(under.holds(A)).toBe(true);
    expect(under.said).toContain('1 record(s) of Contact the run does not carry');
  });
});
