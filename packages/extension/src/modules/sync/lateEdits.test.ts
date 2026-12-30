import type { Connection } from 'jsforce';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ConflictRecord,
  SyncConfig,
  SyncConflictStrategy,
  SyncObjectConfig,
} from '@sandforge/shared';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import { BulkDataWriter, syncWriterCalls } from './BulkDataWriter.js';
import { ConflictResolver } from './ConflictResolver.js';
import { DataSync } from './DataSync.js';
import { FieldMappingService } from './FieldMapping.js';
import { LateEdits } from './lateEdits.js';
import { SyncOrchestrator } from './SyncOrchestrator.js';
import { syncOverwriteKeeper } from './syncOverwrites.js';
import { targetByKey } from './targetByKey.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';
import { TransformPipeline } from './TransformPipeline.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

type Row = Record<string, unknown>;

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const RUN_USER = fakeId('005', 1);
const COLLEAGUE = fakeId('005', 2);

describe('LateEdits', () => {
  const read = { Ext__c: 'K1', Name: 'Read', Phone: '01', Fax: null, LastModifiedDate: at(10) };
  const conflict: ConflictRecord = {
    objectApiName: '',
    recordId: 'K1',
    sourceValues: { Name: 'Read', LastModifiedDate: at(10) },
    targetValues: { Name: 'Held', LastModifiedDate: at(5) },
    conflictFields: ['Name', 'LastModifiedDate'],
  };
  const row = { Ext__c: 'K1', Name: 'Read', Phone: '01', Fax: null };
  const held = { Id: fakeId('001', 1), Ext__c: 'K1', Name: 'Held', Phone: '01', Fax: null };
  const compared = (strategy: SyncConflictStrategy, runUser?: string): LateEdits | undefined =>
    LateEdits.of({
      strategy,
      keyField: 'Ext__c',
      unsettled: [read],
      conflicts: [conflict],
      runUser,
    });

  it('is nothing under source wins, which writes over what the target holds', () => {
    expect(compared('source_wins')).toBeUndefined();
  });

  it('leaves to the target a field changed there since the comparison, and no other', () => {
    const late = compared('target_wins');

    expect(late?.leaves(row, held)).toEqual([]);
    expect(late?.leaves(row, { ...held, Phone: '02' })).toEqual(['Phone']);
    // The column the read of what the call writes over does not name is not one changed.
    expect(late?.leaves(row, { Id: held.Id, Ext__c: 'k1' })).toEqual([]);
  });

  it('compares with what the two orgs held, not with the value the run made of it', () => {
    const late = compared('target_wins');

    // The phone both orgs held goes made fictional: nobody changed it in the target.
    expect(late?.leaves({ ...row, Phone: '+1 555 0100' }, held)).toEqual([]);
  });

  it('under newest wins, leaves it when the target is dated later than the source', () => {
    const late = compared('newest_wins');
    const edited = { ...held, Name: 'By hand' };

    expect(late?.leaves(row, { ...edited, LastModifiedDate: at(12) })).toEqual(['Name']);
    expect(late?.leaves(row, { ...edited, LastModifiedDate: at(8) })).toEqual([]);
    // Not told when: the source wins, as when the comparison finds no date.
    expect(late?.leaves(row, edited)).toEqual([]);
    // The platform dated the record anew, and changed no field the row carries.
    expect(late?.leaves(row, { ...held, LastModifiedDate: at(12) })).toEqual([]);
  });

  it('under newest wins, writes over what the run set off in the target, by its user', () => {
    const late = compared('newest_wins', RUN_USER);
    const later = { ...held, Name: 'By a flow', LastModifiedDate: at(12) };

    expect(late?.leaves(row, { ...later, LastModifiedById: RUN_USER })).toEqual([]);
    expect(late?.leaves(row, { ...later, LastModifiedById: RUN_USER.slice(0, 15) })).toEqual([]);
    expect(late?.leaves(row, { ...later, LastModifiedById: COLLEAGUE })).toEqual(['Name']);
    // Not told who the run writes as, nor who changed it: by the date alone.
    expect(compared('newest_wins')?.leaves(row, { ...later, LastModifiedById: RUN_USER })).toEqual([
      'Name',
    ]);
    expect(late?.leaves(row, later)).toEqual(['Name']);
  });

  it('under target wins, leaves what the run set off there too: the target has the last word', () => {
    const late = compared('target_wins', RUN_USER);

    expect(late?.leaves(row, { ...held, Name: 'By a flow', LastModifiedById: RUN_USER })).toEqual([
      'Name',
    ]);
  });

  it('under merge, leaves it where the source has no value alone', () => {
    const late = compared('merge');

    expect(late?.leaves(row, { ...held, Name: 'By hand', Fax: '03' })).toEqual(['Fax']);
  });

  it('counts what a call left among the conflicts settled on the target', () => {
    const late = compared('target_wins');
    const input = {
      conflicts: [conflict],
      unsettled: [read],
      matchField: 'Ext__c',
      writable: null,
      written: [row],
    };
    expect(late?.counted(input)).toBe(input);

    late?.leaves(row, { ...held, Phone: '02' });

    const counted = late?.counted(input);
    expect(counted?.conflicts[0].conflictFields).toEqual(['Name', 'LastModifiedDate', 'Phone']);
    expect(counted?.written).toEqual([{ Ext__c: 'K1', Name: 'Read', Fax: null }]);
  });
});

/** A time of the orgs, at `minute` past ten. */
function at(minute: number): string {
  return `2026-10-01T10:${String(minute).padStart(2, '0')}:00.000+0000`;
}

describe('a run that settles its conflicts, a record changed in the target while it goes', () => {
  const FIELDS = ['Ext__c', 'Name', 'Phone', 'Description'];
  const ACCOUNT = targetWriteFieldsOf({
    name: 'Account',
    createable: true,
    updateable: true,
    fields: [
      ...FIELDS.map((name) => ({ name, type: 'string', createable: true, updateable: true })),
      { name: 'LastModifiedDate', type: 'datetime', createable: false, updateable: false },
      { name: 'LastModifiedById', type: 'reference', createable: false, updateable: false },
    ],
  });
  let source: Row[];
  let target: Row[];
  /** The values from before each call kept, by record. */
  let kept: Row[];
  /** What a colleague does in the target once the first call has gone. */
  let meanwhile: () => void;
  /** And before any has, once the run has compared the two orgs. */
  let onceCompared: () => void;
  /** The rows a Bulk API job was sent, as uploaded. */
  let uploaded: string;
  /** The statements sent to the target. */
  let statements: string[];

  beforeEach(() => {
    const held = { Phone: '01', LastModifiedDate: at(1), LastModifiedById: RUN_USER };
    source = [1, 2, 3].map((n) => ({
      ...{ Id: fakeId('001', n), Ext__c: `K${n}`, Name: `Account ${n}`, Phone: '01' },
      ...{ Description: null, LastModifiedDate: at(2) },
    }));
    target = [1, 2, 3].map((n) => ({
      ...{ Id: fakeId('001', n), Ext__c: `K${n}`, Name: `Account ${n}` },
      ...{ Description: null, ...held },
    }));
    kept = [];
    statements = [];
    meanwhile = () => undefined;
    onceCompared = () => undefined;
    uploaded = '';
  });

  /** The colleague's edit of the third account, minutes after the run compared it. */
  const edits = (changes: Row) => (): void => {
    Object.assign(target[2], changes, { LastModifiedDate: at(9), LastModifiedById: COLLEAGUE });
  };

  /** The same field changed by a flow of the target, which an earlier call of the run set off. */
  const setsOff = (changes: Row) => (): void => {
    Object.assign(target[2], changes, { LastModifiedDate: at(9), LastModifiedById: RUN_USER });
  };

  function run(
    strategy: SyncConflictStrategy,
    over: Partial<SyncObjectConfig> = {},
    bulkFrom = 10_000,
  ): ReturnType<SyncOrchestrator['execute']> {
    const rows = async (soql: string): Promise<Row[]> => {
      statements.push(soql);
      return selectFrom(target, parseSoql(soql)).map((row) => ({ ...row }));
    };
    let calls = 0;
    const write = (key: string) => async (batch: Row[]) => {
      const answers = batch.map((row) => {
        const record = target.find((one) => one[key] === row[key]);
        Object.assign(record ?? {}, row, { LastModifiedDate: at(5), LastModifiedById: RUN_USER });
        return { id: record?.Id, success: true, errors: [], created: false };
      });
      if (++calls === 1) meanwhile();
      return answers;
    };
    const job = () => ({
      id: fakeId('750', 1),
      open: async () => undefined,
      uploadData: async (csv: string) => void (uploaded = csv),
      close: async () => undefined,
      abort: async () => undefined,
      check: async () => ({ id: fakeId('750', 1), state: 'JobComplete' }),
      getAllResults: async () => ({
        successfulResults: [],
        failedResults: [],
        unprocessedRecords: [],
      }),
    });
    const compares = targetByKey({
      pages: {
        query: async (soql) => {
          const records = await rows(soql);
          return { records, totalSize: records.length, done: true };
        },
        queryMore: vi.fn(),
      },
      describe: async () => ACCOUNT,
    });
    const writer = new BulkDataWriter({
      connection: {
        sobject: () => ({
          update: write('Id'),
          upsert: (batch: Row[], key: string) => write(key)(batch),
        }),
        bulk2: { createJob: () => job() },
      } as unknown as Connection,
      bulkExecutor: new BulkApiExecutor(bulkFrom),
      bulkManager: new BulkApiManager(),
      retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
      onProgress: () => undefined,
      log: () => undefined,
      calls: syncWriterCalls(
        { sending: () => undefined, writing: () => undefined } as never,
        syncOverwriteKeeper({
          query: rows,
          backup: {
            id: 'sync-before-run-1',
            keep: async (_object, records) => void kept.push(...records),
          },
          recorder: { flush: async () => undefined },
        }),
      ),
    });
    const config: SyncConfig = {
      id: 'cfg-1',
      name: 'Accounts',
      description: '',
      sourceOrgId: 'src-org',
      targetOrgId: 'tgt-org',
      direction: 'bidirectional',
      mode: 'full',
      conflictStrategy: strategy,
      enableRollback: false,
      keepContactPoints: true,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      objects: [
        {
          objectApiName: 'Account',
          operation: 'upsert',
          externalIdField: 'Ext__c',
          fieldMappings: [],
          transformRules: [],
          excludedFields: [],
          addOnFields: [],
          batchSize: 1,
          insertOrder: 0,
          ...over,
        },
      ],
    };
    return new SyncOrchestrator({
      dataSync: new DataSync({
        insert: vi.fn(),
        update: (object, records, size, options) => writer.update(object, records, size, options),
        upsert: (object, key, records, size, calls) =>
          writer.upsert(object, key, records, size, calls),
        delete: vi.fn(),
        describeTargetFields: async () => ACCOUNT,
      }),
      conflictResolver: new ConflictResolver(),
      fieldMapping: new FieldMappingService(),
      transformPipeline: new TransformPipeline(),
      querySource: async () => source.map((row) => ({ ...row })),
      queryTarget: async (...asked) => {
        const held = await compares(...asked);
        onceCompared();
        return held;
      },
      describeTargetFields: async () => ACCOUNT,
      runUser: async () => RUN_USER,
    }).execute(config);
  }

  it.each<[string, Partial<SyncObjectConfig>]>([
    ['an upsert', {}],
    ['an update', { operation: 'update', externalIdField: undefined }],
  ])('keeps under target wins what a colleague wrote before the call of %s', async (_, over) => {
    meanwhile = edits({ Phone: '02' });

    const result = await run('target_wins', over);

    expect(target[2].Phone).toBe('02');
    // Not written over, and so not among what the removal of the run gives back.
    expect(kept[2]).not.toHaveProperty('Phone');
    expect(result.objectResults[0]).toMatchObject({ success: 3, failed: 0 });
    expect(result.objectResults[0].conflictsSettled).toEqual({
      records: 1,
      kept: 1,
      fields: ['Phone'],
      strategy: 'target_wins',
    });
  });

  it('keeps under newest wins the newest, the edit made in the target since', async () => {
    source[2].Name = 'Renamed in the source';
    meanwhile = edits({ Phone: '02' });

    await run('newest_wins');

    // The source's own edit goes, on the field nobody changed in the target.
    expect(target[2]).toMatchObject({ Phone: '02', Name: 'Renamed in the source' });
  });

  it('writes the newer value of the source over what a flow the run set off gave the field', async () => {
    source[2].Phone = '03';
    meanwhile = setsOff({ Phone: '99' });

    const result = await run('newest_wins');

    expect(target[2].Phone).toBe('03');
    expect(result.objectResults[0].conflictsSettled).toMatchObject({ kept: 0 });
  });

  it('keeps under merge what a colleague wrote where the source has no value', async () => {
    meanwhile = edits({ Description: 'Called on Monday', Phone: '02' });

    await run('merge');

    expect(target[2]).toMatchObject({ Description: 'Called on Monday', Phone: '01' });
  });

  it('writes over it under source wins, and keeps the colleague value for the removal', async () => {
    meanwhile = edits({ Phone: '02' });

    await run('source_wins');

    expect(target[2].Phone).toBe('01');
    expect(kept[2]).toMatchObject({ Phone: '02' });
  });

  it('leaves it out of the rows of a Bulk API job, which is asked before it opens', async () => {
    onceCompared = edits({ Phone: '02' });

    await run('target_wins', { batchSize: 200 }, 1);

    // An empty cell writes nothing over the field.
    expect(
      uploaded
        .trim()
        .split('\n')
        .map((line) => line.split(',')[2]),
    ).toEqual(['Phone', '01', '01', '']);
  });

  it('sends no record a colleague changed in every field, which stays dated by them', async () => {
    const theirs = { Name: 'Renamed there', Phone: '02', Description: 'Called on Monday' };
    meanwhile = edits(theirs);

    const result = await run('target_wins');

    expect(target[2]).toMatchObject({
      ...theirs,
      LastModifiedDate: at(9),
      LastModifiedById: COLLEAGUE,
    });
    expect(result.objectResults[0]).toMatchObject({ success: 3, failed: 0 });

    // Nor in the rows of a job.
    meanwhile = () => undefined;
    Object.assign(target[2], { Name: 'Account 3', Phone: '01', Description: null });
    onceCompared = edits(theirs);
    await run('target_wins', { batchSize: 200 }, 1);

    expect(
      uploaded
        .trim()
        .split('\n')
        .map((line) => line.split(',')[0]),
    ).toEqual(['Ext__c', 'K1', 'K2']);
  });

  it('asks the target nothing more for it', async () => {
    await run('target_wins');
    const quiet = statements.length;
    statements = [];
    meanwhile = edits({ Phone: '02' });

    await run('target_wins');

    expect(statements).toHaveLength(quiet);
  });
});
