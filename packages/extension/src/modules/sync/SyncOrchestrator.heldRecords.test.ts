import { describe, expect, it, vi } from 'vitest';
import type { SyncConfig, SyncObjectConfig } from '@sandforge/shared';
import { fakeId } from '../../test/sampleSource.js';
import { ConflictResolver } from './ConflictResolver.js';
import { DataSync } from './DataSync.js';
import { FieldMappingService } from './FieldMapping.js';
import { SyncOrchestrator } from './SyncOrchestrator.js';
import { targetByKey } from './targetByKey.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';
import { TransformPipeline } from './TransformPipeline.js';

/*
 * What a bidirectional run compares its rows with: the records of the target
 * their keys find, wherever the target's own edits moved them. The fake target
 * answers a statement as an org does: it reads the WHERE it is sent.
 */

type Row = Record<string, unknown>;

const FIELDS = [
  { name: 'Id', type: 'id', createable: false, updateable: false, idLookup: true },
  {
    name: 'Ext_Id__c',
    type: 'string',
    createable: true,
    updateable: true,
    externalId: true,
    idLookup: true,
    length: 40,
  },
  { name: 'Name', type: 'string', createable: true, updateable: true },
  { name: 'Status__c', type: 'string', createable: true, updateable: true },
  { name: 'Email__c', type: 'email', createable: true, updateable: true },
  { name: 'LastModifiedDate', type: 'datetime', createable: false, updateable: false },
];
const ACCOUNT = targetWriteFieldsOf({
  name: 'Account',
  createable: true,
  updateable: true,
  fields: FIELDS,
});

/** The rows a statement of the shapes the reads send selects, as an org answers it. */
function answered(rows: readonly Row[], soql: string): Row[] {
  const list = / WHERE (\w+) IN \((.*)\)$/.exec(soql);
  if (!list) throw new Error(`Not a read by key: ${soql}`);
  const [, field, values] = list;
  const keys = new Set([...values.matchAll(/'([^']*)'/g)].map(([, key]) => key.toLowerCase()));
  return rows
    .filter((row) => keys.has(String(row[field]).toLowerCase()))
    .map((row) => ({ ...row }));
}

/** The source under the object's filter, `Field = 'value'`, as its read applies it. */
function filtered(rows: readonly Row[], object: SyncObjectConfig): Row[] {
  const filter = object.where ? /^(\w+) = '(.*)'$/.exec(object.where) : null;
  return rows.filter((row) => !filter || row[filter[1]] === filter[2]).map((row) => ({ ...row }));
}

const config = (
  overrides: Partial<SyncConfig> = {},
  object: Partial<SyncObjectConfig> = {},
): SyncConfig => ({
  id: 'cfg-held',
  name: 'Accounts',
  description: '',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  direction: 'bidirectional',
  mode: 'full',
  conflictStrategy: 'target_wins',
  enableRollback: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  objects: [
    {
      objectApiName: 'Account',
      operation: 'upsert',
      externalIdField: 'Ext_Id__c',
      fieldMappings: [],
      transformRules: [],
      excludedFields: [],
      addOnFields: [],
      batchSize: 200,
      insertOrder: 0,
      ...object,
    },
  ],
  ...overrides,
});

/**
 * A run from `source` over `target`: the rows it sent and the statements it
 * read the target with, each refused with `refusal` when one is given.
 */
function wired(
  source: readonly Row[],
  target: readonly Row[],
  refusal?: string,
  account = ACCOUNT,
) {
  const sent: Row[] = [];
  const statements: string[] = [];
  const write = async (rows: Row[]) =>
    rows.map((row) => {
      sent.push({ ...row });
      return { id: fakeId('001', 901), success: true, errors: [], created: false };
    });
  const describeTargetFields = async () => account;
  const orchestrator = new SyncOrchestrator({
    dataSync: new DataSync({
      insert: vi.fn(),
      update: async (_object, rows) => write(rows),
      upsert: async (_object, _key, rows) => write(rows),
      delete: vi.fn(),
      describeTargetFields,
    }),
    conflictResolver: new ConflictResolver(),
    fieldMapping: new FieldMappingService(),
    transformPipeline: new TransformPipeline(),
    describeTargetFields,
    querySource: async (_org, object) => filtered(source, object),
    queryTarget: targetByKey({
      pages: {
        query: async (soql) => {
          statements.push(soql);
          if (refusal !== undefined) throw new Error(refusal);
          return { records: answered(target, soql), done: true };
        },
        queryMore: async () => ({ records: [], done: true }),
      },
      describe: describeTargetFields,
    }),
    findInTarget: async () => new Map([['k1', 1]]),
  });
  return { orchestrator, sent, statements };
}

const source = (overrides: Row = {}): Row => ({
  Id: fakeId('001', 1),
  Ext_Id__c: 'K1',
  Name: 'Acme',
  Status__c: 'Open',
  LastModifiedDate: '2026-10-01T10:00:00.000+0000',
  ...overrides,
});
const held = (overrides: Row = {}): Row => ({
  Id: fakeId('001', 901),
  Ext_Id__c: 'K1',
  Name: 'Acme edited',
  Status__c: 'Closed',
  LastModifiedDate: '2026-10-02T10:00:00.000+0000',
  ...overrides,
});

describe('the target record a row finds, on a bidirectional run', () => {
  it.each(['target_wins', 'newest_wins'] as const)(
    '%s keeps the edit that took the target record out of the object’s filter',
    async (conflictStrategy) => {
      const { orchestrator, sent } = wired([source()], [held()]);

      const result = await orchestrator.execute(
        config({ conflictStrategy }, { where: "Status__c = 'Open'" }),
      );

      expect(result.status).toBe('success');
      expect(sent).toHaveLength(1);
      // Written over, the edit was gone: the row held the source's name and status.
      expect(sent[0]).not.toMatchObject({ Name: 'Acme' });
      expect(sent[0]).not.toMatchObject({ Status__c: 'Open' });
    },
  );

  it('merge keeps what the source leaves empty, out of the filter all the same', async () => {
    const { orchestrator, sent } = wired([source({ Name: null })], [held()]);

    await orchestrator.execute(
      config({ conflictStrategy: 'merge' }, { where: "Status__c = 'Open'" }),
    );

    expect(sent[0]).toMatchObject({ Status__c: 'Open' });
    expect(sent[0]).not.toMatchObject({ Name: null });
  });

  it.each([
    ['target_wins', 'jane@acme.com', '2026-10-02T10:00:00.000+0000'],
    ['newest_wins', 'jane@acme.com', '2026-10-02T10:00:00.000+0000'],
    ['merge', null, '2026-09-01T10:00:00.000+0000'],
  ] as const)(
    '%s leaves the email the target holds as it is, never made fictional',
    async (conflictStrategy, email, changed) => {
      // The run neutralizes the emails it writes: the tester's own address,
      // copied into the row to be kept, went back in as a fictional one.
      const { orchestrator, sent } = wired(
        [source({ Email__c: email })],
        [held({ Email__c: 'tester@corp.example.org', LastModifiedDate: changed })],
      );

      const result = await orchestrator.execute(config({ conflictStrategy }));

      expect(sent).toHaveLength(1);
      expect(sent[0]).not.toHaveProperty('Email__c');
      expect(sent[0]).toMatchObject({ Ext_Id__c: 'K1' });
      expect(result.contactPoints?.values ?? 0).toBe(0);
    },
  );

  it('still makes fictional the email the source gives it', async () => {
    const { orchestrator, sent } = wired(
      [source({ Email__c: 'jane@acme.com', LastModifiedDate: '2026-11-01T10:00:00.000+0000' })],
      [held({ Email__c: 'tester@corp.example.org' })],
    );

    await orchestrator.execute(config({ conflictStrategy: 'newest_wins' }));

    expect(sent[0].Email__c).toBe('jane@acme.com.invalid');
  });

  it('is read by the keys of the rows about to be written, and nothing else of the target', async () => {
    const rows = Array.from({ length: 450 }, (_, n) =>
      source({ Id: fakeId('001', n + 1), Ext_Id__c: `K${n + 1}` }),
    );
    const { orchestrator, statements } = wired(rows, [held()]);

    await orchestrator.execute(config({}, { where: "Status__c = 'Open'" }));

    expect(statements).toHaveLength(3);
    for (const soql of statements) {
      expect(soql).toMatch(/^SELECT Id, .* FROM Account WHERE Ext_Id__c IN \('K\d+'/);
      expect(soql).not.toContain("Status__c = 'Open'");
    }
  });

  it('is found when its key is written in another case, as an upsert finds it', async () => {
    const { orchestrator, sent } = wired([source()], [held({ Ext_Id__c: 'k1' })]);

    await orchestrator.execute(config());

    expect(sent[0]).not.toMatchObject({ Name: 'Acme' });
  });

  it('is another one when the target tells keys apart by their case, and the new record goes whole', async () => {
    const { orchestrator, sent } = wired(
      [source()],
      [held({ Ext_Id__c: 'k1' })],
      undefined,
      targetWriteFieldsOf({
        name: 'Account',
        createable: true,
        updateable: true,
        fields: FIELDS.map((field) =>
          field.name === 'Ext_Id__c' ? { ...field, unique: true, caseSensitive: true } : field,
        ),
      }),
    );

    await orchestrator.execute(config());

    // Left to the target under target wins, the record created had neither.
    expect(sent[0]).toMatchObject({ Ext_Id__c: 'K1', Name: 'Acme', Status__c: 'Open' });
  });

  it('is the one an update writes: its id, not the External ID the object also names', async () => {
    const id = fakeId('001', 1);
    // The record under the key is another one, which the update does not reach.
    const { orchestrator, sent, statements } = wired(
      [source({ Name: 'Acme', Status__c: 'Open' })],
      [
        held({ Id: id, Ext_Id__c: 'K9', Name: 'Acme edited', Status__c: 'Open' }),
        held({ Name: 'Acme', Status__c: 'Closed' }),
      ],
    );

    await orchestrator.execute(config({}, { operation: 'update' }));

    expect(statements).toEqual([expect.stringMatching(new RegExp(` WHERE Id IN \\('${id}'\\)$`))]);
    expect(sent[0]).toMatchObject({ Id: id, Status__c: 'Open' });
    expect(sent[0]).not.toMatchObject({ Name: 'Acme' });
  });

  it('counts among the conflicts of a simulation, the filter it left notwithstanding', async () => {
    const { orchestrator } = wired([source()], [held()]);

    const simulated = await orchestrator.simulate(config({}, { where: "Status__c = 'Open'" }));

    expect(simulated.objects[0]).toMatchObject({ conflicts: 1 });
  });

  it.each([
    ['target_wins', 1],
    ['merge', 0],
  ] as const)(
    'is counted once written over or kept: %s says so on the object’s result',
    async (conflictStrategy, kept) => {
      const { orchestrator } = wired(
        [source(), source({ Id: fakeId('001', 2), Ext_Id__c: 'K2' })],
        [held()],
      );

      const [account] = (await orchestrator.execute(config({ conflictStrategy }))).objectResults;

      // The count was 0 whatever the run found.
      expect(account.conflictCount).toBe(1);
      expect(account.conflictsSettled).toEqual({
        records: 1,
        kept,
        fields: ['Name', 'Status__c'],
        strategy: conflictStrategy,
      });
    },
  );

  it('is counted for no conflict on a record both orgs hold alike', async () => {
    const { orchestrator } = wired([source()], [{ ...source(), Id: fakeId('001', 901) }]);

    const [account] = (await orchestrator.execute(config())).objectResults;

    expect(account.conflictCount).toBe(0);
    expect(account.conflictsSettled).toBeUndefined();
  });

  it('fails the run, nothing sent of the object, when the target cannot be read', async () => {
    const { orchestrator, sent } = wired([source()], [held()], 'REQUEST_LIMIT_EXCEEDED');

    await expect(orchestrator.execute(config())).rejects.toThrow('REQUEST_LIMIT_EXCEEDED');

    expect(sent).toEqual([]);
  });
});
