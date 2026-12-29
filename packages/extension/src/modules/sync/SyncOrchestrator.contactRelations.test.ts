import { describe, it, expect } from 'vitest';
import type { SyncConfig, SyncObjectConfig, SyncWriteCheck } from '@sandforge/shared';
import { SyncOrchestrator, type SyncOrchestratorDeps } from './SyncOrchestrator.js';
import { DataSync, type OperationOutcome } from './DataSync.js';
import type { SyncCountedWrite, SyncWriteGate } from './SyncRunGate.js';
import type { SyncCreationRecorder } from './SyncRunCreations.js';
import { targetWriteFieldsOf, type TargetWriteFields } from './targetWriteFields.js';
import { FieldMappingService } from './FieldMapping.js';
import { TransformPipeline } from './TransformPipeline.js';
import { ConflictResolver } from './ConflictResolver.js';

/*
 * A Sync of accounts, their contacts and the relations between them, in an
 * org with Contacts to Multiple Accounts. Run for real, a contact inserted
 * with its account is given by the platform, as it is taken, the direct
 * relation of the two, with no role; the relation the source holds of them,
 * sent beside it, was refused for that record: four of ten, a run told
 * partial, and the role on one of them not copied. The target here answers
 * as that org did.
 */

const ACME = '001000000000001AAA';
const GLOBEX = '001000000000002AAA';
const JANE = '003000000000001AAA';
const JOHN = '003000000000002AAA';
/** Jane's own account, with a role on it. */
const JANE_ACME = '07k000000000001AAA';
/** John's, no longer active. */
const JOHN_GLOBEX = '07k000000000002AAA';
/** Jane, related to John's account too. */
const JANE_GLOBEX = '07k000000000003AAA';

const RELATION = 'AccountContactRelation';

/** The words the org refuses a second relation of a contact and an account with. */
const ALREADY_RELATED =
  'DUPLICATE_VALUE: This contact already has a relationship with this account. [ContactId]';

const DESCRIBES: Record<string, TargetWriteFields> = {
  Account: targetWriteFieldsOf({
    name: 'Account',
    fields: [{ name: 'Name', createable: true, updateable: true, type: 'string', nillable: false }],
  }),
  Contact: targetWriteFieldsOf({
    name: 'Contact',
    fields: [
      { name: 'LastName', createable: true, updateable: true, type: 'string', nillable: false },
      {
        name: 'AccountId',
        createable: true,
        updateable: true,
        type: 'reference',
        nillable: true,
        referenceTo: ['Account'],
      },
    ],
  }),
  [RELATION]: targetWriteFieldsOf({
    name: RELATION,
    fields: [
      {
        name: 'AccountId',
        createable: true,
        updateable: false,
        type: 'reference',
        nillable: false,
        referenceTo: ['Account'],
      },
      {
        name: 'ContactId',
        createable: true,
        updateable: false,
        type: 'reference',
        nillable: false,
        referenceTo: ['Contact'],
      },
      { name: 'IsDirect', createable: false, updateable: false, type: 'boolean' },
      { name: 'Roles', createable: true, updateable: true, type: 'multipicklist', nillable: true },
      { name: 'IsActive', createable: true, updateable: true, type: 'boolean', nillable: false },
      { name: 'Key__c', createable: true, updateable: true, type: 'string', nillable: true },
      {
        name: 'MetBy__c',
        createable: true,
        updateable: true,
        type: 'reference',
        nillable: true,
        referenceTo: ['Contact'],
      },
    ],
  }),
};

/** The relations of an org that holds several currencies. */
const IN_SEVERAL_CURRENCIES = targetWriteFieldsOf({
  name: RELATION,
  fields: [
    ...['AccountId', 'ContactId'].map((name) => ({
      name,
      createable: true,
      updateable: false,
      type: 'reference',
      nillable: false,
      referenceTo: [name === 'AccountId' ? 'Account' : 'Contact'],
    })),
    ...['Roles', 'IsActive', 'MetBy__c', 'CurrencyIsoCode'].map((name) => ({
      name,
      createable: true,
      updateable: true,
      type: 'string',
      nillable: name !== 'CurrencyIsoCode',
    })),
  ],
});

type Row = Record<string, unknown>;

function sourceRows(): Record<string, Row[]> {
  return {
    Account: [
      { Id: ACME, Name: 'Acme' },
      { Id: GLOBEX, Name: 'Globex' },
    ],
    Contact: [
      { Id: JANE, LastName: 'Doe', AccountId: ACME },
      { Id: JOHN, LastName: 'Roe', AccountId: GLOBEX },
    ],
    [RELATION]: [
      {
        Id: JANE_ACME,
        AccountId: ACME,
        ContactId: JANE,
        IsDirect: true,
        Roles: 'Decision Maker',
        IsActive: true,
        MetBy__c: JOHN,
      },
      {
        Id: JOHN_GLOBEX,
        AccountId: GLOBEX,
        ContactId: JOHN,
        IsDirect: true,
        Roles: null,
        IsActive: false,
        MetBy__c: null,
      },
      {
        Id: JANE_GLOBEX,
        AccountId: GLOBEX,
        ContactId: JANE,
        IsDirect: false,
        Roles: 'Influencer',
        IsActive: true,
        MetBy__c: null,
      },
    ],
  };
}

const PREFIX: Record<string, string> = { Account: '001', Contact: '003', [RELATION]: '07k' };

/**
 * The target: a contact taken with its account gets their direct relation
 * from the platform, active and with no role, and a second relation of the
 * same two is refused, naming no record.
 */
function targetOrg() {
  const held = new Map<string, Row & { object: string }>();
  let next = 100;
  const idFor = (object: string): string => `${PREFIX[object]}TGT000000${next++}AAA`;
  const relations = (): Array<Row & { Id: string }> =>
    [...held].filter(([, row]) => row.object === RELATION).map(([Id, row]) => ({ ...row, Id }));
  const related = (contact: unknown, account: unknown): boolean =>
    relations().some((row) => row.ContactId === contact && row.AccountId === account);
  /** Every statement and every write the org was sent, in order. */
  const asked: string[] = [];
  const sent: Array<{ operation: string; object: string; records: Row[] }> = [];
  /** A contact the org takes, and the direct relation it makes with it. */
  const takeContact = (record: Row): string => {
    const id = idFor('Contact');
    held.set(id, { ...record, object: 'Contact' });
    if (typeof record.AccountId === 'string') {
      held.set(idFor(RELATION), {
        object: RELATION,
        AccountId: record.AccountId,
        ContactId: id,
        IsDirect: true,
        Roles: null,
        IsActive: true,
        Key__c: null,
        MetBy__c: null,
      });
    }
    return id;
  };
  const insert = async (object: string, records: Row[]): Promise<OperationOutcome[]> => {
    sent.push({ operation: 'insert', object, records });
    return records.map((record): OperationOutcome => {
      if (object === 'Contact') return { id: takeContact(record), success: true, errors: [] };
      if (object === RELATION && related(record.ContactId, record.AccountId)) {
        return { success: false, errors: [ALREADY_RELATED] };
      }
      const id = idFor(object);
      held.set(id, {
        ...(object === RELATION ? { IsDirect: false } : {}),
        ...record,
        object,
      });
      return { id, success: true, errors: [] };
    });
  };
  const update = async (object: string, records: Row[]): Promise<OperationOutcome[]> => {
    sent.push({ operation: 'update', object, records });
    return records.map((record): OperationOutcome => {
      const found = held.get(String(record.Id));
      if (!found) return { success: false, errors: ['ENTITY_IS_DELETED: entity is deleted'] };
      const { Id, ...fields } = record;
      const fixed = Object.keys(fields).find((name) => !DESCRIBES[object].updatable?.has(name));
      if (fixed) {
        return {
          success: false,
          errors: [`INVALID_FIELD_FOR_INSERT_UPDATE: Unable to create/update fields: ${fixed}`],
        };
      }
      Object.assign(found, fields);
      return { id: String(Id), success: true, errors: [] };
    });
  };
  /** An upsert by `key`: the record that holds its value updated, the others inserted. */
  const upsert = async (
    object: string,
    records: Row[],
    key: string,
  ): Promise<OperationOutcome[]> => {
    const outcomes: OperationOutcome[] = [];
    for (const record of records) {
      const found = [...held].find(
        ([, row]) => row.object === object && row[key] !== null && row[key] === record[key],
      );
      if (found) {
        Object.assign(found[1], record);
        outcomes.push({ id: found[0], success: true, errors: [], created: false });
      } else {
        const [outcome] = await insert(object, [record]);
        outcomes.push(outcome.success ? { ...outcome, created: true } : outcome);
      }
    }
    return outcomes;
  };
  const query = async (soql: string): Promise<Row[]> => {
    asked.push(soql);
    const read = /^SELECT (.+) FROM AccountContactRelation WHERE (.+)$/.exec(soql);
    if (!read) return [];
    const ids = new Set([...soql.matchAll(/'([^']*)'/g)].map(([, id]) => id.slice(0, 15)));
    return relations()
      .filter((row) => !read[2].includes('IsDirect = true') || row.IsDirect === true)
      .filter((row) => ids.has(String(row.ContactId).slice(0, 15)))
      .map((row) => Object.fromEntries(read[1].split(', ').map((field) => [field, row[field]])));
  };
  /** The relations the target holds, by the names of the two they relate. */
  const said = (): Row[] =>
    relations().map(({ AccountId, ContactId, IsDirect, Roles, IsActive }) => ({
      account: held.get(String(AccountId))?.Name,
      contact: held.get(String(ContactId))?.LastName,
      IsDirect,
      Roles,
      IsActive,
    }));
  return { held, asked, sent, insert, update, upsert, query, relations, said, takeContact, idFor };
}

type Target = ReturnType<typeof targetOrg>;

function objectConfig(
  objectApiName: string,
  insertOrder: number,
  overrides: Partial<SyncObjectConfig> = {},
): SyncObjectConfig {
  return {
    objectApiName,
    operation: 'insert',
    fieldMappings: [],
    transformRules: [],
    excludedFields: [],
    addOnFields: [],
    batchSize: 200,
    insertOrder,
    ...overrides,
  };
}

const CONFIG: SyncConfig = {
  id: 'config-relations',
  name: 'Accounts, contacts, their relations',
  description: '',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  direction: 'source_to_target',
  mode: 'full',
  objects: [objectConfig('Account', 0), objectConfig('Contact', 1), objectConfig(RELATION, 2)],
  conflictStrategy: 'source_wins',
  enableRollback: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

/** A gate that lets the run write, and keeps what it was handed to count. */
function countingGate() {
  const counted: SyncCountedWrite[] = [];
  const check = (write: SyncCountedWrite): SyncWriteCheck => {
    const objects = write.objects
      .filter((object) => object.rows > 0)
      .map(({ objectApiName, rows }) => ({ objectApiName, rows }));
    return {
      objects,
      total: objects.reduce((sum, object) => sum + object.rows, 0),
      alreadyCopied: write.alreadyCopied,
      ...(write.relationsByThePlatform !== undefined
        ? { relationsByThePlatform: write.relationsByThePlatform }
        : {}),
      ...(write.relationsLinked !== undefined ? { relationsLinked: write.relationsLinked } : {}),
      storage: { verdict: 'fits', estimateMB: 0 },
      emails: [],
      verdict: 'writes',
    };
  };
  const gate: SyncWriteGate = {
    measure: async (write) => {
      counted.push(write);
      return check(write);
    },
    hold: async (write) => {
      counted.push(write);
      return { check: check(write), answer: { go: true, asked: false } };
    },
  };
  return { counted, gate };
}

/** The records a run says it created, as its removal would find them. */
function memoryRecorder() {
  const created: Record<string, string[]> = {};
  const recorder: SyncCreationRecorder = {
    runId: 'run-1',
    note: (objectApiName, ids) => {
      (created[objectApiName] ??= []).push(...ids);
    },
    flush: async () => undefined,
  };
  return { created, recorder };
}

function orchestrator(
  target: Target,
  rows = sourceRows(),
  extra: Partial<SyncOrchestratorDeps> = {},
): SyncOrchestrator {
  const unused = async (): Promise<OperationOutcome[]> => [];
  const describeTargetFields = async (object: string) => DESCRIBES[object];
  return new SyncOrchestrator({
    dataSync: new DataSync({
      insert: (object, records) => target.insert(object, records),
      update: (object, records) => target.update(object, records),
      upsert: (object, key, records) => target.upsert(object, records, key),
      delete: unused,
      describeTargetFields,
    }),
    conflictResolver: new ConflictResolver(),
    fieldMapping: new FieldMappingService(),
    transformPipeline: new TransformPipeline(),
    querySource: async (_org, config) =>
      (rows[config.objectApiName] ?? []).map((row) => ({ ...row })),
    queryTarget: async () => [],
    queryTargetRows: (soql) => target.query(soql),
    describeTargetFields,
    countSource: async (_org, config) => rows[config.objectApiName]?.length ?? 0,
    findInTarget: async () => new Map(),
    ...extra,
  });
}

const COPIED = [
  { account: 'Acme', contact: 'Doe', IsDirect: true, Roles: 'Decision Maker', IsActive: true },
  { account: 'Globex', contact: 'Roe', IsDirect: true, Roles: null, IsActive: false },
  { account: 'Globex', contact: 'Doe', IsDirect: false, Roles: 'Influencer', IsActive: true },
];

describe('SyncOrchestrator — the relation the platform makes with a contact and its account', () => {
  it('takes it for the source’s and gives it the source’s fields, inserts the others, and succeeds', async () => {
    const target = targetOrg();
    const { created, recorder } = memoryRecorder();

    const result = await orchestrator(target, sourceRows(), { creations: recorder }).execute(
      CONFIG,
    );

    expect(target.said()).toEqual(COPIED);
    const relations = result.objectResults.find((r) => r.objectApiName === RELATION);
    expect(relations).toMatchObject({ success: 1, failed: 0, skipped: 2, errors: [] });
    expect(relations?.directRelations).toEqual({ records: 2, given: 2 });
    expect(result.status).toBe('success');
    // A lookup of a relation names the target's record of what it names.
    const john = [...target.held].find(([, row]) => row.LastName === 'Roe')?.[0];
    expect(target.relations()[0]).toMatchObject({ MetBy__c: john });
    // The removal of the run is not told a relation the platform made: it
    // goes with its contact.
    const direct = target.relations().filter((row) => row.IsDirect === true);
    expect(created[RELATION]).toHaveLength(1);
    for (const { Id } of direct) expect(created[RELATION]).not.toContain(Id);
  });

  it('sends the target no relation of a contact with its own account to refuse', async () => {
    const target = targetOrg();

    await orchestrator(target).execute(CONFIG);

    const inserted = target.sent.filter((w) => w.operation === 'insert' && w.object === RELATION);
    expect(inserted.flatMap((w) => w.records)).toHaveLength(1);
  });

  it('gives the relation of a contact the target held before the run only the fields it holds empty', async () => {
    const target = targetOrg();
    // Another copy put the two accounts and Jane there, and someone set the
    // role of her relation, and left the other fields empty.
    target.held.set('001TGT000000001AAA', { object: 'Account', Name: 'Acme' });
    target.held.set('001TGT000000002AAA', { object: 'Account', Name: 'Globex' });
    const jane = target.takeContact({ LastName: 'Doe', AccountId: '001TGT000000001AAA' });
    const relation = target.relations()[0].Id;
    Object.assign(target.held.get(relation) as Row, { Roles: 'Executive Sponsor' });
    const rows = sourceRows();
    const only: SyncConfig = { ...CONFIG, objects: [objectConfig(RELATION, 0)] };
    const links = new Map([
      [ACME, '001TGT000000001AAA'],
      [GLOBEX, '001TGT000000002AAA'],
      [JANE, jane],
    ]);
    const { created, recorder } = memoryRecorder();

    const result = await orchestrator(
      target,
      { [RELATION]: [{ ...rows[RELATION][0], MetBy__c: null, Key__c: 'R-1' }] },
      {
        creations: recorder,
        querySource: async () => [
          {
            ...rows[RELATION][0],
            AccountId: links.get(ACME),
            ContactId: links.get(JANE),
            MetBy__c: null,
            Key__c: 'R-1',
          },
        ],
      },
    ).execute(only);

    expect(target.held.get(relation)).toMatchObject({ Roles: 'Executive Sponsor', Key__c: 'R-1' });
    const relations = result.objectResults.find((r) => r.objectApiName === RELATION);
    expect(relations).toMatchObject({ success: 0, failed: 0, skipped: 1, errors: [] });
    expect(relations?.directRelations).toEqual({
      records: 1,
      given: 1,
      kept: { records: 1, fields: ['Roles'] },
    });
    expect(result.status).toBe('success');
    expect(created[RELATION]).toBeUndefined();
  });

  it('writes the relations as read, and says why they may be refused, when the target would not list its own', async () => {
    const target = targetOrg();

    const result = await orchestrator(target, sourceRows(), {
      queryTargetRows: async () => {
        throw new Error('QUERY_TIMEOUT: Your query request was running for too long.');
      },
    }).execute(CONFIG);

    const relations = result.objectResults.find((r) => r.objectApiName === RELATION);
    expect(relations).toMatchObject({ success: 1, failed: 2 });
    expect(relations?.directRelations).toBeUndefined();
    expect(relations?.errors).toEqual([
      ALREADY_RELATED,
      ALREADY_RELATED,
      'The relations the target holds of these contacts with their own accounts were not looked ' +
        "up, so the source's were written as read, and the target refuses a second one: " +
        'QUERY_TIMEOUT: Your query request was running for too long.',
    ]);
  });

  it('says the target’s words when it refuses the fields, the relation linked all the same', async () => {
    const target = targetOrg();
    const update = target.update;
    target.update = async (object, records) =>
      object === RELATION
        ? records.map(() => ({ success: false, errors: ['INVALID_OR_NULL_FOR_RESTRICTED: no'] }))
        : update(object, records);

    const result = await orchestrator(target).execute(CONFIG);

    const relations = result.objectResults.find((r) => r.objectApiName === RELATION);
    expect(relations).toMatchObject({ success: 1, failed: 0, skipped: 2 });
    expect(relations?.directRelations).toMatchObject({ records: 2, given: 0 });
    expect(relations?.directRelations?.refusal).toContain('INVALID_OR_NULL_FOR_RESTRICTED: no');
    // The role of the source is not in the target: not a run that copied all.
    expect(result.status).toBe('partial');
  });

  it.each([
    ['names no field', undefined],
    [
      'names the field',
      [{ statusCode: 'INVALID_FIELD', message: 'Not on this relation', fields: ['IsActive'] }],
    ],
  ])(
    'copies the role of a relation the target will not make inactive, and ends partial, when its refusal %s',
    async (_, errorDetails) => {
      const target = targetOrg();
      const update = target.update;
      target.update = async (object, records) => {
        const taken = await update(
          object,
          records.filter((record) => object !== RELATION || record.IsActive !== false),
        );
        return records.map((record): OperationOutcome =>
          object === RELATION && record.IsActive === false
            ? {
                success: false,
                errors: ['INVALID_FIELD: Not on this relation'],
                ...(errorDetails ? { errorDetails } : {}),
              }
            : (taken.shift() as OperationOutcome),
        );
      };
      const rows = sourceRows();
      rows[RELATION] = rows[RELATION].map((row) =>
        row.Id === JANE_ACME ? { ...row, IsActive: false } : row,
      );

      const result = await orchestrator(target, rows).execute(CONFIG);

      expect(target.said()).toEqual([
        { ...COPIED[0], IsActive: true },
        { ...COPIED[1], IsActive: true },
        COPIED[2],
      ]);
      const relations = result.objectResults.find((r) => r.objectApiName === RELATION);
      expect(relations).toMatchObject({ success: 1, failed: 0, skipped: 2, errors: [] });
      // John's held nothing else to give, and is left as the platform made it.
      expect(relations?.directRelations).toMatchObject({
        records: 2,
        given: 1,
        refusal: expect.stringContaining('Not on this relation'),
        without: {
          records: 1,
          fields: ['IsActive'],
          refusal: expect.stringContaining('Not on this relation'),
        },
      });
      expect(result.status).toBe('partial');
    },
  );

  it('gives it the key an upsert finds its records by, and leaves it to the upsert once it holds it', async () => {
    const target = targetOrg();
    const rows = sourceRows();
    rows[RELATION] = rows[RELATION].map((row, at) => ({ ...row, Key__c: `R-${at}` }));
    const upserted: SyncConfig = {
      ...CONFIG,
      objects: CONFIG.objects.map((object) =>
        object.objectApiName === RELATION
          ? { ...object, operation: 'upsert' as const, externalIdField: 'Key__c' }
          : object,
      ),
    };

    const first = await orchestrator(target, rows).execute(upserted);

    const relationsOf = (result: typeof first) =>
      result.objectResults.find((r) => r.objectApiName === RELATION);
    expect(relationsOf(first)).toMatchObject({ success: 1, failed: 0, skipped: 2 });
    expect(target.relations().map((row) => row.Key__c)).toEqual(['R-0', 'R-1', 'R-2']);

    // Again, the relations alone: each found by its key, none of them linked.
    const [acme, globex] = [...target.held].filter(([, r]) => r.object === 'Account');
    const [jane, john] = [...target.held].filter(([, r]) => r.object === 'Contact');
    const inTheTarget: Record<string, string> = {
      [ACME]: acme[0],
      [GLOBEX]: globex[0],
      [JANE]: jane[0],
      [JOHN]: john[0],
    };
    const again = await orchestrator(target, {
      [RELATION]: rows[RELATION].map((row) => ({
        ...row,
        AccountId: inTheTarget[String(row.AccountId)],
        ContactId: inTheTarget[String(row.ContactId)],
        MetBy__c: null,
      })),
    }).execute({ ...upserted, objects: [upserted.objects[2]] });

    expect(relationsOf(again)).toMatchObject({ success: 3, failed: 0, skipped: 0 });
    expect(relationsOf(again)?.directRelations).toBeUndefined();
  });
});

describe('SyncOrchestrator — what its gate and its simulation count of that relation', () => {
  it('has its gate count to write what the run writes, the relations it links said apart', async () => {
    const { counted, gate } = countingGate();

    const result = await orchestrator(targetOrg(), sourceRows(), { writeGate: gate }).execute(
      CONFIG,
    );

    expect(counted[0]?.objects.map(({ objectApiName, rows }) => [objectApiName, rows])).toEqual([
      ['Account', 2],
      ['Contact', 2],
      [RELATION, 1],
    ]);
    expect(counted[0]?.relationsLinked).toBe(2);
    expect(counted[0]?.relationsByThePlatform).toBeUndefined();
    const toWrite = (counted[0]?.objects ?? []).reduce((sum, { rows }) => sum + rows, 0);
    expect(result.objectResults.reduce((sum, r) => sum + r.success, 0)).toBe(toWrite);
  });

  it('has its gate say how many at most, counted in, where an upsert may update the contact', async () => {
    const { counted, gate } = countingGate();

    await orchestrator(targetOrg(), sourceRows(), { writeGate: gate }).simulate({
      ...CONFIG,
      objects: CONFIG.objects.map((object) =>
        object.objectApiName === 'Contact'
          ? { ...object, operation: 'upsert' as const, externalIdField: 'Id' }
          : object,
      ),
    });

    expect(counted[0]?.relationsByThePlatform).toBe(2);
    expect(counted[0]?.relationsLinked).toBeUndefined();
    expect(counted[0]?.objects.find((o) => o.objectApiName === RELATION)?.rows).toBe(3);
  });

  it('simulates them linked, not inserted, names the fields they are given, and writes nothing', async () => {
    const target = targetOrg();
    const { gate } = countingGate();

    const simulation = await orchestrator(target, sourceRows(), { writeGate: gate }).simulate(
      CONFIG,
    );

    const relations = simulation.objects.find((o) => o.objectApiName === RELATION);
    expect(relations).toMatchObject({
      read: 3,
      insert: 1,
      refused: 0,
      skipped: 2,
      directRelations: 2,
    });
    expect(relations?.notes).toContain(
      '2 record(s) would be linked to the relation the platform makes with their contact, for ' +
        "its account, not inserted: an update gives it the source's fields it lacks (IsActive, " +
        'MetBy__c, Roles).',
    );
    expect(simulation.writeCheck).toMatchObject({ total: 5, relationsLinked: 2 });
    expect(simulation.writeCheck?.relationsByThePlatform).toBeUndefined();
    expect(simulation.writeCheck?.notWritten).toBeUndefined();
    expect(target.sent).toEqual([]);
  });

  it('names the currency among them for the relations it differs on alone', async () => {
    // The platform makes the relation in the currency of the user who writes
    // the contact, whatever the contact's own.
    const rows = sourceRows();
    rows[RELATION] = rows[RELATION].slice(0, 2).map((row) => ({
      ...row,
      Roles: null,
      IsActive: true,
      MetBy__c: null,
      CurrencyIsoCode: 'USD',
    }));
    const inUse = (code: string): Partial<SyncOrchestratorDeps> => {
      const target = targetOrg();
      return {
        describeTargetFields: async (object) =>
          object === RELATION ? IN_SEVERAL_CURRENCIES : DESCRIBES[object],
        runningUser: async () => '005000000000001AAA',
        queryTargetRows: async (soql) =>
          soql === "SELECT DefaultCurrencyIsoCode FROM User WHERE Id = '005000000000001AAA'"
            ? [{ DefaultCurrencyIsoCode: code }]
            : target.query(soql),
      };
    };
    const notesOf = async (code: string): Promise<string[] | undefined> => {
      const simulation = await orchestrator(targetOrg(), rows, inUse(code)).simulate(CONFIG);
      return simulation.objects.find((o) => o.objectApiName === RELATION)?.notes;
    };
    const linked =
      '2 record(s) would be linked to the relation the platform makes with their contact, for ' +
      'its account, not inserted';

    expect(await notesOf('USD')).toContain(`${linked}.`);
    expect(await notesOf('EUR')).toContain(
      `${linked}: an update gives it the source's fields it lacks (CurrencyIsoCode).`,
    );
  });

  it('simulates what the relation of a contact the target holds keeps', async () => {
    const target = targetOrg();
    target.held.set('001TGT000000001AAA', { object: 'Account', Name: 'Acme' });
    const jane = target.takeContact({ LastName: 'Doe', AccountId: '001TGT000000001AAA' });
    Object.assign(target.held.get(target.relations()[0].Id) as Row, { Roles: 'Sponsor' });

    const simulation = await orchestrator(target, {
      [RELATION]: [
        {
          ...sourceRows()[RELATION][0],
          AccountId: '001TGT000000001AAA',
          ContactId: jane,
          MetBy__c: null,
          Key__c: 'R-1',
        },
      ],
    }).simulate({ ...CONFIG, objects: [objectConfig(RELATION, 0)] });

    const relations = simulation.objects.find((o) => o.objectApiName === RELATION);
    expect(relations).toMatchObject({ insert: 0, refused: 0, skipped: 1, directRelations: 1 });
    expect(relations?.notes).toContain(
      '1 record(s) would be linked to the relation the target holds of their contact with its ' +
        'account, not inserted: an update gives it the fields it holds empty (Key__c), and it ' +
        'keeps its own value of Roles, which the source holds another of.',
    );
    expect(target.sent).toEqual([]);
  });

  it('simulates the others inserted, and says why it cannot tell, when the target would not list its relations', async () => {
    const target = targetOrg();
    const contact = '003TGT000000009AAA';
    const rows = sourceRows();
    rows[RELATION].push({
      Id: '07k000000000004AAA',
      AccountId: ACME,
      ContactId: contact,
      IsDirect: false,
      Roles: null,
      IsActive: true,
      MetBy__c: null,
    });

    const simulation = await orchestrator(target, rows, {
      queryTargetRows: async (soql) => {
        if (soql.includes('FROM AccountContactRelation'))
          throw new Error('QUERY_TIMEOUT: too long');
        return soql.includes('FROM Contact') ? [{ Id: contact }] : [];
      },
    }).simulate(CONFIG);

    const relations = simulation.objects.find((o) => o.objectApiName === RELATION);
    expect(relations).toMatchObject({ insert: 2, skipped: 2, directRelations: 2 });
    expect(relations?.notes).toContain(
      'The relations the target holds of the contacts this run does not write could not be ' +
        "read: one of the source's with a contact's own account would be refused as a second " +
        'one. QUERY_TIMEOUT: too long',
    );
  });
});
