import { describe, it, expect, vi } from 'vitest';
import type { SyncConfig, SyncMatchedObject, SyncObjectConfig } from '@sandforge/shared';
import { SyncOrchestrator, type SyncOrchestratorDeps } from './SyncOrchestrator.js';
import { DataSync, type OperationOutcome, type UpsertFn } from './DataSync.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';
import { FieldMappingService } from './FieldMapping.js';
import { TransformPipeline } from './TransformPipeline.js';
import { ConflictResolver } from './ConflictResolver.js';

/*
 * Contacts matched on their account and their last name, whose account the
 * run never writes: found in the target by its name, or not held there. The
 * fake target refuses a row whose lookup names an id it has not issued, in
 * the org's words, and finds its records by the IN lists it is asked.
 */

type Row = Record<string, unknown>;

const text = (name: string) => ({
  name,
  type: 'string',
  createable: true,
  updateable: true,
  filterable: true,
  nillable: true,
});
const lookup = (name: string, referenceTo: string[]) => ({
  ...text(name),
  type: 'reference',
  referenceTo,
});
const id = { ...text('Id'), type: 'id', createable: false, updateable: false };

/** What a task may hang from: more objects than a run asks one by one. */
const WHAT = ['Account', 'Asset', 'Campaign', 'Case', 'Contract', 'Opportunity', 'Site__c'];

const FIELDS: Readonly<Record<string, Array<ReturnType<typeof text>>>> = {
  Account: [id, text('Name'), text('External__c'), lookup('ParentId', ['Account'])],
  Contact: [id, text('LastName'), text('Title'), lookup('AccountId', ['Account'])],
  Case: [id, text('Subject'), lookup('ContactId', ['Contact'])],
  Task: [id, text('Subject'), text('Priority'), lookup('WhatId', WHAT)],
};

const PREFIXES: Readonly<Record<string, string>> = {
  '005': 'User',
  '001': 'Account',
  '006': 'Opportunity',
  a0S: 'Site__c',
};

const describeTarget = async (objectApiName: string) =>
  targetWriteFieldsOf({
    name: objectApiName,
    createable: true,
    updateable: true,
    fields: FIELDS[objectApiName] ?? [],
  });

const idOf = (prefix: string, org: 'SR' | 'TG', n: number) =>
  `${prefix}${org}${String(n).padStart(10, '0')}AAA`;
const SA = (n: number) => idOf('001', 'SR', n);
const TA = (n: number) => idOf('001', 'TG', n);
const SC = (n: number) => idOf('003', 'SR', n);
const TC = (n: number) => idOf('003', 'TG', n);

/** The rows `soql` finds among `records`: its IN lists alone narrow them, in any case. */
function answered(records: Record<string, Row[]>, soql: string): Row[] {
  const [, object, where = ''] = /^SELECT .+ FROM (\w+)(?: WHERE (.+))?$/.exec(soql) ?? [];
  if (!object) throw new Error(`unread statement ${soql}`);
  const lists = [...where.matchAll(/([\w.]+) IN \(([^)]*)\)/g)].map(([, field, list]) => ({
    field,
    values: new Set([...list.matchAll(/'([^']*)'/g)].map(([, value]) => value.toLowerCase())),
  }));
  return (records[object] ?? []).filter((record) =>
    lists.every(({ field, values }) => values.has(String(record[field]).toLowerCase())),
  );
}

function targetOrg(held: Record<string, Row[]>) {
  const statements: string[] = [];
  const sent: Array<{ object: string; row: Row }> = [];
  let next = 100;
  const issued = (value: unknown) =>
    Object.values(held).some((rows) => rows.some((row) => row.Id === value));
  const refusal = (object: string, row: Row): OperationOutcome | undefined => {
    for (const field of FIELDS[object] ?? []) {
      if (!('referenceTo' in field) || typeof row[field.name] !== 'string') continue;
      if (issued(row[field.name])) continue;
      return {
        success: false,
        errors: [
          'INSUFFICIENT_ACCESS_ON_CROSS_REFERENCE_ENTITY: insufficient access rights on ' +
            `cross-reference id: ${String(row[field.name]).slice(0, 15)}`,
        ],
      };
    }
    return undefined;
  };
  const query = vi.fn(async (soql: string): Promise<Row[]> => {
    statements.push(soql);
    if (soql.includes('FROM EntityDefinition')) {
      return Object.entries(PREFIXES)
        .filter(([prefix]) => soql.includes(`'${prefix}'`))
        .map(([KeyPrefix, QualifiedApiName]) => ({ KeyPrefix, QualifiedApiName }));
    }
    return answered(held, soql);
  });
  const insert = async (object: string, rows: Row[]): Promise<OperationOutcome[]> =>
    rows.map((row) => {
      sent.push({ object, row: { ...row } });
      const refused = refusal(object, row);
      if (refused) return refused;
      const made = idOf(object === 'Account' ? '001' : '003', 'TG', next++);
      (held[object] ??= []).push({ ...row, Id: made });
      return { id: made, success: true, errors: [] };
    });
  const update = async (object: string, rows: Row[]): Promise<OperationOutcome[]> =>
    rows.map((row) => {
      sent.push({ object, row: { ...row } });
      const refused = refusal(object, row);
      if (refused) return refused;
      Object.assign(held[object].find((each) => each.Id === row.Id) ?? {}, row);
      return { id: String(row.Id), success: true, errors: [] };
    });
  return { held, statements, sent, query, insert, update };
}

function object(
  overrides: Partial<SyncObjectConfig> & { objectApiName: string },
): SyncObjectConfig {
  return {
    operation: 'upsert',
    fieldMappings: [],
    transformRules: [],
    excludedFields: [],
    addOnFields: [],
    batchSize: 200,
    insertOrder: 0,
    ...overrides,
  };
}

const CONTACT = object({ objectApiName: 'Contact', matchKey: ['AccountId', 'LastName'] });
const BY_NAME: SyncMatchedObject = { objectApiName: 'Account', matchKey: ['Name'] };

function configOf(
  objects: SyncObjectConfig[] = [CONTACT],
  matched: SyncMatchedObject[] = [BY_NAME],
): SyncConfig {
  return {
    id: 'cli-1',
    name: 'Contacts of the accounts the target holds',
    description: '',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    direction: 'source_to_target',
    mode: 'full',
    objects,
    conflictStrategy: 'source_wins',
    enableRollback: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    keepContactPoints: true,
    matched,
  };
}

/** Two accounts, the second of which the target does not hold, with two contacts. */
function source(): Record<string, Row[]> {
  return {
    Account: [
      { Id: SA(1), Name: 'Acme', External__c: 'E-1' },
      { Id: SA(2), Name: 'Globex', External__c: 'E-2' },
    ],
    Contact: [
      { Id: SC(1), LastName: 'Lee', Title: 'v1', AccountId: SA(1) },
      { Id: SC(2), LastName: 'Fay', Title: 'v1', AccountId: SA(2) },
      { Id: SC(3), LastName: 'Orr', Title: 'v1', AccountId: SA(2) },
    ],
  };
}

const target = () =>
  targetOrg({
    Account: [{ Id: TA(1), Name: 'Acme', External__c: 'E-1' }],
    Contact: [{ Id: TC(1), LastName: 'Lee', Title: 'v0', AccountId: TA(1) }],
  });

function orchestrator(
  from: Record<string, Row[]>,
  to: ReturnType<typeof targetOrg>,
  extra: Partial<SyncOrchestratorDeps> = {},
  upsert?: UpsertFn,
) {
  const never = async (): Promise<OperationOutcome[]> => {
    throw new Error('neither an upsert nor a delete is asked of the target');
  };
  return new SyncOrchestrator({
    dataSync: new DataSync({
      insert: to.insert,
      update: to.update,
      upsert: upsert ?? never,
      delete: never,
      describeTargetFields: describeTarget,
    }),
    conflictResolver: new ConflictResolver(),
    fieldMapping: new FieldMappingService(),
    transformPipeline: new TransformPipeline(),
    querySource: async (_org, { objectApiName }) =>
      (from[objectApiName] ?? []).map((row) => ({ ...row })),
    queryTarget: async () => [],
    findInTarget: async () => new Map<string, number>(),
    describeTargetFields: describeTarget,
    sourceFields: async (name) => ({ fields: FIELDS[name] ?? [] }),
    readSourceRows: async (soql) => answered(from, soql),
    queryTargetRows: to.query,
    ...extra,
  });
}

/** Of the target's contacts, those named `lastName`. */
const named = (to: ReturnType<typeof targetOrg>, lastName: string) =>
  to.held.Contact.filter((row) => row.LastName === lastName);

const CODE = 'MATCH_KEY_PARENT_NOT_FOUND';

describe('a sync matched on a relation whose record the target does not hold', () => {
  it('refuses those records in the dry run as in the run, and never sends the source’s id', async () => {
    const to = target();

    const simulated = await orchestrator(source(), to).simulate(configOf());
    const ran = await orchestrator(source(), to).execute(configOf());

    const [simulation] = simulated.objects;
    expect(simulation).toMatchObject({ insert: 0, update: 1, refused: 2 });
    expect(simulation.refusedFor).toEqual([
      expect.objectContaining({ code: CODE, rows: 2, note: expect.stringContaining('AccountId') }),
    ]);
    // Nothing it says promises a record without the lookup its key holds.
    expect(simulation.notes.join('\n')).not.toContain('would be written without');

    const [result] = ran.objectResults;
    expect(ran.status).toBe('partial');
    expect(result).toMatchObject({ success: 1, failed: 2 });
    expect(result.matchKey).toEqual(simulation.matchKey);
    expect(result.matchKey).toMatchObject({ found: 1, notFound: 0, parentNotFound: 2 });
    expect(result.errors).toHaveLength(2);
    for (const error of result.errors) {
      expect(error).toMatch(new RegExp(`^${CODE}: .*AccountId.*Account`));
      expect(error).not.toContain(SA(2).slice(0, 15));
    }
    expect(JSON.stringify(to.sent)).not.toContain(SA(2));
    expect(to.held.Contact).toHaveLength(1);
  });

  it('creates each of them once, under its account, on the run after that account is there', async () => {
    const from = source();
    const to = target();
    await orchestrator(from, to).execute(configOf());

    to.held.Account.push({ Id: TA(2), Name: 'Globex', External__c: 'E-2' });
    const second = await orchestrator(from, to).execute(configOf());
    const third = await orchestrator(from, to).execute(configOf());

    expect(second.objectResults[0].matchKey).toMatchObject({ found: 1, notFound: 2 });
    expect(second.objectResults[0].matchKey).not.toHaveProperty('parentNotFound');
    expect(second.status).toBe('success');
    expect(third.objectResults[0].matchKey).toMatchObject({ found: 3, notFound: 0 });
    for (const name of ['Fay', 'Orr']) {
      expect(named(to, name)).toEqual([expect.objectContaining({ AccountId: TA(2) })]);
    }
  });

  it('says in the dry run as in the run that the target could not be asked of those records', async () => {
    const to = target();
    const asked = to.query.getMockImplementation();
    to.query.mockImplementation(async (soql) => {
      if (soql.startsWith('SELECT Id FROM Account ')) {
        throw new Error("INVALID_TYPE: sObject type 'Account' is not supported.");
      }
      return asked?.(soql) ?? [];
    });

    const simulated = await orchestrator(source(), to).simulate(configOf());
    const ran = await orchestrator(source(), to).execute(configOf());

    const said =
      '2 record(s) hold a key (AccountId, LastName) whose AccountId names a record the target ' +
      "could not be asked about (INVALID_TYPE: sObject type 'Account' is not supported.): sent " +
      'as they are, they may be refused for it. Simulate again once the target answers that ' +
      'read, or take AccountId out of the key.';
    expect(simulated.objects[0]).toMatchObject({ insert: 2, update: 1, refused: 0 });
    expect(simulated.objects[0].notes).toContain(said);
    expect(ran.status).toBe('partial');
    expect(ran.objectResults[0]).toMatchObject({ success: 1, failed: 2 });
    expect(ran.objectResults[0].errors).toContain(said);
  });

  it('takes the two ways out it names: the parent copied with them, or left out of the key', async () => {
    const copied = target();
    const account = object({ objectApiName: 'Account', matchKey: ['Name'] });
    const objects = [account, { ...CONTACT, insertOrder: 1 }];
    const whole = await orchestrator(source(), copied).execute(configOf(objects, []));
    expect(whole.status).toBe('success');
    const globex = copied.held.Account.find((row) => row.Name === 'Globex');
    expect(named(copied, 'Fay')).toEqual([expect.objectContaining({ AccountId: globex?.Id })]);

    const alone = target();
    const byName = object({ objectApiName: 'Contact', matchKey: ['LastName'] });
    const twice = [
      await orchestrator(source(), alone).execute(configOf([byName])),
      await orchestrator(source(), alone).execute(configOf([byName])),
    ];
    expect(twice.map(({ status }) => status)).toEqual(['success', 'success']);
    expect(named(alone, 'Fay')).toHaveLength(1);
    expect(named(alone, 'Fay')[0]).not.toHaveProperty('AccountId');
  });

  it('names of a lookup at the object itself the two ways out that write the record, and neither twice', async () => {
    const from = {
      Account: [{ Id: SA(1), Name: 'Acme North', External__c: 'E-1', ParentId: SA(2) }],
    };
    const parent = { Id: SA(2), Name: 'Acme', External__c: 'E-2', ParentId: null };
    const account = (by: Partial<SyncObjectConfig>) =>
      configOf([object({ objectApiName: 'Account', ...by })], []);
    const byParent = account({ matchKey: ['ParentId', 'Name'] });

    const to = targetOrg({ Account: [] });
    const simulated = await orchestrator(from, to).simulate(byParent);
    const ran = await orchestrator(from, to).execute(byParent);
    const advice = 'Take ParentId out of the key, or match Account on an External ID field.';
    expect(simulated.objects[0]).toMatchObject({ insert: 0, refused: 1 });
    expect(simulated.objects[0].notes.join('\n')).toContain(advice);
    expect(ran.objectResults[0].errors).toEqual([expect.stringContaining(advice)]);
    for (const text of [...simulated.objects[0].notes, ...ran.objectResults[0].errors]) {
      expect(text).not.toContain('in the same run');
    }
    // The way out of another object's lookup leads here to another refusal.
    const together = await orchestrator({ Account: [parent, ...from.Account] }, to).execute(
      byParent,
    );
    expect(together.objectResults[0].errors.join('\n')).toContain('MATCH_KEY_EMPTY');

    const created: Row[] = [];
    const upsert: UpsertFn = async (_object, _key, rows) =>
      rows.map((row) => {
        const held = created.find((each) => each.External__c === row.External__c);
        if (!held) created.push({ ...row, Id: TA(created.length + 1) });
        return { id: held ? String(held.Id) : TA(created.length), success: true, errors: [] };
      });
    for (const by of [{ matchKey: ['Name'] }, { externalIdField: 'External__c' }]) {
      const taken = targetOrg({ Account: created });
      created.length = 0;
      const twice = [
        await orchestrator(from, taken, {}, upsert).execute(account(by)),
        await orchestrator(from, taken, {}, upsert).execute(account(by)),
      ];
      expect(twice.map(({ status }) => status)).toEqual(['success', 'success']);
      expect(created.map(({ Name }) => Name)).toEqual(['Acme North']);
    }
  });

  it('refuses them the same whatever finds the parent, and what hangs from them in turn', async () => {
    const from = source();
    from.Case = [
      { Id: idOf('500', 'SR', 1), Subject: 'Late', ContactId: SC(1) },
      { Id: idOf('500', 'SR', 2), Subject: 'Lost', ContactId: SC(2) },
    ];
    const cases = object({
      objectApiName: 'Case',
      matchKey: ['ContactId', 'Subject'],
      insertOrder: 1,
    });
    const config = configOf(
      [CONTACT, cases],
      [{ objectApiName: 'Account', matchKey: ['External__c'] }],
    );
    const to = target();

    const simulated = await orchestrator(from, to).simulate(config);
    const ran = await orchestrator(from, to).execute(config);

    expect(simulated.objects.map(({ insert, refused }) => [insert, refused])).toEqual([
      [0, 2],
      // The case of the contact refused is held back with it.
      [1, 1],
    ]);
    expect(ran.objectResults[0].matchKey?.parentNotFound).toBe(2);
    expect(to.held.Case.map(({ Subject, ContactId }) => [Subject, ContactId])).toEqual([
      ['Late', TC(1)],
    ]);
    expect(JSON.stringify(to.sent)).not.toMatch(/00[13]SR/);
  });

  it('asks a lookup that names many objects of the one its id belongs to, and of no other', async () => {
    const from = {
      Task: [
        { Id: idOf('00T', 'SR', 1), Subject: 'Call', Priority: 'High', WhatId: SA(2) },
        { Id: idOf('00T', 'SR', 2), Subject: 'Call', Priority: 'High', WhatId: TA(1) },
        {
          Id: idOf('00T', 'SR', 3),
          Subject: 'Call',
          Priority: 'Low',
          WhatId: idOf('a0Q', 'SR', 1),
        },
      ],
    };
    const to = target();
    const task = object({ objectApiName: 'Task', matchKey: ['WhatId', 'Subject'] });

    const ran = await orchestrator(from, to).execute(configOf([task], []));

    // The second names an id the target holds, as a sandbox holds its source's.
    expect(ran.objectResults[0]).toMatchObject({ success: 1, failed: 2 });
    expect(ran.objectResults[0].matchKey).toMatchObject({ notFound: 1, parentNotFound: 2 });
    expect(to.sent.map(({ row }) => row.WhatId)).toEqual([TA(1)]);
    const asked = to.statements.filter((soql) => soql.startsWith('SELECT Id FROM '));
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('FROM Account ');
  });

  it('refuses them before a Bulk API job as before a REST call', async () => {
    const to = target();
    const ran = await orchestrator(source(), to, { bulkThreshold: 1 }).execute(configOf());
    expect(ran.objectResults[0]).toMatchObject({ success: 1, failed: 2 });
    expect(JSON.stringify(to.sent)).not.toContain(SA(2));
  });

  it('leaves an update’s rows refused as found by none', async () => {
    const to = target();
    const update = { ...CONTACT, operation: 'update' as const };
    const ran = await orchestrator(source(), to).execute(configOf([update]));
    expect(ran.objectResults[0].errors).toHaveLength(2);
    for (const error of ran.objectResults[0].errors) expect(error).toMatch(/^MATCH_KEY_NOT_FOUND:/);
    expect(ran.objectResults[0].matchKey).toMatchObject({ found: 1, notFound: 2 });
  });
});
