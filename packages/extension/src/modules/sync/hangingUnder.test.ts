import { describe, expect, it } from 'vitest';
import type { SyncObjectConfig } from '@sandforge/shared';
import { fakeId } from '../../test/sampleSource.js';
import {
  DeletionsSimulated,
  deletionOrder,
  keptKeys,
  stillHanging,
  type HangingInput,
} from './hangingUnder.js';
import { FORGE_QUERY_MAX_RECORDS } from '../forge/queryAllPages.js';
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
    expect(under.said).toContain('The filter of Contact leaves them out, only the target holds');
    expect(under.said).toContain('or widen the filter of Contact');
    // Nothing is asked of the lookup the platform empties.
    expect(statements.map((soql) => soql.slice(0, soql.indexOf(' IN')))).toEqual([
      'SELECT Id, AccountId FROM Contact WHERE AccountId',
      'SELECT Id, WhatId FROM Task WHERE WhatId',
    ]);
  });

  it('holds the records one of an object without a filter hangs from, and offers none to widen', async () => {
    const under = await asked({ Task: [{ Id: fakeId('00T', 1), WhatId: B }] }).answer;

    expect([A, B].map(under.holds)).toEqual([false, true]);
    expect(under.said).toContain(
      '1 record(s) of Task still hang from them there and would be deleted with them. Only the ' +
        'target holds them, someone moved them there, or the run does not write that lookup or ' +
        'leaves it to the target. Move or delete those records of Task there; or delete',
    );
    expect(under.said).not.toContain('filter');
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
      Contact: [{ Id: C, AccountId: A }],
    };
    const { answer } = asked(rows, {
      objects: [object('Account'), object('Contact'), object('Pledge__c', 'Amount__c > 0')],
      kept: new Map([['Contact', keptKeys([C])]]),
    });

    const under = await answer;

    expect([A, B].map(under.holds)).toEqual([true, false]);
    expect(under.said).toContain('1 record(s) of Contact the run keeps in the target still hang');
    expect(under.said).toContain('Settle what the lines of Contact say of those it keeps');
  });

  it('asks nothing of an object no lookup of which its deletion takes along', async () => {
    const { answer, statements } = asked({}, { objects: [object('Account'), object('Pledge__c')] });

    expect((await answer).holds(A)).toBe(false);
    expect(statements).toEqual([]);
  });

  it('keeps a record of the object itself, and the one it hangs from, for what hangs from it', async () => {
    const describes = {
      ...DESCRIBES,
      Zone__c: {
        fields: [lookup('Parent__c', 'Zone__c')],
        childRelationships: [
          cascade('Zone__c', 'Parent__c'),
          cascade('Contact', 'Zone__c'),
          cascade('Contact', 'AccountId'),
        ],
      },
      Contact: { fields: [lookup('Zone__c', 'Zone__c')], childRelationships: [] },
    };
    const [top, middle, alone] = [1, 2, 3].map((at) => fakeId('a01', at));
    const { answer } = asked(
      {
        Contact: [{ Id: C, Zone__c: middle }],
        Zone__c: [{ Id: middle, Parent__c: top }],
      },
      {
        objectApiName: 'Zone__c',
        ids: [top, middle, alone],
        objects: [object('Zone__c'), object('Contact')],
        describe: async (name) => targetWriteFieldsOf(describes[name as keyof typeof describes]),
      },
    );

    // The platform deletes the middle one with the top one, and the contact with it.
    expect([top, middle, alone].map((await answer).holds)).toEqual([true, true, false]);
  });

  it('holds nothing for the records the platform made with the one deleted', async () => {
    const described: Record<string, Parameters<typeof targetWriteFieldsOf>[0]> = {
      Account: {
        fields: [],
        childRelationships: [
          cascade('Contact', 'AccountId'),
          cascade('AccountContactRelation', 'AccountId'),
        ],
      },
      Contact: { fields: [lookup('AccountId', 'Account'), { name: 'IsPersonAccount' }] },
      AccountContactRelation: { fields: [lookup('AccountId', 'Account'), { name: 'IsDirect' }] },
    };
    const { answer, statements } = asked(
      {
        Contact: [{ Id: C, AccountId: A, IsPersonAccount: true }],
        AccountContactRelation: [
          { Id: fakeId('07k', 1), AccountId: A, IsDirect: true },
          { Id: fakeId('07k', 2), AccountId: B, IsDirect: false },
        ],
      },
      {
        objects: ['Contact', 'AccountContactRelation'].map((name) => object(name)),
        describe: async (name) => targetWriteFieldsOf(described[name]),
      },
    );

    // An indirect relation is one somebody made.
    expect([A, B].map((await answer).holds)).toEqual([false, true]);
    expect(statements[0]).toContain('SELECT Id, AccountId, IsPersonAccount FROM Contact');
  });

  it('asks about fewer records when a read stops at the most one returns', async () => {
    const full = Array.from({ length: FORGE_QUERY_MAX_RECORDS }, () => ({ Id: C, AccountId: A }));
    const { answer } = asked(
      {},
      {
        objects: [object('Contact')],
        query: async (soql) => [
          ...(soql.includes(A) ? full : []),
          ...(soql.includes(B) && !soql.includes(A) ? [{ Id: D, AccountId: B }] : []),
        ],
      },
    );

    expect([A, B].map((await answer).holds)).toEqual([true, true]);
  });

  it('reads on by id for one record alone under which more hang than a read returns', async () => {
    // All of the first 50,000 go with the record; the one past them stays.
    const rows = Array.from({ length: FORGE_QUERY_MAX_RECORDS + 1 }, (_, n) => ({
      Id: fakeId('003', n + 1),
      AccountId: A,
    }));
    const statements: string[] = [];
    const along = new Set(rows.slice(0, -1).map(({ Id }) => Id.slice(0, 15)));
    const { answer } = asked(
      {},
      {
        ids: [A],
        objects: [object('Contact')],
        along: new Map([['Contact', along]]),
        query: async (soql) => {
          statements.push(soql);
          const after = /Id > '(\w+)'/.exec(soql)?.[1] ?? '';
          return rows.filter(({ Id }) => Id > after).slice(0, FORGE_QUERY_MAX_RECORDS);
        },
      },
    );

    const under = await answer;

    expect(under.holds(A)).toBe(true);
    expect(under.said).toContain('1 record(s) of Contact');
    expect(statements.map((soql) => soql.replace(/^.*\) ?/, ''))).toEqual([
      '',
      'ORDER BY Id',
      `AND Id > '${rows[FORGE_QUERY_MAX_RECORDS - 1].Id}' ORDER BY Id`,
    ]);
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
      { key: 'Moved', row: { Ext_Id__c: 'Moved', AccountId: B } },
      { key: 'Without', row: { Ext_Id__c: 'Without' } },
      { key: 'Same', row: { Ext_Id__c: 'Same', AccountId: A } },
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

    // Written without the lookup, or with the same one, a record stays where it is.
    const stays = [
      ...rows,
      { Id: without, Ext_Id__c: 'Without', AccountId: A },
      { Id: fakeId('003', 5), Ext_Id__c: 'Same', AccountId: A },
    ];
    const under = await asked({ Contact: stays }, { settled: simulated.settled }).answer;
    expect(under.holds(A)).toBe(true);
    expect(under.said).toContain('2 record(s) of Contact still hang from them');
  });
});

describe('the lookups a dry run finds set later', () => {
  const links = (copies: Record<string, string>, refused: readonly string[] = []) => ({
    targetOf: (id: string) => copies[id],
    refusedObjectOf: (id: string) => (refused.includes(id) ? 'Account' : undefined),
  });
  /** A contact written without its account, which the run sets once the accounts are in. */
  const contact = (parent: string, asRead = true) => {
    const simulated = new DeletionsSimulated();
    const row: Row = { Ext_Id__c: 'C' };
    const later = [{ row, field: 'AccountId', parent, asRead }];
    simulated.writes('Contact', 'Ext_Id__c', [{ key: 'C', row }], false, later);
    return { simulated, row };
  };
  const ask = (held: readonly string[]) => ({
    describe: async (name: string) => targetWriteFieldsOf(DESCRIBES[name]),
    query: async (soql: string) =>
      held.filter((id) => soql.includes(`'${id}'`)).map((Id) => ({ Id })),
  });

  it('go at the copy of the record they name', async () => {
    const { simulated, row } = contact(A);

    await simulated.setLater(links({ [A]: B }), ask([]));

    expect(row.AccountId).toBe(B);
    expect(simulated.without.size).toBe(0);
  });

  it('go as read when the target holds the record named, and stay unset when it does not', async () => {
    const [held, absent] = [contact(A), contact(A)];

    await held.simulated.setLater(links({}), ask([A]));
    await absent.simulated.setLater(links({}), ask([]));

    expect(held.row.AccountId).toBe(A);
    expect(held.simulated.without.size).toBe(0);
    expect(absent.row).not.toHaveProperty('AccountId');
    expect([...(absent.simulated.without.get('Contact') ?? [])]).toEqual(['AccountId']);
  });

  it('stay unset at a record refused, or at one of the same write with no copy', async () => {
    const [refused, own] = [contact(A), contact(A, false)];

    await refused.simulated.setLater(links({}, [A]), ask([A]));
    await own.simulated.setLater(links({}), ask([A]));

    for (const { simulated, row } of [refused, own]) {
      expect(row).not.toHaveProperty('AccountId');
      expect([...(simulated.without.get('Contact') ?? [])]).toEqual(['AccountId']);
    }
  });
});

describe('deletionOrder', () => {
  const describeOf = async (name: string) => targetWriteFieldsOf(DESCRIBES[name]);

  it('puts what goes with a record before it, whatever order they were written in', async () => {
    // Written before their account, as a cycle of lookups may have them.
    expect(await deletionOrder(['Pledge__c', 'Contact', 'Account'], describeOf)).toEqual([
      'Pledge__c',
      'Contact',
      'Account',
    ]);
  });

  it('puts the last written first when nothing says what goes with what', async () => {
    const refused = async (): Promise<never> => {
      throw new Error('no access');
    };

    expect(await deletionOrder(['Account', 'Contact'], refused)).toEqual(['Contact', 'Account']);
    expect(await deletionOrder(['Account', 'Contact'], undefined)).toEqual(['Contact', 'Account']);
  });
});
