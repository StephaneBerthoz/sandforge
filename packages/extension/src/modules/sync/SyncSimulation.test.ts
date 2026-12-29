import { describe, it, expect, vi } from 'vitest';
import type { ConflictRecord, SyncObjectConfig } from '@sandforge/shared';
import {
  keyBatches,
  refusedOnTheirFields,
  refusedOnUniqueValues,
  repeatedKeysOf,
  simulateObjectOutcome,
  simulationKey,
  soqlLiteral,
  targetKeyOf,
  targetLookup,
  writeCallsOf,
  type ObjectSimulationInput,
} from './SyncSimulation';
import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import type { FieldInfo } from '../forge/ForgeExecutor.js';

function objectConfig(overrides: Partial<SyncObjectConfig> = {}): SyncObjectConfig {
  return {
    objectApiName: 'Account',
    operation: 'upsert',
    externalIdField: 'Ext_Id__c',
    fieldMappings: [],
    transformRules: [],
    excludedFields: [],
    addOnFields: [],
    batchSize: 200,
    insertOrder: 0,
    ...overrides,
  };
}

function input(overrides: Partial<ObjectSimulationInput> = {}): ObjectSimulationInput {
  return {
    objectConfig: objectConfig(),
    read: 0,
    records: [],
    leftOut: [],
    inTarget: new Map(),
    conflicts: [],
    unsettled: [],
    matchField: 'Ext_Id__c',
    writable: null,
    ...overrides,
  };
}

describe('targetKeyOf', () => {
  it('finds an upsert by its External ID, an update and a delete by Id, an insert by nothing', () => {
    expect(targetKeyOf(objectConfig({ operation: 'upsert' }))).toBe('Ext_Id__c');
    expect(targetKeyOf(objectConfig({ operation: 'update' }))).toBe('Id');
    expect(targetKeyOf(objectConfig({ operation: 'delete' }))).toBe('Id');
    expect(targetKeyOf(objectConfig({ operation: 'insert' }))).toBeNull();
  });
});

describe('simulationKey', () => {
  it('matches a key whatever its case, as the platform matches a text External ID', () => {
    expect(simulationKey('AbC-1')).toBe('abc-1');
    expect(simulationKey(42)).toBe('42');
  });

  it('reads an empty or missing key as none', () => {
    expect(simulationKey('')).toBeNull();
    expect(simulationKey(null)).toBeNull();
    expect(simulationKey(undefined)).toBeNull();
    expect(simulationKey({ nested: true })).toBeNull();
  });
});

describe('soqlLiteral and keyBatches', () => {
  it('quotes and escapes text, and leaves a number bare as its field compares it', () => {
    expect(soqlLiteral("O'Brien")).toBe("'O\\'Brien'");
    expect(soqlLiteral(7)).toBe('7');
    expect(soqlLiteral(-900000000001)).toBe('-900000000001.0');
    expect(soqlLiteral(true)).toBe('true');
  });

  it('keeps a lookup to two hundred keys and to a length an address carries', () => {
    const ids = Array.from({ length: 450 }, (_, i) => `001${String(i).padStart(15, '0')}`);
    const batches = keyBatches(ids);
    expect(batches.map((b) => b.length)).toEqual([181, 181, 88]);
    expect(batches.flat()).toEqual(ids);
    for (const batch of batches) {
      expect(batch.map(soqlLiteral).join(', ').length).toBeLessThanOrEqual(4_000);
    }

    const short = Array.from({ length: 450 }, (_, i) => i);
    expect(keyBatches(short).map((b) => b.length)).toEqual([200, 200, 50]);
  });

  // An address carries an accented letter as six characters, a Japanese one
  // as nine: two hundred such names, short as they are written, were one read
  // of an address longer than an org answers.
  it('keeps a lookup of accents and signs to what an address carries, each of them encoded', () => {
    for (const [name, letters] of [
      ['Hôtel réservé à l’été', 21],
      ['株式会社東京北区赤羽支店', 12],
    ] as const) {
      expect(name).toHaveLength(letters);
      const keys = Array.from({ length: 450 }, (_, i) => `${name} ${i}`);
      const batches = keyBatches(keys);

      expect(batches.flat()).toEqual(keys);
      for (const batch of batches) {
        expect(encodeURIComponent(batch.map(soqlLiteral).join(', ')).length).toBeLessThanOrEqual(
          12_000,
        );
      }
      // No shorter than it has to be.
      expect(batches.length).toBeLessThanOrEqual(8);
    }
  });
});

describe('targetLookup', () => {
  it('asks the target for the keys a few hundred at a time and answers the ones it holds', async () => {
    const query = vi.fn(async (soql: string) => ({
      done: true,
      records: soql.includes("'A-1'") ? [{ Ext_Id__c: 'a-1' }] : [],
    }));
    const lookup = targetLookup({ query, queryMore: vi.fn() });

    const held = await lookup('tgt', objectConfig(), 'Ext_Id__c', ['A-1', 'A-2']);

    expect(query).toHaveBeenCalledWith(
      "SELECT Ext_Id__c FROM Account WHERE Ext_Id__c IN ('A-1', 'A-2')",
    );
    expect([...held]).toEqual([['a-1', 1]]);
  });

  it('finds a number key past 2,147,483,647, which the org refuses written bare', async () => {
    const rows = [{ Number__c: 900000000001 }, { Number__c: 12 }];
    const query = vi.fn(async (soql: string) => ({
      done: true,
      records: selectFrom(rows, parseSoql(soql)),
    }));
    const lookup = targetLookup({ query, queryMore: vi.fn() });

    const held = await lookup('tgt', objectConfig(), 'Number__c', [900000000001, 900000000002]);

    expect([...held]).toEqual([['900000000001', 1]]);
  });

  it('counts the target records each key matches, since an External ID need not be unique', async () => {
    const query = vi.fn(async () => ({
      done: true,
      records: [{ Ext_Id__c: 'A-1' }, { Ext_Id__c: 'a-1' }, { Ext_Id__c: 'A-2' }],
    }));
    const lookup = targetLookup({ query, queryMore: vi.fn() });

    const held = await lookup('tgt', objectConfig(), 'Ext_Id__c', ['A-1', 'A-2']);

    expect(held.get('a-1')).toBe(2);
    expect(held.get('a-2')).toBe(1);
  });

  it('stops between two lookups once the simulation is cancelled', async () => {
    const stop = new AbortController();
    const query = vi.fn(async () => {
      stop.abort();
      return { done: true, records: [] };
    });
    const lookup = targetLookup({ query, queryMore: vi.fn() }, stop.signal);
    const keys = Array.from({ length: 300 }, (_, i) => i);

    await expect(lookup('tgt', objectConfig(), 'Number__c', keys)).rejects.toThrow('cancelled');
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('refuses a key field that is not a field name before asking anything', async () => {
    const query = vi.fn();
    const lookup = targetLookup({ query, queryMore: vi.fn() });

    await expect(lookup('tgt', objectConfig(), 'Id) OR (Name', ['x'])).rejects.toThrow(
      'Invalid Salesforce API name',
    );
    expect(query).not.toHaveBeenCalled();
  });
});

describe('simulateObjectOutcome', () => {
  it('counts every record of an insert as one the target would create', () => {
    const outcome = simulateObjectOutcome(
      input({
        objectConfig: objectConfig({ operation: 'insert', externalIdField: undefined }),
        read: 3,
        records: [{ Name: 'A' }, { Name: 'B' }, { Name: 'C' }],
      }),
    );

    expect(outcome).toMatchObject({ read: 3, insert: 3, update: 0, refused: 0, skipped: 0 });
  });

  it('splits an upsert into the records the target holds and the ones it would create', () => {
    const outcome = simulateObjectOutcome(
      input({
        read: 3,
        records: [{ Ext_Id__c: 'A-1' }, { Ext_Id__c: 'a-2' }, { Ext_Id__c: 'A-3' }],
        inTarget: new Map([
          ['a-1', 1],
          ['a-2', 1],
        ]),
      }),
    );

    expect(outcome).toMatchObject({ insert: 1, update: 2, refused: 0 });
  });

  it('counts as refused an upsert whose key matches several target records, and says why', () => {
    // Run against a target earlier copies had filled, seven keyed accounts
    // matched fifty-six: each upsert would have been refused, not updated.
    const sent = [
      { Ext_Id__c: 'A-1', Name: 'Acme' },
      { Ext_Id__c: 'A-2', Name: 'Globex' },
    ];
    const outcome = simulateObjectOutcome(
      input({
        read: 2,
        records: sent,
        unsettled: sent,
        inTarget: new Map([
          ['a-1', 3],
          ['a-2', 1],
        ]),
        conflicts: [
          {
            objectApiName: '',
            recordId: 'A-1',
            sourceValues: {},
            targetValues: {},
            conflictFields: ['Name'],
          },
        ],
      }),
    );

    expect(outcome).toMatchObject({ insert: 0, update: 1, refused: 1 });
    // Refused, it writes nothing, so its differences settle nothing.
    expect(outcome.conflicts).toBe(0);
    expect(outcome.notes).toEqual([
      '1 record(s) match more than one record of the target on Ext_Id__c: an upsert finds no single record to update, and the target refuses it.',
    ]);
  });

  it('counts an upsert record without its key as refused, and says why', () => {
    const outcome = simulateObjectOutcome(
      input({ read: 2, records: [{ Ext_Id__c: '' }, { Ext_Id__c: 'A-1' }] }),
    );

    expect(outcome).toMatchObject({ insert: 1, refused: 1 });
    expect(outcome.notes).toEqual([
      '1 record(s) carry no value in Ext_Id__c: an upsert matches on it, and the target refuses a record without one.',
    ]);
  });

  it('counts an update or a delete by an Id the target does not hold as refused', () => {
    const update = simulateObjectOutcome(
      input({
        objectConfig: objectConfig({ operation: 'update' }),
        records: [{ Id: '001A' }, { Id: '001B' }],
        inTarget: new Map([['001a', 1]]),
      }),
    );
    const del = simulateObjectOutcome(
      input({
        objectConfig: objectConfig({ operation: 'delete' }),
        records: [{ Id: '001A' }, { Id: '001B' }, {}],
        inTarget: new Map([['001b', 1]]),
      }),
    );

    expect(update).toMatchObject({ update: 1, refused: 1, delete: 0 });
    expect(update.notes[0]).toContain('an update finds no record there');
    expect(del).toMatchObject({ delete: 1, refused: 1, skipped: 1, update: 0 });
    expect(del.notes).toEqual([
      expect.stringContaining('a delete finds no record there'),
      '1 record(s) carry no Id: a delete sends ids alone, so the run leaves them out.',
    ]);
  });

  it('counts as refused an upsert on the Id the target does not hold, which creates no record', () => {
    // An upsert on the Id updates the record of that id; the platform never
    // creates one with an id it is given, and the id is the source's.
    const records = [{ Id: '001000000000001AAA' }, { Id: '001000000000002AAA' }];
    const outcome = simulateObjectOutcome(
      input({
        objectConfig: objectConfig({ externalIdField: undefined }),
        read: 2,
        records,
        matchField: 'Id',
        inTarget: new Map([['001000000000001aaa', 1]]),
      }),
    );

    expect(outcome).toMatchObject({ insert: 0, update: 1, refused: 1 });
    expect(outcome.notes).toEqual([
      '1 record(s) carry an Id the target does not hold: an upsert on the Id finds no record ' +
        "there and creates none, and the target refuses it. Two orgs share a record's Id only " +
        'when it was copied with the org.',
    ]);
  });

  it('counts the rows left to the platform as skipped, each kind said as a run says it', () => {
    const outcome = simulateObjectOutcome(
      input({
        objectConfig: objectConfig({ objectApiName: 'FeedItem', operation: 'insert' }),
        read: 3,
        records: [{ Body: 'hello' }],
        leftOut: [
          {
            objectApiName: 'FeedItem',
            why: { rows: { field: 'Type', value: 'TrackedChange', noun: 'tracked change' } },
            count: 2,
          },
        ],
      }),
    );

    expect(outcome).toMatchObject({ read: 3, insert: 1, skipped: 2 });
    expect(outcome.notes).toEqual(['2 tracked changes left out: the platform writes them itself']);
  });

  it('counts a conflict only on a field the run writes, and names those fields', () => {
    const conflicts: ConflictRecord[] = [
      {
        objectApiName: '',
        recordId: 'A-1',
        sourceValues: {},
        targetValues: {},
        // The audit fields and the target's own id differ on every record.
        conflictFields: ['Id', 'attributes', 'LastModifiedDate', 'Phone', 'Name'],
      },
      {
        objectApiName: '',
        recordId: 'A-2',
        sourceValues: {},
        targetValues: {},
        conflictFields: ['SystemModstamp', 'Id'],
      },
      {
        objectApiName: '',
        recordId: 'A-3',
        sourceValues: {},
        targetValues: {},
        // Only the target carries it: the run does not write it.
        conflictFields: ['Description', 'Phone'],
      },
    ];
    const sent = [
      { Id: '001S1', Ext_Id__c: 'A-1', Name: 'Acme', Phone: '1', LastModifiedDate: 'x' },
      { Id: '001S2', Ext_Id__c: 'A-2', Name: 'Globex', SystemModstamp: 'y' },
      { Id: '001S3', Ext_Id__c: 'A-3', Phone: '3' },
    ];

    const outcome = simulateObjectOutcome(
      input({
        records: sent,
        unsettled: sent,
        inTarget: new Map([
          ['a-1', 1],
          ['a-2', 1],
          ['a-3', 1],
        ]),
        conflicts,
        writable: new Set(['Name', 'Phone', 'Description', 'Ext_Id__c']),
      }),
    );

    expect(outcome.conflicts).toBe(2);
    expect(outcome.conflictFields).toEqual(['Phone', 'Name']);
  });

  it('takes every field the records carry as written when the target could not say', () => {
    const sent = [{ Ext_Id__c: 'A-1', Custom__c: 'x' }];
    const outcome = simulateObjectOutcome(
      input({
        records: sent,
        unsettled: sent,
        conflicts: [
          {
            objectApiName: '',
            recordId: 'A-1',
            sourceValues: {},
            targetValues: {},
            conflictFields: ['Custom__c'],
          },
        ],
      }),
    );

    expect(outcome.conflicts).toBe(1);
    expect(outcome.conflictFields).toEqual(['Custom__c']);
  });
});

describe('refusedOnUniqueValues', () => {
  it('links a row to the one record of the target that holds its unique value, and refuses the rest', () => {
    const rows = [
      { Name: 'Held once', Ext_Id__c: 'A' },
      { Name: 'Held twice', Ext_Id__c: 'B' },
      { Name: 'New', Ext_Id__c: 'C' },
      { Name: 'Sent before', Ext_Id__c: 'c' },
      { Name: 'No value', Ext_Id__c: null },
    ];
    const held = new Map([
      [
        'Ext_Id__c',
        new Map([
          ['a', 1],
          ['b', 2],
        ]),
      ],
    ]);

    const { linked, refused, notes } = refusedOnUniqueValues(rows, held);

    expect([...linked]).toEqual([0]);
    expect([...refused].sort()).toEqual([1, 3]);
    expect(notes).toEqual([
      'LINKED_TO_EXISTING: 1 record(s) hold a Ext_Id__c the target keeps unique, which a record ' +
        'of the target holds already: it refuses them as duplicates (DUPLICATE_VALUE) and names ' +
        'that record, which the run links them to — what it writes under them points at that record.',
      '2 record(s) hold a Ext_Id__c the target keeps unique, which several records of the target ' +
        'hold already (1) or a record sent before them holds (1): it refuses them (DUPLICATE_VALUE).',
    ]);
  });

  it('refuses a row whose value is the run’s own, and links the one beside it on the source’s', () => {
    const rows = [{ Email: 'a@x.test' }, { Email: 'b@x.test' }];
    const held = new Map([
      [
        'Email',
        new Map([
          ['a@x.test', 1],
          ['b@x.test', 1],
        ]),
      ],
    ]);

    const { linked, refused, refusedFor } = refusedOnUniqueValues(
      rows,
      held,
      (position) => new Set(position === 0 ? ['Email'] : []),
    );

    expect([...linked]).toEqual([1]);
    expect([...refused]).toEqual([0]);
    expect(refusedFor).toEqual([
      expect.objectContaining({
        code: 'DUPLICATE_VALUE',
        rows: 1,
        note: expect.stringContaining('the run links them to none'),
      }),
    ]);
  });

  it('says of a row linked on a number kept for fiction that the run looks at the name first', () => {
    const rows = [
      { Name: 'Doe', Phone__c: '+33 6 39 98 12 34' },
      { Name: 'Roe', Phone__c: '+33 1 40 20 50 50' },
    ];
    const held = new Map([
      ['Phone__c', new Map(rows.map(({ Phone__c }) => [simulationKey(Phone__c) ?? '', 1]))],
    ]);

    const { linked, notes } = refusedOnUniqueValues(rows, held);

    expect([...linked]).toEqual([0, 1]);
    expect(notes[0]).toContain('LINKED_TO_EXISTING: 2 record(s)');
    expect(notes[0]).toContain(
      '1 of them on a phone number of the range kept for fiction, which two people may share',
    );
    expect(notes[0]).toContain('refuses it otherwise');
  });

  it('links no row another unique field refuses', () => {
    const rows = [{ Ext_Id__c: 'A', Code__c: 'X' }];
    const held = new Map([
      ['Ext_Id__c', new Map([['a', 1]])],
      ['Code__c', new Map([['x', 2]])],
    ]);

    const { linked, refused } = refusedOnUniqueValues(rows, held);

    expect([...linked]).toEqual([]);
    expect([...refused]).toEqual([0]);
  });

  it('gives the code of the rows it counts refused, never of those it links', () => {
    const rows = [{ Ext_Id__c: 'A' }, { Ext_Id__c: 'B' }, { Ext_Id__c: 'b' }];
    const held = new Map([['Ext_Id__c', new Map([['a', 1]])]]);

    const { refusedFor } = refusedOnUniqueValues(rows, held);

    expect(refusedFor).toEqual([expect.objectContaining({ code: 'DUPLICATE_VALUE', rows: 1 })]);
  });
});

describe('refusedOnTheirFields', () => {
  /** Required of a contact, which an org with person accounts shows on every account. */
  const birthDate: FieldInfo = {
    name: 'Birth_Date__pc',
    type: 'date',
    queryable: true,
    createable: true,
    nillable: false,
    isReference: false,
  };
  const row = (payload: Record<string, unknown>, person: boolean) => ({
    payload,
    source: { ...payload, IsPersonAccount: person },
    creates: true,
  });

  it('counts the person accounts refused without a field the target requires of its contacts, and no company’s account', () => {
    const { refused, refusedFor } = refusedOnTheirFields(
      'Account',
      [
        row({ Name: 'Acme' }, false),
        row({ LastName: 'Roe' }, true),
        row({ LastName: 'Doe', Birth_Date__pc: '1980-02-03' }, true),
        // The source may hold no person account at all, and say nothing of it.
        { payload: { Name: 'Globex' }, source: { Name: 'Globex' }, creates: true },
      ],
      [birthDate],
    );

    expect([...refused]).toEqual([1]);
    expect(refusedFor).toEqual([
      {
        code: 'REQUIRED_FIELD_MISSING',
        rows: 1,
        note:
          '1 record(s) leave Birth_Date__pc empty, which the target requires: it refuses them ' +
          '(REQUIRED_FIELD_MISSING).',
      },
    ]);
  });
});

describe('writeCallsOf', () => {
  it('sends an object up to the Bulk API threshold in REST calls of its batch size', () => {
    const calls = writeCallsOf(5, 2, 200);

    expect(calls.job).toBe(false);
    expect([0, 1, 2, 3, 4].map(calls.callOf)).toEqual([0, 0, 1, 1, 2]);
  });

  it('sends one past it as a Bulk API job, which the platform writes in batches of ten thousand', () => {
    const calls = writeCallsOf(25_000, 200, 200);

    expect(calls.job).toBe(true);
    expect([0, 9_999, 10_000, 24_999].map(calls.callOf)).toEqual([0, 0, 1, 2]);
  });
});

describe('repeatedKeysOf', () => {
  it('refuses every record of a call another of which carries its key, whatever the case', () => {
    const repeated = repeatedKeysOf(
      'Email',
      ['a@example.com', 'b@example.com', 'a@example.com', null, null],
      ['insert', 'insert', 'insert', 'noKey', 'noKey'],
      writeCallsOf(5, 200, 200),
    );

    expect([...repeated.refused].sort()).toEqual([0, 2]);
    expect(repeated.updated.size).toBe(0);
    expect(repeated.refusedFor).toEqual([
      expect.objectContaining({ code: 'DUPLICATE_VALUE', rows: 2 }),
    ]);
  });

  it('updates, in a later REST call, the record an earlier call created of the same key', () => {
    const repeated = repeatedKeysOf(
      'Email',
      ['a@example.com', 'a@example.com', 'a@example.com'],
      ['insert', 'insert', 'insert'],
      writeCallsOf(3, 1, 200),
    );

    expect(repeated.refused.size).toBe(0);
    expect([...repeated.updated]).toEqual([1, 2]);
    expect(repeated.refusedFor).toEqual([]);
  });

  it('leaves as counted, and says so, a key repeated in another batch of a Bulk API job', () => {
    const keys = Array.from({ length: 10_001 }, (_, i) => (i === 10_000 ? 'k-0' : `k-${i}`));
    const repeated = repeatedKeysOf(
      'Ext_Id__c',
      keys,
      keys.map(() => 'insert' as const),
      writeCallsOf(keys.length, 200, 200),
    );

    expect(repeated.refused.size).toBe(0);
    expect(repeated.updated.size).toBe(0);
    expect(repeated.notes).toEqual([
      '1 record(s) carry the Ext_Id__c of a record in another batch of the Bulk API job: the ' +
        'platform may write the batches at once, so whether each updates the record the other ' +
        'created or creates one of its own cannot be told before the run.',
    ]);
  });
});
