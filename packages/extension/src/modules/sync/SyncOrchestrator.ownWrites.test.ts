import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncConfig } from '@sandforge/shared';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { fakeId } from '../../test/sampleSource.js';
import { ConflictResolver } from './ConflictResolver.js';
import { DataSync } from './DataSync.js';
import { FieldMappingService } from './FieldMapping.js';
import { SyncConfigStore } from './SyncConfigStore.js';
import { SyncOrchestrator, type SyncOrchestratorDeps } from './SyncOrchestrator.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';
import { TransformPipeline } from './TransformPipeline.js';

/*
 * Runs settled by "newest wins" over a target that stamps each write with its
 * own time and the user who made it, as an org does.
 */

type Row = Record<string, unknown>;

const RUN_USER = fakeId('005', 1);
const PERSON = fakeId('005', 2);
const TARGET_ID = fakeId('001', 901);
const DAY = 86_400_000;

const ACCOUNT = targetWriteFieldsOf({
  name: 'Account',
  createable: true,
  updateable: true,
  fields: ['Ext_Id__c', 'Name'].map((name) => ({
    name,
    type: 'string',
    createable: true,
    updateable: true,
  })),
});

const config = (overrides: Partial<SyncConfig> = {}): SyncConfig => ({
  id: 'cfg-newest',
  name: 'Accounts',
  description: '',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  direction: 'bidirectional',
  mode: 'full',
  conflictStrategy: 'newest_wins',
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
    },
  ],
  ...overrides,
});

describe('a record the configuration wrote last, under newest wins', () => {
  /** The orgs' time, which both stamp their records with. */
  let clock: number;
  let store: SyncConfigStore;
  let source: Row;
  let target: Row;
  /** What happens in the orgs between the run's read and its write, once. */
  let during: (() => void) | undefined;
  let query: SyncOrchestratorDeps['queryTargetRows'];

  const now = (): string => new Date(clock).toISOString().replace('Z', '+0000');
  const edit = (row: Row, changes: Row, by: string): void => {
    clock += 5_000;
    Object.assign(row, changes, { LastModifiedDate: now(), LastModifiedById: by });
    clock += 5_000;
  };

  beforeEach(() => {
    clock = Date.parse('2026-10-01T10:00:00.000Z');
    store = new SyncConfigStore(new ConfigStore(new InMemoryConfigStoreBackend()));
    store.save(config());
    source = { Id: fakeId('001', 1), Ext_Id__c: 'K1' };
    target = { Id: TARGET_ID, Ext_Id__c: 'K1' };
    edit(target, { Name: 'v0' }, RUN_USER);
    edit(source, { Name: 'v1' }, PERSON);
    during = undefined;
    query = async (soql) => {
      expect(soql).toBe(
        `SELECT LastModifiedDate, LastModifiedById FROM Account WHERE Id IN ('${TARGET_ID}')`,
      );
      return [{ ...target }];
    };
  });

  async function run(
    given: SyncConfig = config(),
    extra: Partial<SyncOrchestratorDeps> = {},
  ): Promise<Awaited<ReturnType<SyncOrchestrator['execute']>>> {
    const result = await new SyncOrchestrator({
      dataSync: new DataSync({
        insert: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
        upsert: async (_object, _key, rows) => {
          clock += 30_000;
          during?.();
          during = undefined;
          for (const row of rows) edit(target, row, RUN_USER);
          return rows.map(() => ({ id: TARGET_ID, success: true, errors: [], created: false }));
        },
        describeTargetFields: async () => ACCOUNT,
      }),
      conflictResolver: new ConflictResolver(),
      fieldMapping: new FieldMappingService(),
      transformPipeline: new TransformPipeline(),
      querySource: async () => [{ ...source }],
      queryTarget: async () => [{ ...target }],
      queryTargetRows: (soql) => query!(soql),
      ownWrites: store.ownWritesStore(),
      ...extra,
    }).execute(given);
    clock += DAY;
    return result;
  }

  it('takes the edit the source got while the last run was going', async () => {
    during = () => edit(source, { Name: 'v2' }, PERSON);

    await run();
    expect(target.Name).toBe('v1');
    const second = await run();

    // The run's own write was the newest date of the two: every run kept
    // v1, and wrote it once more, newer still.
    expect(target.Name).toBe('v2');
    expect(second.status).toBe('success');
  });

  it('keeps what a person wrote in the target after the last run, as that very user', async () => {
    during = () => edit(source, { Name: 'v2' }, PERSON);
    await run();
    edit(target, { Name: 'by hand' }, RUN_USER);

    await run();

    expect(target.Name).toBe('by hand');
  });

  it('keeps, run after run, the edit of the target the first run kept', async () => {
    edit(target, { Name: 'by hand' }, PERSON);

    for (let at = 0; at < 3; at++) await run();
    expect(target.Name).toBe('by hand');

    // The source edited since is the newest of the two.
    edit(source, { Name: 'v3' }, PERSON);
    await run();
    expect(target.Name).toBe('v3');
  });

  it('compares the dates alone for a configuration that is not saved, and reads none back', async () => {
    during = () => edit(source, { Name: 'v2' }, PERSON);
    const unsaved = config({ id: 'not-saved' });
    query = vi.fn();

    await run(unsaved);
    await run(unsaved);

    expect(target.Name).toBe('v1');
    expect(query).not.toHaveBeenCalled();
  });

  it('says when the dates of what it wrote could not be read back', async () => {
    query = async () => {
      throw new Error('REQUEST_LIMIT_EXCEEDED');
    };

    const result = await run();

    expect(result.status).toBe('success');
    expect(result.objectResults[0].errors).toEqual([
      'When this run wrote its records could not be read back (REQUEST_LIMIT_EXCEEDED): under ' +
        'newest wins, the next run may take these writes for edits made in the target.',
    ]);
  });

  it('counts the read back among the requests the gate is asked for', async () => {
    const hold = vi.fn(async () => ({ answer: { go: true as const } }));
    const gate = { hold, measure: vi.fn() } as unknown as SyncOrchestratorDeps['writeGate'];
    const counted = { writeGate: gate, countSource: async () => 1 };

    await run(config(), counted);
    await run(config({ conflictStrategy: 'target_wins' }), counted);

    expect(hold).toHaveBeenNthCalledWith(1, expect.objectContaining({ readBack: 1 }));
    expect(hold).toHaveBeenNthCalledWith(2, expect.not.objectContaining({ readBack: 1 }));
  });
});
