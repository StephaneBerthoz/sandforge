/**
 * What a run of the panel compares its rows with when its strategy is another
 * than source wins: through the real orchestrator, writer and gate, over two
 * sandboxes whose reads answer the WHERE they are sent.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncConfig, SyncExecutionResult, SyncObjectConfig } from '@sandforge/shared';
import { SyncOpsHandler } from './SyncOpsHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { fakeId } from '../../test/sampleSource.js';
import { answeringDeliverability } from '../../test/deliverabilityOrg.js';
import { BackupRecordStore, nodeBackupFiles } from '../../modules/dataops/BackupRecordStore.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { SyncOrchestrator } from '../../modules/sync/SyncOrchestrator.js';
import type { SyncOrchestratorDeps } from '../../modules/sync/SyncOrchestrator.js';
import { nodeSyncRunCreations } from '../../modules/sync/SyncRunCreations.js';
import { clearDescribeCache } from '../../core/connection/describeCache.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';

type Row = Record<string, unknown>;

const FIELDS = [
  { name: 'Id', type: 'id', createable: false, updateable: false, idLookup: true },
  {
    name: 'Ext__c',
    type: 'string',
    length: 40,
    createable: true,
    updateable: true,
    externalId: true,
    idLookup: true,
  },
  { name: 'LastName', type: 'string', createable: true, updateable: true },
  { name: 'Status__c', type: 'string', createable: true, updateable: true },
];

/** The rows of `rows` a statement selects, by the one condition its WHERE may hold. */
function selected(rows: readonly Row[], soql: string): Row[] {
  const list = /\b(\w+) IN \(([^)]*)\)/.exec(soql);
  const equal = /\b(\w+) = '([^']*)'/.exec(soql);
  return rows.filter((row) => {
    if (list) return list[2].includes(`'${String(row[list[1]])}'`);
    return !equal || row[equal[1]] === equal[2];
  });
}

/**
 * Two sandboxes holding `source` and `target`: the rows the target is sent by
 * an upsert, or by an update, `held` told the date each update is held to.
 * `user` is who the target says the session is; `onceCompared` runs once the
 * target's records have been read a first time.
 */
function mockOrgs(
  source: readonly Row[],
  target: readonly Row[],
  {
    user,
    onceCompared,
    held,
  }: { user?: string; onceCompared?: () => void; held?: (since: string | undefined) => void } = {},
): Row[] {
  const sent: Row[] = [];
  let compared = false;
  vi.mocked(getJsforceConnection).mockImplementation(async (orgId: string) => {
    const rows = orgId === 'src-org' ? source : target;
    return {
      query: vi.fn(async (soql: string) => {
        const ofContacts = / FROM Contact\b/.test(soql) && !soql.includes('IsPersonAccount');
        const records = ofContacts ? selected(rows, soql).map((row) => ({ ...row })) : [];
        if (records.length > 0 && rows === target && !compared) {
          compared = true;
          onceCompared?.();
        }
        return { done: true, totalSize: records.length, records };
      }),
      queryMore: vi.fn(),
      identity: vi.fn(async () => ({ user_id: user })),
      describe: vi.fn(async (name: string) => ({
        name,
        createable: true,
        updateable: true,
        fields: name === 'Contact' ? FIELDS : [],
      })),
      sobject: vi.fn(() => ({
        create: vi.fn(),
        update: vi.fn(async (batch: Row[], options?: { headers?: Record<string, string> }) => {
          held?.(options?.headers?.['If-Unmodified-Since']);
          sent.push(...batch.map((row) => ({ ...row })));
          return batch.map((row) => ({ id: row.Id, success: true, errors: [] }));
        }),
        destroy: vi.fn(),
        upsert: vi.fn(async (batch: Row[]) => {
          sent.push(...batch.map((row) => ({ ...row })));
          return batch.map(() => ({ id: fakeId('003', 902), success: true, errors: [] }));
        }),
      })),
      request: vi.fn(
        answeringDeliverability('withheld', async () =>
          orgId === 'tgt-org' ? { DataStorageMB: { Max: 500, Remaining: 400 } } : {},
        ).request,
      ),
      limitInfo: undefined,
    } as never;
  });
  return sent;
}

const contacts = (overrides: Partial<SyncObjectConfig> = {}): SyncConfig => ({
  id: 'cfg-held',
  name: 'contacts',
  description: '',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  direction: 'bidirectional',
  mode: 'full',
  objects: [
    {
      objectApiName: 'Contact',
      operation: 'upsert',
      externalIdField: 'Ext__c',
      batchSize: 200,
      fieldMappings: [],
      transformRules: [],
      excludedFields: [],
      addOnFields: [],
      insertOrder: 0,
      ...overrides,
    },
  ],
  conflictStrategy: 'target_wins',
  enableRollback: false,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
});

describe('a Sync run from the panel under “target wins”', () => {
  let dir: string;

  /** A run of `config`, the read of an object bound at `bound` records. */
  async function run(config: SyncConfig, bound?: number): Promise<SyncExecutionResult> {
    let id = 0;
    const deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      stateSync: {},
      orgManager: { getOrg: vi.fn(() => ({ orgType: 'Sandbox' })) },
      orgRegistry: {},
      configStore: {
        get: () => undefined,
        set: vi.fn(),
        delete: vi.fn(),
        has: () => false,
        getByCategory: () => ({}),
        getAllKeys: () => [],
      },
      infraServices: { productionGuard: new ProductionGuard() },
      services: {
        getSandforgeSetting: (key: string, fallback: unknown) =>
          key === 'sync.maxRecordsPerObject' && bound !== undefined ? bound : fallback,
        syncOrchestrator: (d: SyncOrchestratorDeps) => new SyncOrchestrator(d),
      },
      nextId: () => `out-${++id}`,
    } as unknown as HandlerDeps;
    const handler = new SyncOpsHandler(deps);
    handler.setTargetAutomation({
      read: async () => ({
        objectsRead: [],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 0,
      }),
    });
    handler.setRunCreations(nodeSyncRunCreations(dir));
    handler.setBackupRecordStore(new BackupRecordStore(nodeBackupFiles(dir)));
    return handler.executeScheduled(config, 'schedule');
  }

  beforeEach(() => {
    vi.clearAllMocks();
    clearDescribeCache();
    dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-held-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const source = {
    Id: fakeId('003', 2),
    Ext__c: 'K2',
    LastName: 'SourceValue',
    Status__c: 'Open',
  };
  const edited = {
    Id: fakeId('003', 902),
    Ext__c: 'K2',
    LastName: 'TargetEdit',
    Status__c: 'Closed',
  };
  const other = { Id: fakeId('003', 901), Ext__c: 'K1', LastName: 'Other', Status__c: 'Open' };

  it('finds the target record its row matches past the bound of the read', async () => {
    // Bound to one record, the read of the target stopped at K1: K2's edit
    // was written over, and the run said success.
    const sent = mockOrgs([source], [other, edited]);

    const result = await run(contacts(), 1);

    expect(result.status).toBe('success');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ Ext__c: 'K2' });
    expect(sent[0].LastName).not.toBe('SourceValue');
  });

  it('finds the target record an edit took out of the object’s filter', async () => {
    const sent = mockOrgs([source], [other, edited]);

    await run(contacts({ where: "Status__c = 'Open'" }));

    expect(sent).toHaveLength(1);
    expect(sent[0].LastName).not.toBe('SourceValue');
    expect(sent[0].Status__c).not.toBe('Open');
  });

  it.each([
    ['the target’s automation, as the run’s user', fakeId('005', 1), 'SourceValue'],
    ['a colleague', fakeId('005', 2), undefined],
  ])(
    'settles by date, under “newest wins”, a name given in the target as the run goes by %s',
    async (_, by, name) => {
      const at = (minute: number): string => `2026-10-01T10:0${minute}:00.000+0000`;
      const held = { ...edited, LastModifiedDate: at(1), LastModifiedById: fakeId('005', 9) };
      const sent = mockOrgs([{ ...source, LastModifiedDate: at(2) }], [held], {
        user: fakeId('005', 1),
        onceCompared: () =>
          Object.assign(held, {
            LastName: 'Given meanwhile',
            LastModifiedDate: at(5),
            LastModifiedById: by,
          }),
      });

      await run({ ...contacts(), conflictStrategy: 'newest_wins' });

      expect(sent).toHaveLength(1);
      expect(sent[0].LastName).toBe(name);
    },
  );

  it('holds an update by the records’ ids to what it read right before it, and an update of a run one way to nothing', async () => {
    const dated = { ...edited, LastModifiedDate: '2026-10-01T10:01:00.000+0000' };
    const held = vi.fn();
    const config = contacts({ operation: 'update', externalIdField: undefined });

    const sent = mockOrgs([{ ...source, Id: edited.Id }], [dated], { held });
    await run({ ...config, conflictStrategy: 'merge' });
    mockOrgs([{ ...source, Id: edited.Id }], [dated], { held });
    await run({ ...config, direction: 'source_to_target', conflictStrategy: 'source_wins' });

    expect(sent.map((row) => row.LastName)).toEqual(['SourceValue']);
    expect(held.mock.calls).toEqual([['Thu, 01 Oct 2026 10:01:00 GMT'], [undefined]]);
  });
});
