import * as path from 'node:path';

import { describe, it, expect, vi, beforeEach } from 'vitest';

import { DataOpsHandler } from './DataOpsHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { BackupRecordStore } from '../../modules/dataops/BackupRecordStore.js';
import type { BaseMessage } from '@sandforge/shared';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { forgetRefusedSessions, noteRefusedSession } from '../../core/connection/refusedSession.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { CHANGED_SINCE_REFUSAL } from '../../core/common/updateUnlessChanged.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { conditionSent } from '../../test/memoryRemovalOrg.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { stoppedMasking } from '../../test/openMasking.js';
import { uncountedWritesOf } from '../../modules/forge/storageWritten.js';

// What the org runs as a masking or a restore writes its records: nothing,
// as an org without flows or triggers on them answers. The gate reads it
// before every write; a test of what it refuses gives a reader of its own.
vi.mock('../../modules/forge/TargetAutomationReader.js', () => ({
  TargetAutomationReader: class {
    read(_orgId: string, objects: readonly string[]) {
      return Promise.resolve({
        objectsRead: [...objects],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 0,
      });
    }
  },
  targetAutomationQueries: () => ({}),
}));

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/**
 * Backup record payloads must reach the file store, not globalState.
 *
 * The handler keeps writing the backup *meta* to ConfigStore — it is small and
 * it is what the history list reads — but the record sets themselves are what
 * made every unrelated `configStore.set()` re-serialize megabytes.
 */

/** The backup files, kept in memory, and the store over them that the handler writes through. */
function memoryFiles() {
  const files = new Map<string, string>();
  /** When each file was last written, in milliseconds since the epoch. */
  const modified = new Map<string, number>();
  /** Every page added to a file, in order, with the record count each held. */
  const appended: Array<{ file: string; records: number }> = [];
  /** Whether a file is refused its removal, as one another process holds open. */
  let removalRefused = false;
  const refuseRemoval = (refused: boolean): void => {
    removalRefused = refused;
  };
  const store = new BackupRecordStore({
    storagePath: '/storage',
    readFile: async (p) => {
      const content = files.get(p);
      if (content === undefined) throw new Error('ENOENT');
      return content;
    },
    writeFile: async (p, content) => {
      files.set(p, content);
      modified.set(p, Date.now());
    },
    appendFile: async (p, content) => {
      appended.push({ file: path.basename(p), records: content.trimEnd().split('\n').length });
      files.set(p, (files.get(p) ?? '') + content);
      modified.set(p, Date.now());
    },
    exists: async (p) => files.has(p),
    readLines: async function* (p) {
      yield* (files.get(p) ?? '').split('\n');
    },
    mkdir: async () => undefined,
    rm: async (p) => {
      if (removalRefused) throw new Error('EBUSY: resource busy or locked');
      files.delete(p);
      modified.delete(p);
    },
    listFiles: async (dir) =>
      [...files.keys()]
        .filter((p) => path.dirname(p) === dir)
        .map((p) => ({ name: path.basename(p), modifiedMs: modified.get(p) ?? Date.now() })),
  });
  /** Make a file of the backups directory last written `ms` ago. */
  const age = (name: string, ms: number): void => {
    modified.set(path.join('/storage', 'backups', name), Date.now() - ms);
  };
  /** The names of the files in the backups directory. */
  const names = (): string[] => [...files.keys()].map((p) => path.basename(p)).sort();
  /** The records of one object of a backup, as its file holds them, one per line. */
  const recordsIn = (operationId: string, objectApiName: string): Array<Record<string, unknown>> =>
    (files.get(path.join('/storage', 'backups', `${operationId}__${objectApiName}.ndjson`)) ?? '')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  return { files, appended, store, recordsIn, age, names, refuseRemoval };
}

interface Harness {
  handler: DataOpsHandler;
  deps: HandlerDeps;
  config: ConfigStore;
  files: ReturnType<typeof memoryFiles>;
}

/**
 * A handler over an in-memory config store and backup files, and the org type
 * a backup reads its page size from: a Developer Edition reads 500 rows a page.
 *
 * @param cap - What `sandforge.backup.maxRecordsPerObject` says, when it says anything.
 */
function createHarness(
  options: { withStore?: boolean; cap?: unknown; orgType?: string; maxAgeDays?: unknown } = {},
): Harness {
  let idCounter = 0;
  const config = new ConfigStore(new InMemoryConfigStoreBackend());
  config.initialize();
  const deps = {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() },
    stateSync: {},
    orgManager: { getOrg: vi.fn(() => ({ orgType: options.orgType ?? 'Developer Edition' })) },
    orgRegistry: {},
    configStore: config,
    secretVault: {},
    authProvider: {},
    sfdxBridge: {},
    services: {
      getSandforgeSetting: (key: string, fallback: unknown) =>
        key === 'backup.maxRecordsPerObject' && 'cap' in options
          ? options.cap
          : key === 'backup.maxAgeDays' && 'maxAgeDays' in options
            ? options.maxAgeDays
            : fallback,
    },
    // A restore refuses to write without a Production Guard, and the
    // extension always injects one.
    infraServices: {
      productionGuard: new ProductionGuard(),
      backgroundRegistry: new BackgroundOperationRegistry(),
    },
    nextId: () => String(++idCounter),
  } as unknown as HandlerDeps;

  const files = memoryFiles();
  const handler = new DataOpsHandler(deps);
  if (options.withStore !== false) handler.setBackupRecordStore(files.store);
  return { handler, deps, config, files };
}

/** `count` contacts, as the org would hand them over. */
function contactsOf(count: number): Array<Record<string, unknown>> {
  return Array.from({ length: count }, (_, i) => ({
    Id: `003-${i + 1}`,
    Name: `Contact ${i + 1}`,
  }));
}

/** A Contact the restore may write: its Id is the key, its Name a field anyone may write. */
const contactDescribe = {
  name: 'Contact',
  label: 'Contact',
  createable: true,
  updateable: true,
  deletable: true,
  queryable: true,
  fields: [
    {
      name: 'Id',
      label: 'Id',
      type: 'id',
      createable: false,
      updateable: false,
      permissionable: false,
    },
    {
      name: 'Name',
      label: 'Name',
      type: 'string',
      createable: true,
      updateable: true,
      permissionable: true,
    },
  ],
  recordTypeInfos: [],
  childRelationships: [],
};

/**
 * An org holding `rows` of Contact, read as Salesforce reads them: one
 * statement, its pages as large as `Sforce-Query-Options: batchSize` asks,
 * each but the last naming the next by `nextRecordsUrl`. Its user holds View
 * All Data unless told, as `UserPermissionAccess` answers it; `refused`, the
 * org refuses that statement.
 */
function pagedOrg(
  rows: Array<Record<string, unknown>>,
  quirks: {
    failPage?: number;
    onPage?: (page: number) => void;
    viewAllData?: boolean | 'refused';
  } = {},
) {
  let pagesServed = 0;
  const pageOf = (offset: number, options?: { headers?: Record<string, string> }) => {
    pagesServed += 1;
    quirks.onPage?.(pagesServed);
    if (pagesServed === quirks.failPage) {
      throw new Error('QUERY_TIMEOUT: Your query request was running for too long.');
    }
    const asked = /batchSize=(\d+)/.exec(options?.headers?.['Sforce-Query-Options'] ?? '');
    const size = asked ? Number(asked[1]) : 2000;
    const records = rows.slice(offset, offset + size).map((r) => ({ ...r }));
    const next = offset + size;
    return next < rows.length
      ? {
          records,
          done: false,
          totalSize: rows.length,
          nextRecordsUrl: `/services/data/v66.0/query/01gXX0000000001-${next}`,
        }
      : { records, done: true, totalSize: rows.length };
  };
  const query = vi.fn(async (soql: string, options?: { headers?: Record<string, string> }) => {
    if (soql === 'SELECT Id FROM Organization') return { records: [], done: true, totalSize: 0 };
    if (soql === 'SELECT PermissionsViewAllData FROM UserPermissionAccess') {
      const held = quirks.viewAllData ?? true;
      if (held === 'refused') {
        throw new Error("INVALID_TYPE: sObject type 'UserPermissionAccess' is not supported.");
      }
      return { records: [{ PermissionsViewAllData: held }], done: true, totalSize: 1 };
    }
    return pageOf(0, options);
  });
  const queryMore = vi.fn(async (url: string, options?: { headers?: Record<string, string> }) =>
    pageOf(Number(/-(\d+)$/.exec(url)?.[1] ?? 0), options),
  );
  const conn = {
    query,
    queryMore,
    describe: vi.fn().mockResolvedValue(contactDescribe),
    sobject: vi.fn(() => ({ upsert: vi.fn(), update: vi.fn() })),
  };
  vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
  return { query, queryMore };
}

function backupMsg(id: string, objects: string[] = ['Contact']): InboundRequest {
  return inboundRequest({
    id,
    type: 'backup:execute',
    timestamp: Date.now(),
    payload: { orgId: 'org-1', objects },
  } as BaseMessage);
}

function rollbackMsg(operationId: string): InboundRequest {
  return inboundRequest({
    id: `rb-${operationId}`,
    type: 'dataops:rollback',
    timestamp: Date.now(),
    payload: { orgId: 'org-1', operationId },
  } as BaseMessage);
}

/** The messages a handler posted of one type. */
function postedOf(
  deps: HandlerDeps,
  type: string,
): Array<BaseMessage & { payload: Record<string, unknown> }> {
  return (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls
    .map((c) => c[0] as BaseMessage & { payload: Record<string, unknown> })
    .filter((m) => m.type === type);
}

describe('DataOpsHandler backup record storage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('writes record payloads to the file store, not to ConfigStore', async () => {
    const { handler, config, files } = createHarness();
    pagedOrg(contactsOf(1));

    await handler.handle(backupMsg('req-1'));

    expect(files.recordsIn('req-1', 'Contact')).toEqual(contactsOf(1));
    // Meta still lands in ConfigStore; the per-object record key must not.
    expect(config.get('backup:req-1')).toBeDefined();
    expect(config.get('backup:req-1:Contact')).toBeUndefined();
  });

  it('falls back to ConfigStore when no store is injected', async () => {
    // Keeps the handler usable in tests and in any composition that skips the
    // late-injection step, rather than silently dropping the records.
    const { handler, config } = createHarness({ withStore: false });
    pagedOrg(contactsOf(3));

    await handler.handle(backupMsg('req-1'));

    expect(config.get('backup:req-1:Contact')).toEqual(contactsOf(3));
  });

  describe('every page of an object, up to the cap', () => {
    it('reads past the tier’s page, a page at a time, and writes each page before asking for the next', async () => {
      // Live: 1 220 contacts on a Developer Edition, 500 backed up, and a
      // masking run then masked all 1 220.
      const { handler, deps, config, files } = createHarness();
      const { query, queryMore } = pagedOrg(contactsOf(1_234));

      await handler.handle(backupMsg('bk-all'));

      // One statement, no LIMIT, its pages the tier's 500 rows: after the one
      // that read who the backup reads the org as.
      const reads = query.mock.calls.filter(([statement]) => statement.includes('FROM Contact'));
      expect(reads).toHaveLength(1);
      const [[soql, options]] = reads;
      expect(soql).toBe('SELECT Id, Name FROM Contact');
      expect(options?.headers).toEqual({ 'Sforce-Query-Options': 'batchSize=500' });
      expect(queryMore).toHaveBeenCalledTimes(2);
      // Written as they came: each page went to disk before the next was asked
      // for, so no more than a page of the object was ever held.
      expect(files.appended).toEqual([
        { file: 'bk-all__Contact.ndjson', records: 500 },
        { file: 'bk-all__Contact.ndjson', records: 500 },
        { file: 'bk-all__Contact.ndjson', records: 234 },
      ]);
      expect(files.recordsIn('bk-all', 'Contact')).toEqual(contactsOf(1_234));
      expect(config.get('backup:bk-all')).toMatchObject({
        totalRecords: 1_234,
        partial: false,
        cap: 50_000,
        objects: [
          { objectApiName: 'Contact', recordCount: 1_234, orgCount: 1_234, truncated: false },
        ],
      });
      expect(postedOf(deps, 'dataops:backup:response')[0]?.payload).toMatchObject({
        totalRecords: 1_234,
        objects: [{ objectApiName: 'Contact', recordCount: 1_234, orgCount: 1_234 }],
      });
      expect(postedOf(deps, 'dataops:backup:response')[0]?.payload).not.toHaveProperty('partial');
    });

    it('reads two thousand rows a page on a sandbox', async () => {
      const { handler, files } = createHarness({ orgType: 'Sandbox' });
      const { query } = pagedOrg(contactsOf(4_500));

      await handler.handle(backupMsg('bk-sandbox'));

      const read = query.mock.calls.find(([statement]) => statement.includes('FROM Contact'));
      expect(read?.[1]?.headers).toEqual({
        'Sforce-Query-Options': 'batchSize=2000',
      });
      expect(files.appended.map((a) => a.records)).toEqual([2_000, 2_000, 500]);
    });

    it('stops at the cap the setting sets, and says so with the rows the org holds, in the answer, the list and the coverage check', async () => {
      const { handler, deps, config, files } = createHarness({ cap: 700 });
      const { queryMore } = pagedOrg(contactsOf(1_234));

      await handler.handle(backupMsg('bk-cap'));

      // 500, then the 200 left of the cap from the second page; no third page.
      expect(queryMore).toHaveBeenCalledTimes(1);
      expect(files.recordsIn('bk-cap', 'Contact')).toEqual(contactsOf(700));
      const held = {
        objectApiName: 'Contact',
        recordCount: 700,
        orgCount: 1_234,
        truncated: true,
        stoppedAt: 'cap',
      };
      expect(config.get('backup:bk-cap')).toMatchObject({
        partial: true,
        cap: 700,
        objects: [held],
      });
      expect(postedOf(deps, 'dataops:backup:response')[0]?.payload).toMatchObject({
        partial: true,
        objects: [held],
      });
      expect(deps.log).toHaveBeenCalledWith(
        '[WARN] backup of Contact stopped at the cap of 700 record(s): the object holds 1234.',
      );

      await handler.handle(
        inboundRequest({
          id: 'list-1',
          type: 'backup:list',
          timestamp: Date.now(),
          payload: { orgId: 'org-1' },
        } as BaseMessage),
      );
      expect(postedOf(deps, 'backup:list:result')[0]?.payload).toMatchObject({
        backups: [{ status: 'completed', partial: true, objectResults: [held] }],
      });

      vi.mocked(getJsforceConnection).mockResolvedValue({
        query: vi.fn(async () => ({ records: [], done: true, totalSize: 1_234 })),
      } as never);
      await handler.handle(
        inboundRequest({
          id: 'coverage-1',
          type: 'dataops:anonymize:coverage',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', templateId: 'tpl-gdpr-standard' },
        } as BaseMessage),
      );
      const coverage = postedOf(deps, 'dataops:anonymize:coverage:response')[0]?.payload;
      // Past the cap, the coverage plans the run in slices of it.
      expect(coverage?.objects).toContainEqual({
        objectApiName: 'Contact',
        count: 1_234,
        backedUp: 700,
        truncated: true,
        stoppedAt: 'cap',
        slicePlan: { objectApiName: 'Contact', size: 700, slices: 2 },
      });
    });

    it('reads every row of an object the cap holds exactly, and calls it whole', async () => {
      const { handler, config } = createHarness({ cap: 1_000 });
      pagedOrg(contactsOf(1_000));

      await handler.handle(backupMsg('bk-exact'));

      expect(config.get('backup:bk-exact')).toMatchObject({
        partial: false,
        objects: [{ recordCount: 1_000, truncated: false }],
      });
    });

    it('holds the cap within the bounds the manifest gives it', async () => {
      const read = async (cap: unknown): Promise<unknown> => {
        const { handler, config } = createHarness({ cap });
        pagedOrg(contactsOf(150));
        await handler.handle(backupMsg(`bk-${String(cap)}`));
        return (config.get(`backup:bk-${String(cap)}`) as { cap?: unknown } | undefined)?.cap;
      };

      expect(await read(5)).toBe(100);
      expect(await read(5_000_000)).toBe(1_000_000);
      expect(await read(1_500.7)).toBe(1_500);
      expect(await read('all of them')).toBe(50_000);
    });
  });

  describe('a backup that does not finish', () => {
    it('keeps what a read failing part-way wrote, listed as failed and partial, and says so', async () => {
      const { handler, deps, config, files } = createHarness();
      pagedOrg(contactsOf(1_234), { failPage: 3 });

      await handler.handle(backupMsg('bk-fail', ['Contact']));

      const meta = config.get('backup:bk-fail');
      expect(meta).toMatchObject({
        status: 'failed',
        partial: true,
        totalRecords: 1_000,
        objects: [
          {
            objectApiName: 'Contact',
            recordCount: 1_000,
            orgCount: 1_234,
            truncated: true,
            stoppedAt: 'failure',
          },
        ],
      });
      expect(files.recordsIn('bk-fail', 'Contact')).toHaveLength(1_000);
      // The page hears the failure, and what was kept of it.
      const [error] = postedOf(deps, 'dataops:error');
      expect(String(error?.payload.message)).toBe(
        'QUERY_TIMEOUT: Your query request was running for too long. — the backup keeps the ' +
          '1000 record(s) read before it stopped, listed as partial: Contact 1000 of 1234 ' +
          '(the read failed).',
      );
      expect(postedOf(deps, 'dataops:backup:response')).toHaveLength(0);

      await handler.handle(
        inboundRequest({
          id: 'list-2',
          type: 'backup:list',
          timestamp: Date.now(),
          payload: { orgId: 'org-1' },
        } as BaseMessage),
      );
      expect(postedOf(deps, 'backup:list:result')[0]?.payload).toMatchObject({
        backups: [{ status: 'failed', partial: true }],
      });
    });

    it('says what it kept, then whose session it was, when the org ends the session part way', async () => {
      const { handler, deps } = createHarness();
      pagedOrg(contactsOf(1_234), {
        onPage: (page) => {
          if (page !== 3) return;
          noteRefusedSession({ org: 'org-1', alias: 'DEV', renewal: 'Reconnect it.' });
          throw Object.assign(new Error('Session expired or invalid'), {
            name: 'INVALID_SESSION_ID',
            errorCode: 'INVALID_SESSION_ID',
          });
        },
      });

      try {
        await handler.handle(backupMsg('bk-session', ['Contact']));
      } finally {
        forgetRefusedSessions();
      }

      expect(postedOf(deps, 'dataops:error')[0]?.payload).toMatchObject({
        code: 'UNKNOWN',
        orgId: 'org-1',
        sessionEnded: true,
        message:
          'INVALID_SESSION_ID: Session expired or invalid — the backup keeps the 1000 record(s) ' +
          'read before it stopped, listed as partial: Contact 1000 of 1234 (the read failed). ' +
          'The session with "DEV" expired while it was used. Reconnect it.',
      });
    });

    it('keeps the objects read whole before the one it failed on', async () => {
      const { handler, config } = createHarness();
      // Contact reads in one page; the first page of the next object fails.
      pagedOrg(contactsOf(300), { failPage: 2 });

      await handler.handle(backupMsg('bk-second', ['Contact', 'Lead']));

      expect(config.get('backup:bk-second')).toMatchObject({
        status: 'failed',
        totalRecords: 300,
        objects: [
          { objectApiName: 'Contact', recordCount: 300, truncated: false },
          { objectApiName: 'Lead', recordCount: 0, truncated: true, stoppedAt: 'failure' },
        ],
      });
    });

    it('lists every object it never reached, holding none of it, and says the backup is partial', async () => {
      const { handler, deps, config } = createHarness();
      // Contact reads in one page; the first page of Lead fails; Account is never read.
      pagedOrg(contactsOf(300), { failPage: 2 });

      await handler.handle(backupMsg('bk-short', ['Contact', 'Lead', 'Account']));

      // Account was in no list: the Backup and Restore tabs, and a restore's
      // warning, named nothing of what the backup never read.
      expect(config.get('backup:bk-short')).toMatchObject({
        status: 'failed',
        partial: true,
        totalRecords: 300,
        objects: [
          { objectApiName: 'Contact', recordCount: 300, truncated: false },
          { objectApiName: 'Lead', recordCount: 0, truncated: true, stoppedAt: 'failure' },
          { objectApiName: 'Account', recordCount: 0, truncated: true, stoppedAt: 'not_reached' },
        ],
      });
      const [error] = postedOf(deps, 'dataops:error');
      expect(String(error?.payload.message)).toContain(
        'listed as partial: Lead 0 (the read failed), Account none (the backup stopped before it).',
      );

      await handler.handle(
        inboundRequest({
          id: 'list-short',
          type: 'backup:list',
          timestamp: Date.now(),
          payload: { orgId: 'org-1' },
        } as BaseMessage),
      );
      expect(postedOf(deps, 'backup:list:result')[0]?.payload).toMatchObject({
        backups: [
          {
            status: 'failed',
            partial: true,
            objectResults: [
              { objectApiName: 'Contact' },
              { objectApiName: 'Lead', stoppedAt: 'failure' },
              { objectApiName: 'Account', recordCount: 0, stoppedAt: 'not_reached' },
            ],
          },
        ],
      });
    });

    it('keeps nothing when the read fails before a row is written', async () => {
      const { handler, config, files } = createHarness();
      pagedOrg(contactsOf(10), { failPage: 1 });

      await handler.handle(backupMsg('bk-none'));

      expect(config.get('backup:bk-none')).toBeUndefined();
      expect(files.files.size).toBe(0);
    });

    it('removes what the pages before wrote when a cancel comes between two pages', async () => {
      const { handler, deps, config, files } = createHarness();
      pagedOrg(contactsOf(1_234), {
        onPage: (page) => {
          if (page === 2) deps.infraServices?.backgroundRegistry?.abort('bk-cancel');
        },
      });

      await handler.handle(backupMsg('bk-cancel'));

      expect(files.appended).toHaveLength(2);
      expect(files.files.size).toBe(0);
      expect(config.get('backup:bk-cancel')).toBeUndefined();
      expect(String(postedOf(deps, 'dataops:error')[0]?.payload.message)).toContain(
        'Backup was cancelled before it finished. Nothing was saved',
      );
    });

    it('keeps nothing when the disk does not take a page whole', async () => {
      const { handler, deps, config, files } = createHarness();
      pagedOrg(contactsOf(1_234));
      let pages = 0;
      const append = files.store.append.bind(files.store);
      vi.spyOn(files.store, 'append').mockImplementation(async (...args) => {
        pages += 1;
        if (pages === 2) throw new Error('ENOSPC: no space left on device');
        await append(...args);
      });

      await handler.handle(backupMsg('bk-disk'));

      expect(config.get('backup:bk-disk')).toBeUndefined();
      expect(files.files.size).toBe(0);
      expect(String(postedOf(deps, 'dataops:error')[0]?.payload.message)).toBe(
        'The backup could not be written to disk: ENOSPC: no space left on device',
      );
    });
  });

  describe('who the backup reads the org as', () => {
    /** The backups of org-1, as the Backups tab lists them. */
    async function listed(harness: Harness): Promise<Array<Record<string, unknown>>> {
      await harness.handler.handle(
        inboundRequest({
          id: `list-${Date.now()}`,
          type: 'backup:list',
          timestamp: Date.now(),
          payload: { orgId: 'org-1' },
        } as BaseMessage),
      );
      const [result] = postedOf(harness.deps, 'backup:list:result').slice(-1);
      return (result?.payload.backups ?? []) as Array<Record<string, unknown>>;
    }

    /** What the handler logged, line by line. */
    const logged = (deps: HandlerDeps): string[] =>
      vi.mocked(deps.log).mock.calls.map(([line]) => String(line));

    /** The statements that asked the org for its user's View All Data. */
    const permissionReads = (query: ReturnType<typeof vi.fn>): number =>
      query.mock.calls.filter(([soql]) => String(soql).includes('UserPermissionAccess')).length;

    it('keeps with the backup, lists and answers that the org was read as a user without View All Data, and takes it all the same', async () => {
      const harness = createHarness();
      const { handler, deps, config, files } = harness;
      pagedOrg(contactsOf(3), { viewAllData: false });

      await handler.handle(backupMsg('bk-bounded'));

      expect(files.recordsIn('bk-bounded', 'Contact')).toEqual(contactsOf(3));
      expect(postedOf(deps, 'dataops:error')).toEqual([]);
      expect(config.get('backup:bk-bounded')).toMatchObject({
        totalRecords: 3,
        readAs: { viewAllData: false },
      });
      expect(postedOf(deps, 'dataops:backup:response')[0]?.payload).toMatchObject({
        status: 'completed',
        readAs: { viewAllData: false },
      });
      expect(logged(deps)).toContain(
        '[INFO] backup bk-bounded: the user SandForge reads org-1 as has no View All Data: what ' +
          'that user cannot see is neither counted nor copied',
      );
      expect(await listed(harness)).toEqual([
        expect.objectContaining({ operationId: 'bk-bounded', readAs: { viewAllData: false } }),
      ]);
    });

    it('keeps that a user with View All Data read it whole, and says nothing of it', async () => {
      const harness = createHarness();
      pagedOrg(contactsOf(3));

      await harness.handler.handle(backupMsg('bk-whole'));

      expect(harness.config.get('backup:bk-whole')).toMatchObject({
        readAs: { viewAllData: true },
      });
      expect(logged(harness.deps).filter((line) => line.includes('View All Data'))).toEqual([]);
      expect(await listed(harness)).toEqual([
        expect.objectContaining({ operationId: 'bk-whole', readAs: { viewAllData: true } }),
      ]);
    });

    it('says the permissions were not read when the org refuses the statement, and takes the backup all the same', async () => {
      const { handler, deps, config, files } = createHarness();
      pagedOrg(contactsOf(3), { viewAllData: 'refused' });

      await handler.handle(backupMsg('bk-unread'));

      const unread = "INVALID_TYPE: sObject type 'UserPermissionAccess' is not supported.";
      expect(files.recordsIn('bk-unread', 'Contact')).toEqual(contactsOf(3));
      expect(postedOf(deps, 'dataops:error')).toEqual([]);
      expect(config.get('backup:bk-unread')).toMatchObject({ readAs: { unread } });
      expect(postedOf(deps, 'dataops:backup:response')[0]?.payload).toMatchObject({
        status: 'completed',
        readAs: { unread },
      });
      expect(logged(deps)).toContain(
        '[INFO] backup bk-unread: permissions not read: whether the user SandForge reads org-1 ' +
          `as has View All Data is not known (${unread}); without it, what that user cannot see ` +
          'is neither counted nor copied',
      );
    });

    it('reads it once, as the backup holds its rows, and not for a backup cancelled before', async () => {
      const { handler } = createHarness();
      const { query } = pagedOrg(contactsOf(3), { viewAllData: false });

      await handler.handle(backupMsg('bk-two', ['Contact', 'Lead']));

      expect(permissionReads(query)).toBe(1);
      expect(query.mock.calls.at(-2)?.[0]).toBe('SELECT Id FROM Organization');
      expect(query.mock.calls.at(-1)?.[0]).toBe(
        'SELECT PermissionsViewAllData FROM UserPermissionAccess',
      );

      // Stopped as its first object is read: nothing is kept, and nothing more is asked.
      const cancelled = createHarness();
      const registry = cancelled.deps.infraServices?.backgroundRegistry;
      const stopped = pagedOrg(contactsOf(3), {
        viewAllData: false,
        onPage: () => registry?.abort('bk-stopped'),
      });
      await cancelled.handler.handle(backupMsg('bk-stopped', ['Contact', 'Lead']));
      expect(cancelled.config.get('backup:bk-stopped')).toBeUndefined();
      expect(permissionReads(stopped.query)).toBe(0);
    });

    it('keeps the mark with a backup whose read failed part-way', async () => {
      const { handler, config } = createHarness();
      pagedOrg(contactsOf(1_234), { failPage: 3, viewAllData: false });

      await handler.handle(backupMsg('bk-fail-bounded'));

      expect(config.get('backup:bk-fail-bounded')).toMatchObject({
        status: 'failed',
        readAs: { viewAllData: false },
      });
    });

    it('asks nothing of a backup a cancel stops as its last object is read, and keeps nothing', async () => {
      const { handler, deps, config } = createHarness();
      const registry = deps.infraServices?.backgroundRegistry;
      // One object, read in one page: the cancel lands after its last page.
      const { query } = pagedOrg(contactsOf(3), {
        viewAllData: false,
        onPage: () => registry?.abort('bk-last'),
      });

      await handler.handle(backupMsg('bk-last'));

      expect(config.get('backup:bk-last')).toBeUndefined();
      expect(permissionReads(query)).toBe(0);
      expect(logged(deps).filter((line) => line.includes('View All Data'))).toEqual([]);
    });

    it('asks once and says it once when the save fails and the rows read are kept again', async () => {
      const { handler, deps, config } = createHarness();
      const { query } = pagedOrg(contactsOf(3), { viewAllData: false });
      const set = config.set.bind(config);
      vi.spyOn(config, 'set').mockImplementation((key, value, category) => {
        if (key === 'backup:bk-meta') throw new Error('EACCES: the store refused it');
        set(key, value, category);
      });

      await handler.handle(backupMsg('bk-meta'));

      expect(postedOf(deps, 'dataops:error')).toHaveLength(1);
      expect(permissionReads(query)).toBe(1);
      expect(logged(deps).filter((line) => line.includes('has no View All Data'))).toHaveLength(1);
    });

    it("reads it for a pipeline's Backup step, and not for a checkpoint's snapshot, whose guard refuses a user without it", async () => {
      const { handler, config } = createHarness();
      const { query } = pagedOrg(contactsOf(3), { viewAllData: false });

      const step = await handler.backupForPipeline({
        operationId: 'bk-step',
        orgId: 'org-1',
        objects: ['Contact'],
      });
      expect(step.readAs).toEqual({ viewAllData: false });
      expect(config.get('backup:bk-step')).toMatchObject({ readAs: { viewAllData: false } });
      expect(permissionReads(query)).toBe(1);

      await handler.backupForPipeline({
        operationId: 'bk-checkpoint',
        orgId: 'org-1',
        objects: ['Contact'],
        origin: 'checkpoint',
      });
      expect(permissionReads(query)).toBe(1);
      expect(config.get('backup:bk-checkpoint')).not.toHaveProperty('readAs');
    });
  });

  describe('the files of a backup that never saved its metadata', () => {
    const DAY = 24 * 60 * 60_000;

    /** A backup's metadata, as `takeBackup` writes it, for a backup holding Contact. */
    function listed(config: ConfigStore, operationId: string): void {
      config.set(
        `backup:${operationId}`,
        {
          operationId,
          orgId: 'org-1',
          objects: [{ objectApiName: 'Contact', recordCount: 1, truncated: false }],
          totalRecords: 1,
          timestamp: new Date(Date.now() - 60 * 60_000).toISOString(),
        },
        'backups',
      );
    }

    /** What the store keeps of a backup it began: the note a crashed window left. */
    function begun(config: ConfigStore, operationId: string): void {
      const twoDaysAgo = new Date(Date.now() - 2 * DAY).toISOString();
      config.set(`backupUnlisted:${operationId}`, twoDaysAgo, 'backupUnlisted');
    }

    it('leaves a backup another list over the same folder names, however old', async () => {
      // Two VS Code profiles: one folder of files, a list each. A window of
      // the second erased the backups of the first a day after they were taken.
      const first = createHarness({ withStore: false });
      pagedOrg(contactsOf(3));
      first.handler.setBackupRecordStore(first.files.store);
      await first.handler.handle(backupMsg('bk-first-profile'));
      first.files.age('bk-first-profile__Contact.ndjson', 20 * DAY);

      const second = createHarness({ withStore: false });
      second.handler.setBackupRecordStore(first.files.store);
      await second.handler.swept();

      expect(first.config.get('backup:bk-first-profile')).toBeDefined();
      expect(first.files.names()).toEqual(['bk-first-profile__Contact.ndjson']);
    });

    it('notes a backup before its first file, and no longer once it is listed', async () => {
      const { handler, config } = createHarness();
      const { queryMore } = pagedOrg(contactsOf(1_234));
      const nextPage = queryMore.getMockImplementation();
      let notedAsItReads = false;
      queryMore.mockImplementation(async (url, options) => {
        notedAsItReads ||= config.has('backupUnlisted:bk-noted');
        return nextPage!(url, options);
      });

      await handler.handle(backupMsg('bk-noted'));

      expect(notedAsItReads).toBe(true);
      expect(config.has('backup:bk-noted')).toBe(true);
      expect(config.has('backupUnlisted:bk-noted')).toBe(false);
    });

    it('removes those no window has written to for a day, and keeps every backup listed', async () => {
      // A window that crashed in the middle of a backup left its pages: no
      // listing showed them, no restore read them, and no retention removed them.
      const { handler, deps, config, files } = createHarness();
      await files.store.begin('wv-crashed', 'Contact');
      await files.store.append('wv-crashed', 'Contact', contactsOf(500));
      await files.store.begin('wv-listed', 'Contact');
      await files.store.begin('wv-elsewhere', 'Contact');
      listed(config, 'wv-listed');
      for (const id of ['wv-crashed', 'wv-listed', 'wv-elsewhere']) begun(config, id);
      files.age('wv-crashed__Contact.ndjson', 2 * DAY);
      files.age('wv-listed__Contact.ndjson', 30 * DAY);
      // Another window's backup, with a page an hour ago: its metadata comes when it ends.
      files.age('wv-elsewhere__Contact.ndjson', DAY / 24);

      await handler.sweepBackupFiles();

      expect(files.names()).toEqual(['wv-elsewhere__Contact.ndjson', 'wv-listed__Contact.ndjson']);
      expect(deps.log).toHaveBeenCalledWith(
        '[INFO] Deleted 1 backup file(s) whose backup never saved its metadata: ' +
          'wv-crashed__Contact.ndjson',
      );
      // Only the one that may still be read is looked for again.
      expect(config.getKeysByPrefix('backupUnlisted:')).toEqual(['backupUnlisted:wv-elsewhere']);
    });

    it('keeps the files of a backup this window is taking, however old they look', async () => {
      const { handler, config, files } = createHarness();
      const { queryMore } = pagedOrg(contactsOf(1_234));
      const nextPage = queryMore.getMockImplementation();
      let swept = false;
      // Between the first page and the second: the backup has a file and no metadata.
      queryMore.mockImplementation(async (url, options) => {
        if (!swept) {
          swept = true;
          await handler.sweepBackupFiles(Date.now() + 30 * DAY);
        }
        return nextPage!(url, options);
      });

      await handler.handle(backupMsg('bk-live'));

      expect(swept).toBe(true);
      expect(files.recordsIn('bk-live', 'Contact')).toEqual(contactsOf(1_234));
      expect(config.get('backup:bk-live')).toMatchObject({ totalRecords: 1_234 });
    });

    /** Delete a backup as the Backups tab does. */
    const deleteMsg = (operationId: string): InboundRequest =>
      inboundRequest({
        id: 'wv-delete',
        type: 'backup:delete',
        timestamp: Date.now(),
        payload: { orgId: 'org-1', operationIds: [operationId] },
      } as BaseMessage);

    it('notes a deleted backup whose file could not be removed, and sweeps it later', async () => {
      const { handler, config, files } = createHarness();
      pagedOrg(contactsOf(3));
      await handler.handle(backupMsg('bk-held-open'));
      files.refuseRemoval(true);

      await handler.handle(deleteMsg('bk-held-open'));

      expect(config.has('backup:bk-held-open')).toBe(false);
      expect(files.names()).toEqual(['bk-held-open__Contact.ndjson']);
      files.refuseRemoval(false);
      await handler.sweepBackupFiles(Date.now() + 2 * DAY);
      expect(files.names()).toEqual([]);
      expect(config.getKeysByPrefix('backupUnlisted:')).toEqual([]);
    });

    it('notes nothing of a deleted backup whose files all went, nor of one kept in the list itself', async () => {
      const { handler, config, files } = createHarness();
      pagedOrg(contactsOf(3));
      await handler.handle(backupMsg('bk-gone'));
      listed(config, 'bk-oldest');
      config.set('backup:bk-oldest:Contact', contactsOf(1), 'backups');
      const set = vi.spyOn(config, 'set');

      await handler.handle(deleteMsg('bk-gone'));
      await handler.handle(deleteMsg('bk-oldest'));

      expect(files.names()).toEqual([]);
      expect(config.getKeysByPrefix('backup:')).toEqual([]);
      expect(set).not.toHaveBeenCalled();
    });

    it('answers a backup taken and listed when the store refuses to forget it was under way', async () => {
      const { handler, deps, config } = createHarness();
      pagedOrg(contactsOf(3));
      const remove = config.delete.bind(config);
      vi.spyOn(config, 'delete').mockImplementation((key) => {
        if (key.startsWith('backupUnlisted:')) throw new Error('ENOSPC: no space left on device');
        return remove(key);
      });

      await handler.handle(backupMsg('bk-full-disk'));

      expect(postedOf(deps, 'dataops:backup:response')).toHaveLength(1);
      expect(config.has('backup:bk-full-disk')).toBe(true);
    });

    it('sweeps after a backup’s retention', async () => {
      const { handler, config, files } = createHarness();
      await handler.swept();
      begun(config, 'wv-crashed');
      await files.store.begin('wv-crashed', 'Contact');
      files.age('wv-crashed__Contact.ndjson', 2 * DAY);
      pagedOrg(contactsOf(3));

      await handler.handle(backupMsg('bk-next'));

      await vi.waitFor(() => expect(files.names()).toEqual(['bk-next__Contact.ndjson']));
    });

    it('sweeps as the store is given, when the extension starts', async () => {
      const { handler, config, files } = createHarness({ withStore: false });
      begun(config, 'wv-crashed');
      await files.store.begin('wv-crashed', 'Contact');
      files.age('wv-crashed__Contact.ndjson', 2 * DAY);

      handler.setBackupRecordStore(files.store);

      await vi.waitFor(() => expect(files.names()).toEqual([]));
    });
  });

  describe('deleting backups', () => {
    const DAY = 24 * 60 * 60_000;

    /** A backup of Contact, its metadata and its file, taken `ago` ms before now. */
    async function keep(
      harness: Harness,
      operationId: string,
      orgId = 'org-1',
      ago = 60 * 60_000,
    ): Promise<void> {
      harness.config.set(
        `backup:${operationId}`,
        {
          operationId,
          orgId,
          objects: [{ objectApiName: 'Contact', recordCount: 2, truncated: false }],
          totalRecords: 2,
          timestamp: new Date(Date.now() - ago).toISOString(),
        },
        'backups',
      );
      await harness.files.store.begin(operationId, 'Contact');
      await harness.files.store.append(operationId, 'Contact', contactsOf(2));
    }

    const deleteMsg = (payload: Record<string, unknown>): InboundRequest =>
      inboundRequest({
        id: 'del-1',
        type: 'backup:delete',
        timestamp: Date.now(),
        payload,
      } as BaseMessage);

    it('deletes the backup named, its metadata and its records, and keeps the others', async () => {
      // A backup kept the records' values in clear, and nothing in the panel
      // deleted one: it stayed until ten newer ones of the org pushed it out.
      const harness = createHarness();
      await keep(harness, 'bk-old');
      await keep(harness, 'bk-new');

      await harness.handler.handle(deleteMsg({ orgId: 'org-1', operationIds: ['bk-old'] }));

      expect(harness.config.get('backup:bk-old')).toBeUndefined();
      expect(harness.config.get('backup:bk-new')).toBeDefined();
      expect(harness.files.names()).toEqual(['bk-new__Contact.ndjson']);
      expect(postedOf(harness.deps, 'backup:delete:result')).toEqual([
        expect.objectContaining({
          correlationId: 'del-1',
          payload: { orgId: 'org-1', deleted: ['bk-old'] },
        }),
      ]);
    });

    it('deletes every backup of the org when none is named, and none of another org', async () => {
      const harness = createHarness();
      await keep(harness, 'bk-1');
      await keep(harness, 'bk-2');
      await keep(harness, 'bk-other', 'org-2');

      await harness.handler.handle(deleteMsg({ orgId: 'org-1' }));

      expect(harness.files.names()).toEqual(['bk-other__Contact.ndjson']);
      expect(postedOf(harness.deps, 'backup:delete:result')[0].payload).toEqual({
        orgId: 'org-1',
        deleted: ['bk-1', 'bk-2'],
      });
      await harness.handler.handle(
        inboundRequest({
          id: 'list-1',
          type: 'backup:list',
          timestamp: Date.now(),
          payload: { orgId: 'org-1' },
        } as BaseMessage),
      );
      expect(postedOf(harness.deps, 'backup:list:result')[0].payload).toEqual({ backups: [] });
    });

    it('refuses while a backup of the org is running, which writes the files it would delete', async () => {
      const harness = createHarness();
      await keep(harness, 'bk-kept');
      pagedOrg(contactsOf(1_234), {
        onPage: (page) => {
          if (page === 2) void harness.handler.handle(deleteMsg({ orgId: 'org-1' }));
        },
      });

      await harness.handler.handle(backupMsg('bk-running'));

      expect(postedOf(harness.deps, 'dataops:error')).toEqual([
        expect.objectContaining({
          correlationId: 'del-1',
          payload: expect.objectContaining({ code: 'BACKUP_BUSY' }),
        }),
      ]);
      expect(harness.config.get('backup:bk-kept')).toBeDefined();
      expect(harness.files.recordsIn('bk-running', 'Contact')).toHaveLength(1_234);
    });

    it(`removes, as SandForge starts, the backups taken more than sandforge.backup.maxAgeDays ago`, async () => {
      const harness = createHarness({ withStore: false });
      // The retention has been in force on this machine for a year.
      harness.config.set('backupRetention:since', new Date(Date.now() - 500 * DAY).toISOString());
      await keep(harness, 'bk-ancient', 'org-1', 31 * DAY);
      await keep(harness, 'bk-recent', 'org-1', 29 * DAY);
      await keep(harness, 'bk-gone-org', 'org-9', 400 * DAY);

      harness.handler.setBackupRecordStore(harness.files.store);

      await vi.waitFor(() => expect(harness.files.names()).toEqual(['bk-recent__Contact.ndjson']));
      expect(harness.config.get('backup:bk-ancient')).toBeUndefined();
      expect(harness.config.get('backup:bk-gone-org')).toBeUndefined();
      expect(harness.config.get('backup:bk-recent')).toBeDefined();
    });

    it('keeps, on the first start with the retention, the backups taken before it, however old, and takes only later ones once they age', async () => {
      const harness = createHarness({ withStore: false });
      await keep(harness, 'bk-before-upgrade', 'org-1', 400 * DAY);
      const began = Date.now();

      harness.handler.setBackupRecordStore(harness.files.store);
      await harness.handler.sweepBackupFiles();

      // Kept, and the retention now dates itself from this first start.
      expect(harness.config.get('backup:bk-before-upgrade')).toBeDefined();
      expect(harness.files.names()).toEqual(['bk-before-upgrade__Contact.ndjson']);
      const since = Date.parse(harness.config.get<string>('backupRetention:since') ?? '');
      expect(since).toBeGreaterThanOrEqual(began);

      // A backup taken after it, once past its age, goes.
      harness.config.set('backupRetention:since', new Date(Date.now() - 60 * DAY).toISOString());
      await keep(harness, 'bk-after-upgrade', 'org-1', 31 * DAY);
      await harness.handler.sweepBackupFiles();
      expect(harness.config.get('backup:bk-after-upgrade')).toBeUndefined();
      expect(harness.config.get('backup:bk-before-upgrade')).toBeDefined();
    });

    it('keeps every backup, however old, when sandforge.backup.maxAgeDays is 0', async () => {
      const harness = createHarness({ maxAgeDays: 0 });
      await keep(harness, 'bk-ancient', 'org-1', 400 * DAY);

      await harness.handler.sweepBackupFiles();

      expect(harness.config.get('backup:bk-ancient')).toBeDefined();
      expect(harness.files.names()).toEqual(['bk-ancient__Contact.ndjson']);
    });

    it('leaves the snapshot a masking that stopped reads to go on, and takes it once that one is given up', async () => {
      const harness = createHarness();
      harness.config.set('backupRetention:since', new Date(Date.now() - 500 * DAY).toISOString());
      const takenAt = new Date(Date.now() - 31 * DAY).toISOString();
      const snapshot = stoppedMasking(harness.config, { orgId: 'org-1', id: 'mask-1', takenAt });

      await harness.handler.sweepBackupFiles();

      expect(harness.config.get(`backup:${snapshot}`)).toBeDefined();
      expect(harness.handler.waiting.saidOn('org-1')).toMatchObject([{ resume: {} }]);

      await harness.handler.handle(
        inboundRequest({
          id: 'give-up',
          type: 'dataops:anonymize',
          timestamp: Date.now(),
          payload: {
            orgId: 'org-1',
            templateId: 'tpl-gdpr-standard',
            abandon: true,
            abandonRun: 'mask-1',
          },
        } as BaseMessage),
      );
      await harness.handler.sweepBackupFiles();

      expect(harness.config.get(`backup:${snapshot}`)).toBeUndefined();
    });

    it('names the Sync run whose backup it removes, in the log and to whoever listens', async () => {
      const harness = createHarness({ withStore: false });
      harness.config.set('backupRetention:since', new Date(Date.now() - 500 * DAY).toISOString());
      await keep(harness, 'sync-before-run-7', 'org-1', 31 * DAY);
      harness.config.set('backup:sync-before-run-7', {
        ...harness.config.get<Record<string, unknown>>('backup:sync-before-run-7'),
        origin: 'sync',
        runId: 'run-7',
      });
      await keep(harness, 'bk-old', 'org-1', 31 * DAY);
      const heard: unknown[] = [];
      harness.handler.setExpiryListener((expired) => heard.push(expired));

      harness.handler.setBackupRecordStore(harness.files.store);
      await harness.handler.swept();

      expect(heard).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            operationId: 'sync-before-run-7',
            days: 30,
            syncRunId: 'run-7',
          }),
          expect.objectContaining({ operationId: 'bk-old', days: 30 }),
        ]),
      );
      expect(
        heard.find((e) => (e as { operationId: string }).operationId === 'bk-old'),
      ).not.toHaveProperty('syncRunId');
      expect(vi.mocked(harness.deps.log).mock.calls.map(([line]) => line)).toContain(
        '[INFO] Deleted backup backup:sync-before-run-7: taken more than 30 day(s) ago — the ' +
          'values the Sync run run-7 wrote over, which the removal of that run no longer puts ' +
          'back',
      );
    });

    it('goes by the age the setting gives', async () => {
      const harness = createHarness({ maxAgeDays: 7 });
      harness.config.set('backupRetention:since', new Date(Date.now() - 60 * DAY).toISOString());
      await keep(harness, 'bk-week-old', 'org-1', 8 * DAY);
      await keep(harness, 'bk-fresh', 'org-1', DAY);

      await harness.handler.sweepBackupFiles();

      expect(harness.files.names()).toEqual(['bk-fresh__Contact.ndjson']);
    });
  });

  describe('a restore', () => {
    /** A connection a restore writes through: the recycle bin, the upsert, and a Sync run's update. */
    function restoringOrg(deletedIds: string[] = []) {
      const order: string[] = [];
      const upsert = vi.fn(async (batch: Array<Record<string, unknown>>) => {
        order.push(`upsert ${batch.length}`);
        return batch.map((r) => ({ success: true, id: r.Id }));
      });
      const query = vi.fn(async (soql: string) => {
        if (soql.includes('IsDeleted = true')) {
          const asked = /Id IN \(([^)]*)\)/.exec(soql)?.[1] ?? '';
          order.push(`bin ${asked.split(',').length}`);
          return {
            records: deletedIds.filter((id) => asked.includes(`'${id}'`)).map((Id) => ({ Id })),
            done: true,
          };
        }
        return { records: [], done: true };
      });
      const undelete = vi.fn(async (ids: string[]) => {
        order.push(`undelete ${ids.length}`);
        return ids.map((id) => ({ id, success: true }));
      });
      vi.mocked(getJsforceConnection).mockResolvedValue({
        query,
        describe: vi.fn().mockResolvedValue(contactDescribe),
        sobject: vi.fn(() => ({ upsert, update: upsert })),
        soap: { undelete },
      } as never);
      return { order, upsert };
    }

    /** A backup's metadata, as `takeBackup` writes it. */
    function keepMeta(
      config: ConfigStore,
      operationId: string,
      objects: Array<Record<string, unknown>>,
      extra: Record<string, unknown> = {},
    ): void {
      config.set(
        `backup:${operationId}`,
        {
          operationId,
          orgId: 'org-1',
          objects,
          totalRecords: objects.reduce((sum, o) => sum + Number(o.recordCount), 0),
          timestamp: new Date(Date.now() - 60 * 60_000).toISOString(),
          ...extra,
        },
        'backups',
      );
    }

    it('restores a backup kept one record to a line, two hundred at a time, after the recycle bin', async () => {
      const { handler, deps, config, files } = createHarness();
      await files.store.begin('bk-lines', 'Contact');
      await files.store.append('bk-lines', 'Contact', contactsOf(450));
      keepMeta(config, 'bk-lines', [
        { objectApiName: 'Contact', recordCount: 450, orgCount: 450, truncated: false },
      ]);
      const { order, upsert } = restoringOrg(['003-7']);

      await handler.handle(rollbackMsg('bk-lines'));

      // Every deleted record is brought back before any is written over.
      expect(order).toEqual([
        'bin 200',
        'bin 200',
        'bin 50',
        'undelete 1',
        'upsert 200',
        'upsert 200',
        'upsert 50',
      ]);
      expect(upsert.mock.calls.flatMap(([batch]) => batch)).toEqual(contactsOf(450));
      expect(postedOf(deps, 'dataops:rollback:response')[0]?.payload).toMatchObject({
        status: 'success',
        message:
          'Rollback completed: 450 records restored, 1 record brought back from the recycle bin, ' +
          '1 of them written over',
        totalRestored: 450,
        totalBroughtBack: 1,
      });
      // The one that came back is said, and nothing warned of.
      expect(postedOf(deps, 'notification').map(({ payload }) => payload)).toMatchObject([
        { level: 'success', code: 'RECORDS_BROUGHT_BACK', params: { records: 1 } },
      ]);
    });

    it('notes what it brings back from the recycle bin for the storage gates of its org, as it brings it back', async () => {
      // Back from the bin, a record takes data storage again: the restore's
      // entry counts what it wrote over, and a gate of the org started while
      // it wrote, or minutes after, read room the records had taken back.
      const ORG_ID = '00D000000000002AAA';
      const bytesOf = (_object: string, rows: number): number => rows * 2 * 1024;
      const { handler, config, files } = createHarness();
      await files.store.begin('bk-bin', 'Contact');
      await files.store.append('bk-bin', 'Contact', contactsOf(450));
      keepMeta(
        config,
        'bk-bin',
        [{ objectApiName: 'Contact', recordCount: 450, orgCount: 450, truncated: false }],
        { orgId: ORG_ID },
      );
      const { upsert } = restoringOrg(['003-7', '003-9']);
      let whileWriting: ReturnType<typeof uncountedWritesOf>;
      const answer = upsert.getMockImplementation();
      upsert.mockImplementation(async (batch: Array<Record<string, unknown>>) => {
        whileWriting ??= uncountedWritesOf(ORG_ID, 100, bytesOf);
        return answer ? answer(batch) : [];
      });

      await handler.handle(
        inboundRequest({
          id: 'rb-bk-bin',
          type: 'dataops:rollback',
          timestamp: Date.now(),
          payload: { orgId: ORG_ID, operationId: 'bk-bin' },
        } as BaseMessage),
      );

      const brought = { mb: (2 * 2) / 1024, runs: 1, minutes: 1 };
      expect(whileWriting).toEqual(brought);
      // What it wrote over takes nothing more: the two records alone.
      expect(uncountedWritesOf(ORG_ID, 100, bytesOf)).toEqual(brought);
    });

    it('restores a backup file written as one array, as backups were before', async () => {
      const { handler, deps, config, files } = createHarness();
      files.files.set(
        path.join('/storage', 'backups', 'bk-array__Contact.json'),
        JSON.stringify(contactsOf(3)),
      );
      keepMeta(config, 'bk-array', [{ objectApiName: 'Contact', recordCount: 3 }]);
      const { upsert } = restoringOrg();

      await handler.handle(rollbackMsg('bk-array'));

      expect(upsert.mock.calls.flatMap(([batch]) => batch)).toEqual(contactsOf(3));
      expect(postedOf(deps, 'dataops:rollback:response')[0]?.payload).toMatchObject({
        status: 'success',
        totalRestored: 3,
      });
    });

    it('puts back the objects a backup still has the records of, those of another gone', async () => {
      const { handler, deps, config, files } = createHarness();
      await files.store.begin('bk-rest', 'Contact');
      await files.store.append('bk-rest', 'Contact', contactsOf(3));
      keepMeta(config, 'bk-rest', [
        { objectApiName: 'Account', recordCount: 5 },
        { objectApiName: 'Contact', recordCount: 3 },
      ]);
      const { upsert } = restoringOrg();

      await handler.handle(rollbackMsg('bk-rest'));

      expect(upsert.mock.calls.flatMap(([batch]) => batch)).toEqual(contactsOf(3));
      expect(postedOf(deps, 'dataops:rollback:response')[0]?.payload).toMatchObject({
        totalRestored: 3,
      });
    });

    it('is refused before anything is asked when none of its records is on this host, and says which window puts them back', async () => {
      // It asked its question, read the org, wrote nothing and said "completed".
      const { handler, deps, config, files } = createHarness();
      keepMeta(config, 'bk-gone', [{ objectApiName: 'Contact', recordCount: 3 }]);
      const { upsert, order } = restoringOrg();

      await handler.handle(rollbackMsg('bk-gone'));

      const [refused] = postedOf(deps, 'dataops:error');
      expect(refused?.payload).toMatchObject({ code: 'BACKUP_RECORDS_GONE' });
      expect(JSON.stringify(refused?.payload)).toContain('from a window on that host');
      expect(postedOf(deps, 'dataops:rollback:response')).toEqual([]);
      expect(upsert).not.toHaveBeenCalled();
      expect(order).toEqual([]);

      // Its file here, as in a window on that host, it goes.
      await files.store.begin('bk-gone', 'Contact');
      await files.store.append('bk-gone', 'Contact', contactsOf(3));
      await handler.handle({ ...rollbackMsg('bk-gone'), id: 'rb-again' } as InboundRequest);
      expect(postedOf(deps, 'dataops:rollback:response')[0]?.payload).toMatchObject({
        totalRestored: 3,
      });
    });

    it('is told from the list: the objects whose records are not here, of a backup and of a set', async () => {
      const { handler, deps, config, files } = createHarness();
      await files.store.begin('bk-part', 'Contact');
      await files.store.begin('bk-whole', 'Contact');
      const both = [
        { objectApiName: 'Account', recordCount: 5 },
        { objectApiName: 'Contact', recordCount: 3 },
      ];
      keepMeta(config, 'bk-part', both);
      keepMeta(config, 'bk-gone', both);
      keepMeta(config, 'bk-whole', [both[1]!]);
      const listed = async (): Promise<Array<Record<string, unknown>>> => {
        await handler.handle(
          inboundRequest({
            id: `list-${Math.random()}`,
            type: 'backup:list',
            timestamp: Date.now(),
            payload: { orgId: 'org-1' },
          } as BaseMessage),
        );
        return postedOf(deps, 'backup:list:result').at(-1)?.payload.backups as Array<
          Record<string, unknown>
        >;
      };
      const of = (all: Array<Record<string, unknown>>, id: string) =>
        all.find((b) => b.operationId === id);

      const all = await listed();
      expect(of(all, 'bk-whole')).not.toHaveProperty('recordsNotHere');
      expect(of(all, 'bk-part')).toMatchObject({ recordsNotHere: ['Account'] });
      expect(of(all, 'bk-part')).not.toHaveProperty('nothingHere');
      expect(of(all, 'bk-gone')).toMatchObject({
        recordsNotHere: ['Account', 'Contact'],
        nothingHere: true,
      });

      // The folder not read says nothing of any: not known is not gone.
      vi.spyOn(files.store, 'names').mockResolvedValue(undefined);
      expect(of(await listed(), 'bk-gone')).not.toHaveProperty('recordsNotHere');
    });

    it('still reads backups written before the file store existed', async () => {
      const { handler, deps, config } = createHarness();
      keepMeta(config, 'bk-old', [{ objectApiName: 'Contact', recordCount: 2 }]);
      config.set('backup:bk-old:Contact', contactsOf(2), 'backups');
      const { upsert } = restoringOrg();

      await handler.handle(rollbackMsg('bk-old'));

      expect(upsert.mock.calls.flatMap(([batch]) => batch)).toEqual(contactsOf(2));
      // No "nothing to restore" bail-out — the legacy records were found.
      expect(deps.log).not.toHaveBeenCalledWith(expect.stringContaining('No backup records'));
    });

    it('says a backup stopped at the cap restored only part of the object, and left the rest as it is', async () => {
      const { handler, deps, config, files } = createHarness();
      await files.store.begin('bk-part', 'Contact');
      await files.store.append('bk-part', 'Contact', contactsOf(700));
      keepMeta(
        config,
        'bk-part',
        [
          {
            objectApiName: 'Contact',
            recordCount: 700,
            orgCount: 1_234,
            truncated: true,
            stoppedAt: 'cap',
          },
        ],
        { partial: true, cap: 700 },
      );
      restoringOrg();

      await handler.handle(rollbackMsg('bk-part'));

      const message =
        "Rollback completed: 700 records restored. The backup held only part of the org's " +
        'records, and the rest were left as they are: Contact 700 of 1234 (stopped at the cap).';
      expect(postedOf(deps, 'dataops:rollback:response')[0]?.payload).toMatchObject({
        status: 'success',
        partial: true,
        message,
      });
      // The page reads the notification channel, not the response.
      expect(postedOf(deps, 'notification')[0]?.payload).toMatchObject({
        level: 'warning',
        message,
      });
    });

    it('restores a backup whose read failed part-way, the rows it kept, and says the rest were left as they are', async () => {
      // The Restore tab offers it now, as the command line always could.
      const { handler, deps, config, files } = createHarness();
      await files.store.begin('bk-failed', 'Contact');
      await files.store.append('bk-failed', 'Contact', contactsOf(450));
      keepMeta(
        config,
        'bk-failed',
        [
          {
            objectApiName: 'Contact',
            recordCount: 450,
            orgCount: 1_234,
            truncated: true,
            stoppedAt: 'failure',
          },
        ],
        { status: 'failed', partial: true },
      );
      const { upsert } = restoringOrg();

      await handler.handle(rollbackMsg('bk-failed'));

      expect(upsert.mock.calls.flatMap(([batch]) => batch)).toEqual(contactsOf(450));
      const message =
        "Rollback completed: 450 records restored. The backup held only part of the org's " +
        'records, and the rest were left as they are: Contact 450 of 1234 (the read failed).';
      expect(postedOf(deps, 'dataops:rollback:response')[0]?.payload).toMatchObject({
        status: 'success',
        partial: true,
        message,
      });
      expect(postedOf(deps, 'notification')[0]?.payload).toMatchObject({
        level: 'warning',
        message,
      });
    });

    it('names in its warning each object the backup never reached, which a restore leaves as it is', async () => {
      const { handler, deps, config, files } = createHarness();
      await files.store.begin('bk-short', 'Contact');
      await files.store.append('bk-short', 'Contact', contactsOf(300));
      keepMeta(
        config,
        'bk-short',
        [
          { objectApiName: 'Contact', recordCount: 300, orgCount: 300, truncated: false },
          { objectApiName: 'Account', recordCount: 0, truncated: true, stoppedAt: 'not_reached' },
        ],
        { status: 'failed', partial: true },
      );
      restoringOrg();

      await handler.handle(rollbackMsg('bk-short'));

      const message =
        "Rollback completed: 300 records restored. The backup held only part of the org's " +
        'records, and the rest were left as they are: Account none (the backup stopped before it).';
      expect(postedOf(deps, 'dataops:rollback:response')[0]?.payload).toMatchObject({
        partial: true,
        message,
      });
      expect(postedOf(deps, 'notification')[0]?.payload).toMatchObject({
        message,
        restoreEnded: {
          shortfall: [{ objectApiName: 'Account', held: 0, why: 'not_reached' }],
        },
      });
    });

    describe('the backup a Sync run kept of what it wrote over', () => {
      const C1 = '003000000000001AAA';
      const C2 = '003000000000002AAA';
      const BACKUP = 'sync-before-run-1';

      /**
       * Two contacts an update wrote over, the first by a second call, the
       * target having refused it in the one before: kept before each call, it
       * is in two lines, its second holding what someone had typed meanwhile,
       * which the run then wrote over.
       */
      async function keptByTheRun(harness: Harness): Promise<void> {
        await harness.files.store.begin(BACKUP, 'Contact');
        await harness.files.store.append(BACKUP, 'Contact', [
          { Id: C1, Name: 'Before the call refused' },
          { Id: C2, Name: 'Before 2' },
        ]);
        await harness.files.store.append(BACKUP, 'Contact', [{ Id: C1, Name: 'Before 1' }]);
        keepMeta(
          harness.config,
          BACKUP,
          [{ objectApiName: 'Contact', recordCount: 3, truncated: false }],
          { origin: 'sync', runId: 'run-1' },
        );
      }

      it('is listed as a Sync run’s', async () => {
        const harness = createHarness();
        await keptByTheRun(harness);

        await harness.handler.handle(
          inboundRequest({
            id: 'list-sync',
            type: 'backup:list',
            timestamp: Date.now(),
            payload: { orgId: 'org-1' },
          } as BaseMessage),
        );

        expect(postedOf(harness.deps, 'backup:list:result')[0]?.payload).toMatchObject({
          backups: [{ operationId: BACKUP, origin: 'sync' }],
        });
      });

      it('restores each record once, with its values from before the run, whatever lines held it', async () => {
        const harness = createHarness();
        await keptByTheRun(harness);
        const { upsert } = restoringOrg();

        await harness.handler.handle(rollbackMsg(BACKUP));

        expect(upsert.mock.calls.map(([batch]) => batch)).toEqual([
          [
            { Id: C1, Name: 'Before 1' },
            { Id: C2, Name: 'Before 2' },
          ],
        ]);
        const answer = postedOf(harness.deps, 'dataops:rollback:response')[0]?.payload;
        expect(answer).toMatchObject({
          status: 'success',
          message: 'Rollback completed: 2 records restored',
          totalRestored: 2,
        });
        // Its three lines were all read: none is said to be missing from disk.
        expect(String(answer?.message)).not.toContain('not found on disk');
      });

      it('leaves a DataOps backup’s lines as they come', async () => {
        const harness = createHarness();
        await keptByTheRun(harness);
        keepMeta(harness.config, BACKUP, [
          { objectApiName: 'Contact', recordCount: 3, truncated: false },
        ]);
        const { upsert } = restoringOrg();

        await harness.handler.handle(rollbackMsg(BACKUP));

        expect(upsert.mock.calls.flatMap(([batch]) => batch)).toHaveLength(3);
      });

      describe('held to when the run last wrote, as removing the run in Sync is', () => {
        const RUN_LAST_WRITE = '2026-10-20T10:00:00.000Z';
        const BEFORE = '2026-10-20T09:59:00.000+0000';
        const AFTER = '2026-10-20T11:30:00.000+0000';
        const RUN_USER = '005000000000001AAA';
        /** The user the restore writes as. */
        const RESTORING = '005000000000002AAA';
        const COLLEAGUE = '005000000000003AAA';

        /**
         * The org the run wrote to: each contact with the run's name and when
         * it was last modified, those deleted since in its recycle bin, and a
         * clock in step with this machine's.
         */
        function orgSinceTheRun(
          rows: Record<string, string>,
          deletedIds: string[] = [],
          users: Record<string, string> = {},
        ) {
          // What the org holds of each name, the restore's writes included:
          // a restore reads again what it wrote.
          const names = new Map(Object.keys(rows).map((id) => [id, 'Written by the run']));
          const upsert = vi.fn(async (batch: Array<Record<string, unknown>>) =>
            batch.map((r) => {
              names.set(String(r.Id), String(r.Name));
              return { success: true, id: r.Id };
            }),
          );
          /** What someone does in the org as the next update is on its way. */
          const meanwhile: Array<() => void> = [];
          const update = vi.fn(
            async (
              batch: Array<Record<string, unknown>>,
              options?: { headers?: Record<string, string> },
            ) => {
              meanwhile.shift()?.();
              const held = conditionSent(options);
              return batch.map((r) => {
                const id = String(r.Id);
                if (held && Date.parse(rows[id]) > held.unmodifiedSince) {
                  return { success: false, errors: [{ ...CHANGED_SINCE_REFUSAL, fields: [] }] };
                }
                names.set(id, String(r.Name));
                return { success: true, id };
              });
            },
          );
          const undelete = vi.fn(async (ids: string[]) => ids.map((id) => ({ id, success: true })));
          const query = vi.fn(async (soql: string) => {
            const asked = /Id IN \(([^)]*)\)/.exec(soql)?.[1] ?? '';
            const named = (id: string): boolean => asked.includes(`'${id}'`);
            if (soql.includes('IsDeleted = true')) {
              return { records: deletedIds.filter(named).map((Id) => ({ Id })), done: true };
            }
            const records = Object.entries(rows)
              .filter(([id]) => named(id))
              .map(([Id, LastModifiedDate]) => ({
                Id,
                Name: names.get(Id),
                LastModifiedDate,
                LastModifiedById: users[Id] ?? RUN_USER,
              }));
            return { records, totalSize: records.length, done: true };
          });
          vi.mocked(getJsforceConnection).mockResolvedValue({
            query,
            describe: vi.fn().mockResolvedValue(contactDescribe),
            identity: async () => ({ user_id: RESTORING }),
            sobject: vi.fn(() => ({ upsert, update })),
            soap: {
              undelete,
              getServerTimestamp: vi.fn(async () => ({ timestamp: new Date().toISOString() })),
            },
          } as never);
          return { upsert, update, undelete, meanwhile, names };
        }

        /** The run the backup is of, as the Sync runs kept on this machine hold it; none when `kept` is false. */
        function runsKeep(
          harness: Harness,
          kept = true,
          clock?: Array<{ at: string; ahead: number }>,
        ): void {
          harness.handler.setSyncRuns({
            get: async (runId: string) =>
              kept && runId === 'run-1'
                ? ({ runId, lastWriteAt: RUN_LAST_WRITE, created: [], clock } as never)
                : undefined,
          });
        }

        const answerOf = (harness: Harness) =>
          postedOf(harness.deps, 'dataops:rollback:response')[0]?.payload;

        it('leaves as it is a record changed since the run, and lists it, as the run’s removal does', async () => {
          const harness = createHarness();
          await keptByTheRun(harness);
          runsKeep(harness);
          const { upsert, update } = orgSinceTheRun({ [C1]: AFTER, [C2]: BEFORE });

          await harness.handler.handle(rollbackMsg(BACKUP));

          expect(update.mock.calls.map(([batch]) => batch)).toEqual([
            [{ Id: C2, Name: 'Before 2' }],
          ]);
          expect(upsert).not.toHaveBeenCalled();
          const answer = answerOf(harness);
          expect(answer).toMatchObject({
            status: 'partial',
            totalRestored: 1,
            keptChanged: { total: 1, objects: [{ objectApiName: 'Contact', count: 1 }] },
          });
          expect(answer?.keptChanged).not.toHaveProperty('runNotKept');
          expect(String(answer?.message)).toContain(
            '1 changed or deleted since the Sync run were left as they are unless the restore includes them',
          );
          // Partial, as its status says: "Rollback completed" read as everything put back.
          expect(String(answer?.message)).toMatch(/^Rollback partial: 1 records restored;/);
        });

        it('dates the run by the org’s clock as it stood then, not as it stands now', async () => {
          // This machine's clock ran three minutes late as the run wrote and
          // was set right since: what the run itself wrote read as changed
          // three minutes after it, and none of it was given back.
          const harness = createHarness();
          await keptByTheRun(harness);
          runsKeep(harness, true, [{ at: RUN_LAST_WRITE, ahead: 3 * 60_000 }]);
          const { update } = orgSinceTheRun({
            [C1]: '2026-10-20T10:03:00.000+0000',
            [C2]: AFTER,
          });

          await harness.handler.handle(rollbackMsg(BACKUP));

          expect(update.mock.calls.flatMap(([batch]) => batch)).toEqual([
            { Id: C1, Name: 'Before 1' },
          ]);
          expect(answerOf(harness)).toMatchObject({ keptChanged: { total: 1 } });
        });

        it('restores it too when the restore includes the records changed since the run', async () => {
          const harness = createHarness();
          await keptByTheRun(harness);
          runsKeep(harness);
          const { upsert } = orgSinceTheRun({ [C1]: AFTER, [C2]: BEFORE });

          await harness.handler.handle(
            inboundRequest({
              id: 'rb-include',
              type: 'dataops:rollback',
              timestamp: Date.now(),
              payload: { orgId: 'org-1', operationId: BACKUP, includeChanged: true },
            } as BaseMessage),
          );

          expect(upsert.mock.calls.flatMap(([batch]) => batch)).toEqual([
            { Id: C1, Name: 'Before 1' },
            { Id: C2, Name: 'Before 2' },
          ]);
          expect(answerOf(harness)).toMatchObject({ status: 'success', includeChanged: true });
          expect(answerOf(harness)).not.toHaveProperty('keptChanged');
        });

        it('leaves as a colleague made it, and lists, a record they change as its update is on its way', async () => {
          const harness = createHarness();
          await keptByTheRun(harness);
          runsKeep(harness);
          const rows = { [C1]: BEFORE, [C2]: BEFORE };
          const users: Record<string, string> = {};
          const { update, meanwhile, names } = orgSinceTheRun(rows, [], users);
          meanwhile.push(() => {
            rows[C1] = AFTER;
            users[C1] = COLLEAGUE;
            names.set(C1, 'Theirs');
          });

          await harness.handler.handle(rollbackMsg(BACKUP));

          expect([names.get(C1), names.get(C2)]).toEqual(['Theirs', 'Before 2']);
          expect(update).toHaveBeenCalledTimes(1);
          expect(answerOf(harness)).toMatchObject({
            status: 'partial',
            totalRestored: 1,
            totalFailed: 0,
            keptChanged: { total: 1, objects: [{ objectApiName: 'Contact', count: 1 }] },
          });
        });

        it('gives back a record its own writes had the org date anew, a roll-up say, its update sent again', async () => {
          const harness = createHarness();
          await keptByTheRun(harness);
          runsKeep(harness);
          const rows = { [C1]: BEFORE, [C2]: BEFORE };
          const users: Record<string, string> = {};
          const { update, meanwhile, names } = orgSinceTheRun(rows, [], users);
          meanwhile.push(() => {
            rows[C1] = AFTER;
            users[C1] = RESTORING;
          });

          await harness.handler.handle(rollbackMsg(BACKUP));

          expect([names.get(C1), names.get(C2)]).toEqual(['Before 1', 'Before 2']);
          expect(update.mock.calls.map(([batch]) => batch.map(({ Id }) => Id))).toEqual([
            [C1, C2],
            [C1],
          ]);
          expect(answerOf(harness)).toMatchObject({ status: 'success', totalRestored: 2 });
          expect(answerOf(harness)).not.toHaveProperty('keptChanged');
        });

        it('leaves in the recycle bin a record deleted since the run, rather than bring it back', async () => {
          const harness = createHarness();
          await keptByTheRun(harness);
          runsKeep(harness);
          const { update, undelete } = orgSinceTheRun({ [C1]: BEFORE }, [C2]);

          await harness.handler.handle(rollbackMsg(BACKUP));

          expect(undelete).not.toHaveBeenCalled();
          expect(update.mock.calls.flatMap(([batch]) => batch)).toEqual([
            { Id: C1, Name: 'Before 1' },
          ]);
          expect(answerOf(harness)).toMatchObject({ keptChanged: { total: 1 } });
        });

        it('reads every record as changed since a run no longer kept here, and says why', async () => {
          const harness = createHarness();
          await keptByTheRun(harness);
          runsKeep(harness, false);
          const { upsert, update } = orgSinceTheRun({ [C1]: BEFORE, [C2]: BEFORE });

          await harness.handler.handle(rollbackMsg(BACKUP));

          expect(upsert).not.toHaveBeenCalled();
          expect(update).not.toHaveBeenCalled();
          expect(answerOf(harness)).toMatchObject({
            keptChanged: { total: 2, runNotKept: true },
          });
          expect(String(answerOf(harness)?.message)).toContain('the run is no longer kept here');
        });

        it('holds a DataOps backup to nothing of the kind', async () => {
          const harness = createHarness();
          await keptByTheRun(harness);
          keepMeta(harness.config, BACKUP, [
            { objectApiName: 'Contact', recordCount: 3, truncated: false },
          ]);
          runsKeep(harness);
          const { upsert } = orgSinceTheRun({ [C1]: AFTER, [C2]: AFTER });

          await harness.handler.handle(rollbackMsg(BACKUP));

          // Its lines as they come, both of the first contact's among them.
          expect(upsert.mock.calls.flatMap(([batch]) => batch)).toEqual([
            { Id: C1, Name: 'Before the call refused' },
            { Id: C2, Name: 'Before 2' },
            { Id: C1, Name: 'Before 1' },
          ]);
          expect(answerOf(harness)).not.toHaveProperty('keptChanged');
        });
      });
    });

    it('says so when an object’s records are no longer on disk', async () => {
      const { handler, deps, config, files } = createHarness();
      await files.store.begin('bk-gone', 'Account');
      await files.store.append('bk-gone', 'Account', [{ Id: '001-1', Name: 'Kept' }]);
      // The other object's records are here: it is put back, and what is not is said.
      keepMeta(config, 'bk-gone', [
        { objectApiName: 'Contact', recordCount: 450, orgCount: 450, truncated: false },
        { objectApiName: 'Account', recordCount: 1, orgCount: 1, truncated: false },
      ]);
      restoringOrg();

      await handler.handle(rollbackMsg('bk-gone'));

      expect(String(postedOf(deps, 'dataops:rollback:response')[0]?.payload.message)).toContain(
        'Contact 0 of the 450 it listed (not found on disk)',
      );
      // The panel says it in the language of the interface: from data, not from that sentence.
      const shortfall = [{ objectApiName: 'Contact', held: 0, of: 450, why: 'not_found' }];
      expect(postedOf(deps, 'dataops:rollback:response')[0]?.payload).toMatchObject({
        partial: true,
        shortfall,
      });
      expect(postedOf(deps, 'notification')[0]?.payload).toMatchObject({
        restoreEnded: { written: 1, shortfall, listed: true },
      });
    });
  });
});
