import { rmSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import type { BackupSetSummary, BaseMessage } from '@sandforge/shared';
import { DataOpsHandler } from './DataOpsHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { changedAsItWrote } from '../../core/engine/changedAsItWrote.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { dataChangesOfOrg } from '../../modules/checkpoint/dataChangeMarks.js';
import { defaultCheckpointStoreRoot } from '../../modules/checkpoint/OrgCheckpointStore.js';
import { BackupRecordStore, nodeBackupFiles } from '../../modules/dataops/BackupRecordStore.js';
import { BackupSetStore } from '../../modules/dataops/slices/backupSet.js';
import { refusedSideOf } from '../../modules/dataops/slices/refusedRows.js';
import { SlicedOrg, type SlicedRow } from '../../test/slicedOrg.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/*
 * A set of slices put back, listed, deleted and expired as one: a restore of
 * the set writes each slice back from its own snapshot, in their order, and
 * after a cancel carries on at the first slice not restored; a backup in
 * slices holds an object whole past what one snapshot holds; a slice is
 * deleted with its set alone; a backup held to a filter says so.
 */

const FIELDS = [
  'Id',
  'FirstName',
  'LastName',
  'Email',
  'Phone',
  'MailingStreet',
  'MailingCity',
  'MailingPostalCode',
  'Department',
  'CreatedDate',
  'SystemModstamp',
];

function idOf(n: number): string {
  return `003${String(n).padStart(12, '0')}AAA`;
}

function contactsOf(count: number): SlicedRow[] {
  return Array.from({ length: count }, (_, i) => {
    const n = i + 1;
    return {
      Id: idOf(n),
      FirstName: `First${n}`,
      LastName: n % 2 === 0 ? `Even${n}` : `Odd${n}`,
      Email: `person${n}@example.com`,
      Phone: `+33 1 00 00 ${String(n % 100).padStart(2, '0')}`,
      MailingStreet: `${n} rue Example`,
      MailingCity: 'Example City',
      MailingPostalCode: '75000',
      Department: 'Unmasked',
      CreatedDate: '2020-01-01T00:00:00.000Z',
      SystemModstamp: '2020-01-01T00:00:00.000Z',
    } as SlicedRow;
  });
}

/** The fields a restore compares, as a row holds them. */
function valuesOf(row: SlicedRow | undefined): Record<string, unknown> {
  return Object.fromEntries(FIELDS.map((f) => [f, row?.[f]]));
}

function memoryBackups(files: Map<string, string>): BackupRecordStore {
  return new BackupRecordStore({
    storagePath: '/storage',
    readFile: async (p) => {
      const content = files.get(p);
      if (content === undefined) throw new Error('ENOENT');
      return content;
    },
    writeFile: async (p, content) => {
      files.set(p, content);
    },
    appendFile: async (p, content) => {
      files.set(p, (files.get(p) ?? '') + content);
    },
    exists: async (p) => files.has(p),
    readLines: async function* (p) {
      yield* (files.get(p) ?? '').split('\n');
    },
    mkdir: async () => undefined,
    rm: async (p) => {
      files.delete(p);
    },
    listFiles: async (dir) =>
      [...files.keys()]
        .filter((p) => path.dirname(p) === dir)
        .map((p) => ({ name: path.basename(p), modifiedMs: Date.now() })),
  });
}

const ORG_ID = '00D000000000001AAA';

type Posted = BaseMessage & { payload: Record<string, unknown> };

describe('DataOpsHandler — a set of slices restored, listed, deleted and expired as one', () => {
  let config: ConfigStore;
  let files: Map<string, string>;
  let registry: BackgroundOperationRegistry;
  let settings: Record<string, unknown>;
  let deps: HandlerDeps;
  let handler: DataOpsHandler;

  beforeEach(() => {
    vi.clearAllMocks();
    // What the org's previews ask about is kept on the machine, past one test.
    rmSync(defaultCheckpointStoreRoot(), { recursive: true, force: true });
    config = new ConfigStore(new InMemoryConfigStoreBackend());
    config.initialize();
    files = new Map();
    registry = new BackgroundOperationRegistry();
    settings = { 'backup.maxRecordsPerObject': 1000 };
    let ids = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      stateSync: {},
      orgManager: { getOrg: vi.fn(() => ({ alias: 'ORG', orgType: 'Sandbox', orgId: ORG_ID })) },
      orgRegistry: {},
      configStore: config,
      secretVault: {},
      authProvider: {},
      sfdxBridge: {},
      services: {
        getSandforgeSetting: (key: string, fallback: unknown) => settings[key] ?? fallback,
      },
      infraServices: {
        productionGuard: new ProductionGuard({ requestConfirmation: vi.fn(async () => false) }),
        backgroundRegistry: registry,
      },
      nextId: () => String(++ids),
    } as unknown as HandlerDeps;
    handler = handlerOver(memoryBackups(files));
  });

  /** A handler over the backups of `store`: one more is that of the next process. */
  function handlerOver(store: BackupRecordStore): DataOpsHandler {
    const handler = new DataOpsHandler(deps);
    handler.setBackupRecordStore(store);
    handler.setDuplicatesSettle(0);
    handler.setOnCommandLine(true);
    handler.setTargetAutomation({
      read: async () => ({
        objectsRead: ['Contact'],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 0,
      }),
    });
    return handler;
  }

  function orgOf(rows: SlicedRow[], options: ConstructorParameters<typeof SlicedOrg>[1] = {}) {
    const org = new SlicedOrg(rows, { fields: FIELDS, ...options });
    vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
    return org;
  }

  /** The org as a user sees it whose edit access to phones was taken away. */
  function phoneClosed({ connection }: SlicedOrg): Record<string, unknown> {
    const describeNow = connection.describe as () => Promise<{ fields: Array<{ name: string }> }>;
    const closed = { createable: false, updateable: false, permissionable: true };
    return {
      ...connection,
      describe: async () => {
        const of = await describeNow();
        const fields = of.fields.map((f) => (f.name === 'Phone' ? { ...f, ...closed } : f));
        return { ...of, fields };
      },
    };
  }

  async function send(type: string, payload: Record<string, unknown>, id: string): Promise<void> {
    await handler.handle(
      inboundRequest({ id, type, timestamp: Date.now(), payload } as BaseMessage),
    );
  }

  function last(type: string): Posted | undefined {
    return (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => c[0] as Posted)
      .filter((m) => m.type === type)
      .at(-1);
  }

  /** Mask 2,500 contacts in slices of 1,000, as set `run-1`; the rows as they were before. */
  async function maskedInSlices(): Promise<{ org: SlicedOrg; before: SlicedRow[] }> {
    const rows = contactsOf(2500);
    const before = rows.map((row) => ({ ...row }));
    const org = orgOf(rows);
    await send(
      'dataops:anonymize',
      {
        orgId: 'org-1',
        templateId: 'tpl-gdpr-standard',
        objects: ['Contact'],
        snapshot: true,
        slices: true,
      },
      'run-1',
    );
    expect(last('dataops:anonymize:response')?.payload).toMatchObject({ status: 'success' });
    return { org, before };
  }

  it('restores a whole set from its slices, each from its own snapshot, every value as it was (T9)', async () => {
    const { org, before } = await maskedInSlices();
    expect(org.row(idOf(1))?.Email).not.toBe('person1@example.com');

    await send('dataops:rollback', { orgId: 'org-1', operationId: 'run-1' }, 'restore-1');

    const answer = last('dataops:rollback:response')?.payload as {
      status: string;
      totalRestored: number;
      slices: Array<{ index: number; restored: number }>;
    };
    expect(answer.status).toBe('success');
    expect(answer.totalRestored).toBe(2500);
    expect(answer.slices.map((s) => [s.index, s.restored])).toEqual([
      [1, 1000],
      [2, 1000],
      [3, 500],
    ]);
    for (const row of before) expect(valuesOf(org.row(row.Id))).toEqual(valuesOf(row));
    const set = new BackupSetStore(config).get('run-1');
    expect(set?.objects[0].slices.every((s) => s.state === 'restored' && s.restoredAt)).toBe(true);
  });

  it('masks and puts back, from files on disk, a contact whose street holds a line separator', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'sandforge-slices-'));
    try {
      handler.setBackupRecordStore(new BackupRecordStore(nodeBackupFiles(dir)));
      const rows = contactsOf(3);
      rows[1].MailingStreet = '12 rue\u2028Example';
      const org = orgOf(rows);
      const asked = { orgId: 'org-1', templateId: 'tpl-gdpr-standard', objects: ['Contact'] };
      await send('dataops:anonymize', { ...asked, snapshot: true, slices: true }, 'run-1');
      expect(last('dataops:anonymize:response')?.payload).toMatchObject({ status: 'success' });
      expect(org.row(idOf(2))?.Email).not.toBe('person2@example.com');

      await send('dataops:rollback', { orgId: 'org-1', operationId: 'run-1' }, 'rb-1');

      expect(last('dataops:rollback:response')?.payload).toMatchObject({ status: 'success' });
      for (const row of rows) expect(valuesOf(org.row(row.Id))).toEqual(valuesOf(row));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('carries a restore cancelled after its first slice on at the second, never writing the first again (T9)', async () => {
    const { org, before } = await maskedInSlices();
    org.journal.length = 0;
    let stopped = false;
    const slice2 = idOf(1001);
    vi.mocked(getJsforceConnection).mockResolvedValue({
      ...org.connection,
      query: async (soql: string, options?: unknown) => {
        if (!stopped && soql.includes('IsDeleted = true') && soql.includes(slice2)) {
          stopped = true;
          registry.abort('restore-1');
        }
        return (org.connection.query as (s: string, o?: unknown) => Promise<unknown>)(
          soql,
          options,
        );
      },
    } as never);

    await send('dataops:rollback', { orgId: 'org-1', operationId: 'run-1' }, 'restore-1');

    expect(last('dataops:rollback:response')?.payload).toMatchObject({ cancelled: true });
    expect(org.row(idOf(1))?.Email).toBe('person1@example.com');
    expect(org.row(idOf(1500))?.Email).not.toBe('person1500@example.com');

    vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
    org.journal.length = 0;
    await send('dataops:rollback', { orgId: 'org-1', operationId: 'run-1' }, 'restore-2');

    expect(last('dataops:rollback:response')?.payload).toMatchObject({
      status: 'success',
      slices: [
        expect.objectContaining({ index: 1, skipped: true }),
        expect.objectContaining({ index: 2, restored: 1000 }),
        expect.objectContaining({ index: 3, restored: 500 }),
      ],
    });
    const firstSlice = new Set(before.slice(0, 1000).map((r) => r.Id));
    const written = org.journal.flatMap((c) => (c.kind === 'upsert' ? (c.ids ?? []) : []));
    expect(written).toHaveLength(1500);
    expect(written.some((id) => firstSlice.has(id))).toBe(false);
    for (const row of before) expect(valuesOf(org.row(row.Id))).toEqual(valuesOf(row));
  });

  it('goes over a slice whose restore had rows refused again, and writes those rows alone', async () => {
    settings['backup.maxRecordsPerObject'] = 100;
    const rows = contactsOf(250);
    const org = orgOf(rows);
    const asked = { orgId: 'org-1', templateId: 'tpl-gdpr-standard', objects: ['Contact'] };
    await send('dataops:anonymize', { ...asked, snapshot: true, slices: true }, 'run-1');
    for (let n = 1; n <= 40; n++) org.refuse.set(idOf(n), 'Rule: no.');
    await send('dataops:rollback', { orgId: 'org-1', operationId: 'run-1' }, 'rb-1');
    expect(last('dataops:rollback:response')?.payload).toMatchObject({
      status: 'partial',
      totalRestored: 210,
      totalFailed: 40,
    });
    const [first, ...others] = new BackupSetStore(config).get('run-1')?.objects[0].slices ?? [];
    expect(first).toMatchObject({ state: 'masked' });
    expect(first.restoredAt).toBeUndefined();
    expect(others.map((slice) => slice.state)).toEqual(['restored', 'restored']);

    org.refuse.clear();
    await send('dataops:rollback', { orgId: 'org-1', operationId: 'run-1' }, 'rb-2');

    expect(last('dataops:rollback:response')?.payload).toMatchObject({
      status: 'success',
      totalRestored: 40,
      totalUnchanged: 60,
      slices: [{ index: 1 }, { index: 2, skipped: true }, { index: 3, skipped: true }],
    });
    for (const row of rows) expect(valuesOf(org.row(row.Id))).toEqual(valuesOf(row));
    expect(new BackupSetStore(config).get('run-1')?.objects[0].slices[0].state).toBe('restored');
  });

  it('restores the slices asked for, and refuses one the set does not hold or a set restored already', async () => {
    const { org } = await maskedInSlices();

    await send(
      'dataops:rollback',
      { orgId: 'org-1', operationId: 'run-1', slices: [2] },
      'restore-2',
    );
    expect(org.row(idOf(1500))?.Email).toBe('person1500@example.com');
    expect(org.row(idOf(1))?.Email).not.toBe('person1@example.com');

    await send(
      'dataops:rollback',
      { orgId: 'org-1', operationId: 'run-1', slices: [9] },
      'restore-9',
    );
    expect(last('dataops:error')?.payload).toMatchObject({ code: 'SLICE_NOT_FOUND' });

    await send('dataops:rollback', { orgId: 'org-1', operationId: 'run-1' }, 'restore-all');
    await send('dataops:rollback', { orgId: 'org-1', operationId: 'run-1' }, 'restore-again');
    expect(last('dataops:error')?.payload).toMatchObject({ code: 'NOTHING_TO_RESTORE' });
    expect(String(last('dataops:error')?.payload.message)).toContain('--rewrite-all');
  });

  it('refuses a restore whose slices are gone by naming those still here, from the page and at a command line', async () => {
    const { org } = await maskedInSlices();
    for (const file of [...files.keys()]) if (file.includes('-s0002__')) files.delete(file);
    org.journal.length = 0;
    const refusedOf = async (operationId: string, slices?: number[]): Promise<unknown> => {
      const payload = { orgId: 'org-1', operationId, ...(slices ? { slices } : {}) };
      await send('dataops:rollback', payload, `restore-${Math.random()}`);
      expect(last('dataops:error')?.payload).toMatchObject({ code: 'BACKUP_RECORDS_GONE' });
      return last('dataops:error')?.payload.error ?? last('dataops:error')?.payload.message;
    };

    for (const said of [await refusedOf('run-1', [2]), await refusedOf('run-1-s0002')]) {
      expect(JSON.stringify(said)).toContain('--restore run-1 --slice 1,3 puts them back');
      expect(JSON.stringify(said)).not.toContain('--delete');
    }
    handler.setOnCommandLine(false);
    const page = JSON.stringify(await refusedOf('run-1', [2]));
    expect(page).toContain('The records of slice 2 of set run-1 are not on this host');
    expect(page).toContain('Those of slices 1, 3 are here');
    expect(org.journal.some((call) => call.kind === 'upsert')).toBe(false);
  });

  it('refuses to restore a masking set still open, naming the abandon first', async () => {
    orgOf(contactsOf(2500));
    await send(
      'dataops:anonymize',
      {
        orgId: 'org-1',
        templateId: 'tpl-gdpr-standard',
        objects: ['Contact'],
        snapshot: true,
        slices: true,
        maxRequests: 12,
      },
      'run-1',
    );

    await send('dataops:rollback', { orgId: 'org-1', operationId: 'run-1' }, 'restore-1');

    expect(last('dataops:error')?.payload).toMatchObject({ code: 'SLICE_RUN_OPEN' });
    expect(String(last('dataops:error')?.payload.message)).toContain(
      'Give it up first (sandforge dataops anonymize --org <alias> --abandon run-1)',
    );
  });

  /**
   * Mask contacts, the process killed as its update numbered `nth` is out: the
   * org took it, and is still to run it. What makes it run.
   */
  async function killedAt(
    org: SlicedOrg,
    nth: number,
    more: Record<string, unknown>,
    id: string,
  ): Promise<() => Promise<unknown>> {
    const conn = org.connection;
    const sobject = conn.sobject as (name: string) => {
      update: (batch: Array<Record<string, unknown>>) => Promise<unknown>;
    };
    let sent = 0;
    let runs: () => Promise<unknown> = async () => undefined;
    await new Promise<void>((killed) => {
      conn.sobject = (name: string) => ({
        ...sobject(name),
        update: async (batch: Array<Record<string, unknown>>) => {
          if (++sent !== nth) return sobject(name).update(batch);
          runs = () => sobject(name).update(batch);
          killed();
          return new Promise<never>(() => undefined);
        },
      });
      vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
      const asked = { templateId: 'tpl-gdpr-standard', objects: ['Contact'], snapshot: true };
      void send('dataops:anonymize', { orgId: 'org-1', ...asked, ...more }, id);
    });
    return runs;
  }

  it('says of a set whose resume was killed during a call which records the org may still mask, as it is given up', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'sandforge-slices-'));
    try {
      const store = new BackupRecordStore(nodeBackupFiles(dir));
      handler.setBackupRecordStore(store);
      const org = orgOf(contactsOf(2500));
      const asked = { templateId: 'tpl-gdpr-standard', objects: ['Contact'], snapshot: true };
      await send(
        'dataops:anonymize',
        { orgId: 'org-1', ...asked, slices: true, maxRequests: 12 },
        'run-1',
      );
      expect(new BackupSetStore(config).get('run-1')?.state).toBe('open');
      expect(handler.waiting.saidOn('org-1')[0]).not.toHaveProperty('unanswered');

      await killedAt(org, 1, { slices: true, resumeFrom: 'run-1' }, 'run-2');
      handler = handlerOver(store);

      expect(handler.waiting.saidOn('org-1')).toMatchObject([
        { setId: 'run-1', unanswered: { records: 200, inBackup: true } },
      ]);
      const giveUp = { templateId: 'tpl-gdpr-standard', abandon: true, abandonRun: 'run-1' };
      await send('dataops:anonymize', { orgId: 'org-1', ...giveUp }, 'give-up');
      expect(last('dataops:anonymize:response')?.payload).toMatchObject({
        abandoned: true,
        unanswered: { records: 200, until: expect.any(String) },
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('waits, once a masking killed during a call is given up, for the call the org may still be running', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'sandforge-slices-'));
    try {
      const store = new BackupRecordStore(nodeBackupFiles(dir));
      handler.setBackupRecordStore(store);
      const org = orgOf(contactsOf(500));
      const runs = await killedAt(org, 2, { slices: true }, 'run-1');
      handler = handlerOver(store);
      const giveUp = { templateId: 'tpl-gdpr-standard', objects: ['Contact'], abandon: true };
      await send('dataops:anonymize', { orgId: 'org-1', ...giveUp }, 'give-up');
      expect(new BackupSetStore(config).get('run-1')?.state).toBe('abandoned');
      const given = last('dataops:anonymize:response')?.payload;
      expect(given).toMatchObject({
        abandoned: true,
        unanswered: { records: 200, inBackup: true },
      });
      const { until } = given?.unanswered as { until: string };
      expect(given?.message).toContain(
        'The records no slice reached keep their values. But the call it stopped during got no ' +
          `answer: until ${until}, the org may still mask the 200 record(s) it was sent. A ` +
          'restore of its backup, asked from then on, puts their values back.',
      );

      await send('dataops:rollback', { orgId: 'org-1', operationId: 'run-1' }, 'rb-1');
      expect(last('dataops:error')?.payload).toMatchObject({
        code: 'RESTORE_CALL_UNDERWAY',
        message: expect.stringContaining('200 Contact record(s): their update got no answer'),
      });
      expect(org.journal.some((call) => call.kind === 'upsert')).toBe(false);

      await runs();
      expect(org.row(idOf(201))?.Email).not.toBe('person201@example.com');
      await send('dataops:rollback', { orgId: 'org-1', operationId: 'run-1' }, 'rb-2');
      expect(last('dataops:rollback:response')?.payload).toMatchObject({ status: 'success' });
      for (const row of contactsOf(500)) {
        expect(valuesOf(org.row(row.Id))).toEqual(valuesOf(row));
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  describe('of a masking someone changed a record of while a call of it waited for the connection', () => {
    const HAND = '+33 6 12 34 56 78';
    const asked = {
      orgId: 'org-1',
      templateId: 'tpl-gdpr-standard',
      objects: ['Contact'],
      snapshot: true,
    };

    /**
     * Five contacts, and their org, whose first update is cut: the masking's
     * own user gives contact 2, which has none, a phone in another window
     * before it goes again, so the connection leaves that record, says so, and
     * refuses it. Where the org `took` that update, its answer alone was lost:
     * the record is masked, and the connection still says whose the phone is.
     */
    function cutAsTheyWrite(took = false): { org: SlicedOrg; before: SlicedRow[] } {
      const rows = contactsOf(5);
      rows[1].Phone = null;
      const before = rows.map((row) => ({ ...row }));
      const org = orgOf(rows);
      type Calls = { update: (batch: SlicedRow[], options?: unknown) => Promise<unknown> };
      const sobject = org.connection.sobject as (name: string) => Calls;
      let cut = true;
      vi.mocked(getJsforceConnection).mockResolvedValue({
        ...org.connection,
        sobject: (name: string) => {
          const calls = sobject(name);
          return {
            ...calls,
            update: async (batch: SlicedRow[], options?: unknown) => {
              if (!cut || !batch.some((row) => row.Id === idOf(2))) {
                return calls.update(batch, options);
              }
              cut = false;
              const taken = took ? await calls.update(batch, options) : undefined;
              Object.assign(org.row(idOf(2)) ?? {}, { Phone: HAND });
              changedAsItWrote('Contact', [idOf(2)]);
              if (taken) return taken;
              org.refuse.set(idOf(2), 'Someone changed this record since the first send.');
              return calls.update(batch, options);
            },
          };
        },
      } as never);
      return { org, before };
    }

    const restored = (): Record<string, unknown> | undefined =>
      last('dataops:rollback:response')?.payload;

    it.each([
      ['its snapshot', {}, 'run-1-snapshot'],
      ['its set of slices', { slices: true }, 'run-1'],
    ])(
      'leaves what they wrote there out of a restore of %s, counts and names it, and puts it back only when asked',
      async (_of, how, operationId) => {
        const { org, before } = cutAsTheyWrite();
        await send('dataops:anonymize', { ...asked, ...how }, 'run-1');
        expect(org.row(idOf(1))?.Email).not.toBe('person1@example.com');
        org.refuse.clear();
        // A set left open for the record the org refused is put back once it is given up.
        if (operationId === 'run-1') {
          const giveUp = { templateId: 'tpl-gdpr-standard', abandon: true, abandonRun: 'run-1' };
          await send('dataops:anonymize', { orgId: 'org-1', ...giveUp }, 'give-up');
        }

        const keptOf = (): Array<number | undefined> => {
          const listed = last('backup:list:result')?.payload as {
            backups: Array<{ operationId: string; changedAsItWrote?: number }>;
            sets?: BackupSetSummary[];
          };
          return [...listed.backups, ...(listed.sets ?? [])].map((kept) => kept.changedAsItWrote);
        };
        await send('backup:list', { orgId: 'org-1' }, 'list-1');
        expect(keptOf()).toEqual([1]);

        await send('dataops:rollback', { orgId: 'org-1', operationId }, 'rb-1');

        expect(org.row(idOf(2))?.Phone).toBe(HAND);
        expect(org.row(idOf(1))?.Email).toBe('person1@example.com');
        expect(restored()).toMatchObject({
          status: 'partial',
          totalRestored: 4,
          keptChanged: {
            total: 1,
            objects: [{ objectApiName: 'Contact', count: 1 }],
            whileMasking: true,
            recordIds: [idOf(2)],
          },
        });
        expect(restored()).not.toHaveProperty('shortfall');
        expect(restored()?.message).toContain(
          `1 that someone changed while the masking was writing was left as it is (${idOf(2)})`,
        );

        // The way out its message names: the same restore, asked to include it.
        await send(
          'dataops:rollback',
          { orgId: 'org-1', operationId, includeChanged: true },
          'rb-2',
        );

        expect(restored()).toMatchObject({ status: 'success' });
        expect(restored()).not.toHaveProperty('keptChanged');
        for (const row of before) expect(valuesOf(org.row(row.Id))).toEqual(valuesOf(row));

        // Put back, nothing of theirs is left there to leave.
        await send('dataops:rollback', { orgId: 'org-1', operationId }, 'rb-3');

        expect(restored()).toMatchObject({ status: 'success' });
        expect(restored()).not.toHaveProperty('keptChanged');
        await send('backup:list', { orgId: 'org-1' }, 'list-2');
        expect(keptOf()).toEqual([undefined]);
      },
    );

    it.each([
      ['its snapshot', {}, 'run-1-snapshot'],
      ['its set of slices', { slices: true }, 'run-1'],
    ])(
      'puts what they wrote back with the rest from %s once a resume masked it',
      async (_of, how, operationId) => {
        const { org, before } = cutAsTheyWrite();
        await send('dataops:anonymize', { ...asked, ...how }, 'run-1');
        org.refuse.clear();
        // The resume of a whole run takes no snapshot; that of a set takes those of its slices.
        const resume = { ...asked, ...how, snapshot: 'slices' in how, resumeFrom: 'run-1' };
        await send('dataops:anonymize', resume, 'run-2');
        expect(last('dataops:anonymize:response')?.payload).toMatchObject({ status: 'success' });
        expect(org.row(idOf(2))?.Phone).not.toBe(HAND);

        await send('dataops:rollback', { orgId: 'org-1', operationId }, 'rb-1');

        expect(restored()).toMatchObject({ status: 'success' });
        expect(restored()).not.toHaveProperty('keptChanged');
        // The resume kept, before it masked it, what they had written meanwhile.
        Object.assign(before[1], { Phone: HAND });
        for (const row of before) expect(valuesOf(org.row(row.Id))).toEqual(valuesOf(row));
      },
    );

    it('leaves what they wrote on a record the org masked all the same, its answer alone being lost', async () => {
      const { org } = cutAsTheyWrite(true);
      await send('dataops:anonymize', asked, 'run-1');
      expect(last('dataops:anonymize:response')?.payload).toMatchObject({ status: 'success' });
      const masked = org.row(idOf(2))?.Email;
      expect(masked).not.toBe('person2@example.com');

      await send('dataops:rollback', { orgId: 'org-1', operationId: 'run-1-snapshot' }, 'rb-1');

      expect(org.row(idOf(2))).toMatchObject({ Phone: HAND, Email: masked });
      expect(restored()).toMatchObject({
        status: 'partial',
        totalRestored: 4,
        keptChanged: { total: 1, recordIds: [idOf(2)] },
      });
    });

    it('puts back over any other change, a restore being asked for that', async () => {
      const { org, before } = cutAsTheyWrite();
      await send('dataops:anonymize', asked, 'run-1');
      org.refuse.clear();
      Object.assign(org.row(idOf(3)) ?? {}, { Phone: HAND });

      await send('dataops:rollback', { orgId: 'org-1', operationId: 'run-1-snapshot' }, 'rb-1');

      expect(org.row(idOf(3))?.Phone).toBe(before[2].Phone);
      expect(restored()).toMatchObject({ keptChanged: { total: 1, recordIds: [idOf(2)] } });
    });
  });

  describe('of records that held a value the org refuses to write back', () => {
    /** An address of Salesforce's own sample data, which it does not take back. */
    const SAMPLE = 'someone@expressl&t.net';
    const REASON = 'INVALID_EMAIL_ADDRESS: Email: invalid email address: <value>';
    const masked = async (): Promise<string[]> =>
      (await dataChangesOfOrg(ORG_ID)).flatMap((mark) =>
        mark.kind === 'masked' ? mark.fields : [],
      );
    const answer = () => last('dataops:rollback:response')?.payload;
    const restore = (id: string, more: Record<string, unknown> = {}) =>
      send('dataops:rollback', { orgId: 'org-1', operationId: 'run-1', ...more }, id);
    const sentTo = (org: SlicedOrg): string[][] =>
      org.journal.flatMap((call) => (call.kind === 'upsert' ? [call.ids ?? []] : []));

    /** 250 contacts masked in three slices, two of which held such an address. */
    async function maskedWithSamples(): Promise<{ org: SlicedOrg; rows: SlicedRow[] }> {
      settings['backup.maxRecordsPerObject'] = 100;
      const rows = contactsOf(250);
      for (const n of [5, 107]) rows[n - 1].Email = SAMPLE;
      const org = orgOf(rows);
      const asked = { orgId: 'org-1', templateId: 'tpl-gdpr-standard', objects: ['Contact'] };
      await send('dataops:anonymize', { ...asked, snapshot: true, slices: true }, 'run-1');
      expect(await masked()).toContain('Contact.Email');
      org.notTaken.set('Email', {
        value: SAMPLE,
        statusCode: 'INVALID_EMAIL_ADDRESS',
        message: `Email: invalid email address: ${SAMPLE}`,
      });
      return { org, rows };
    }

    it('puts back their other fields, names the one refused with their Ids, and the masking counts for that field alone', async () => {
      const { org, rows } = await maskedWithSamples();
      const address = org.row(idOf(5))?.Email;
      expect(address).not.toBe(SAMPLE);

      await restore('rb-1');

      for (const row of rows) {
        const held = row.Email === SAMPLE ? { Email: org.row(row.Id)?.Email } : {};
        expect(valuesOf(org.row(row.Id))).toEqual({ ...valuesOf(row), ...held });
      }
      expect(org.row(idOf(5))?.Email).toBe(address);
      expect(answer()).toMatchObject({
        status: 'partial',
        totalRestored: 250,
        totalFailed: 0,
        errors: [],
        valuesRefused: {
          total: 2,
          fields: [
            {
              objectApiName: 'Contact',
              field: 'Email',
              reason: REASON,
              count: 2,
              ids: [idOf(5), idOf(107)],
            },
          ],
        },
        slices: [
          { index: 1, restored: 100, failed: 0, valuesRefused: 1 },
          { index: 2, restored: 100, failed: 0, valuesRefused: 1 },
          { index: 3, restored: 50, failed: 0 },
        ],
        maskingLifted: false,
        maskingCounts: { fields: ['Contact.Email'], refused: ['Contact.Email'] },
      });
      const said = String(answer()?.message);
      expect(said).toContain(`Contact.Email: ${idOf(5)}, ${idOf(107)}`);
      expect(said).toContain(REASON);
      expect(said).toContain('still counts, for Contact.Email of those records alone');
      expect(JSON.stringify(answer())).not.toContain(SAMPLE);
      expect(last('notification')?.payload).toMatchObject({
        level: 'warning',
        restoreEnded: {
          failed: 0,
          valuesRefused: {
            total: 2,
            fields: [{ objectApiName: 'Contact', field: 'Email', reason: REASON, count: 2 }],
          },
          maskingCounts: true,
          listed: true,
        },
      });
      expect(await masked()).toEqual(['Contact.Email']);
    });

    it('asked again, sends those records alone, their one field, and says the same; lifted once the org takes it', async () => {
      const { org } = await maskedWithSamples();
      await restore('rb-1');
      const sent = sentTo(org).length;

      await restore('rb-2');

      // The slice with none refused is not read again.
      expect(sentTo(org).slice(sent)).toEqual([[idOf(5)], [idOf(107)]]);
      expect(answer()).toMatchObject({
        status: 'partial',
        totalRestored: 0,
        totalFailed: 0,
        totalUnchanged: 198,
        valuesRefused: { total: 2, nothingElse: 2, fields: [{ ids: [idOf(5), idOf(107)] }] },
        maskingCounts: { fields: ['Contact.Email'], refused: ['Contact.Email'] },
      });
      expect(String(answer()?.message)).not.toContain('their other fields put back');

      org.notTaken.clear();
      await restore('rb-3');
      expect(answer()).toMatchObject({ status: 'success', totalRestored: 2, maskingLifted: true });
      expect(answer()).not.toHaveProperty('valuesRefused');
      expect(await masked()).toEqual([]);
      expect(org.row(idOf(107))?.Email).toBe(SAMPLE);
    });

    it('put back one slice at a time, says with the last that the masking counts for the refused field alone, and of whom', async () => {
      const { org } = await maskedWithSamples();

      for (const n of [1, 2]) {
        await restore(`rb-${n}`, { slices: [n] });
        expect(answer()).toMatchObject({ status: 'partial', valuesRefused: { total: 1 } });
        expect(answer()).not.toHaveProperty('maskingCounts');
        expect(await masked()).toContain('Contact.Phone');
      }
      await restore('rb-3', { slices: [3] });

      expect(answer()).toMatchObject({
        status: 'success',
        totalRestored: 50,
        maskingLifted: false,
        maskingCounts: { fields: ['Contact.Email'], refused: ['Contact.Email'] },
      });
      expect(answer()).not.toHaveProperty('valuesRefused');
      expect(await masked()).toEqual(['Contact.Email']);
      const said = String(answer()?.message);
      expect(said).toContain('still counts, for Contact.Email of those records alone');
      expect(said).toContain(`Contact.Email: ${idOf(5)}, ${idOf(107)}`);
      expect(last('notification')?.payload).toMatchObject({ level: 'warning' });

      // What it names: a restore of the set takes those two slices again, and says why.
      const sent = sentTo(org).length;
      await restore('rb-4');
      expect(sentTo(org).slice(sent)).toEqual([[idOf(5)], [idOf(107)]]);
      expect(answer()).toMatchObject({ status: 'partial', valuesRefused: { total: 2 } });

      // Once the org takes them, the set is back whole.
      org.notTaken.clear();
      await restore('rb-5');
      expect(answer()).toMatchObject({ status: 'success', maskingLifted: true });
      expect(await masked()).toEqual([]);
    });

    it('lists a slice put back but for a refused value as such, with the field', async () => {
      await maskedWithSamples();
      await restore('rb-1', { slices: [1] });
      await restore('rb-3', { slices: [3] });

      await send('backup:list', { orgId: 'org-1' }, 'ls-1');

      const { sets } = last('backup:list:result')?.payload as { sets: BackupSetSummary[] };
      const [first, second, third] = sets[0].slices;
      expect(first).toMatchObject({
        state: 'restored',
        restoredBut: { at: expect.any(String), fields: ['Email'] },
      });
      expect(first).not.toHaveProperty('restoredAt');
      expect(second.state).toBe('masked');
      expect(third).toMatchObject({ state: 'restored', restoredAt: expect.any(String) });
    });

    it('says the same of the snapshot of a run, and once more when the same line is run again', async () => {
      const rows = contactsOf(20);
      rows[4].Email = SAMPLE;
      const org = orgOf(rows);
      const asked = { orgId: 'org-1', templateId: 'tpl-gdpr-standard', objects: ['Contact'] };
      await send('dataops:anonymize', { ...asked, snapshot: true }, 'run-1');
      const { operationId } = last('dataops:anonymize:response')?.payload.snapshot as {
        operationId: string;
      };
      org.notTaken.set('Email', {
        value: SAMPLE,
        statusCode: 'INVALID_EMAIL_ADDRESS',
        message: `Email: invalid email address: ${SAMPLE}`,
      });
      for (const [id, restored] of [
        ['rb-1', 20],
        ['rb-2', 0],
      ] as const) {
        await restore(id, { operationId });
        expect(answer()).toMatchObject({
          status: 'partial',
          totalRestored: restored,
          valuesRefused: { total: 1, fields: [{ field: 'Email', reason: REASON, ids: [idOf(5)] }] },
          maskingCounts: { fields: ['Contact.Email'], refused: ['Contact.Email'] },
        });
        expect(await masked()).toEqual(['Contact.Email']);
      }
    });

    it('written back whole, does not take for refused an address the org holds already', async () => {
      const { org } = await maskedWithSamples();
      // Put back by hand, before the org stopped taking it.
      Object.assign(org.row(idOf(5)) ?? {}, { Email: SAMPLE });

      await restore('rb-1', { rewriteAll: true });

      expect(answer()).toMatchObject({
        status: 'partial',
        totalRestored: 250,
        valuesRefused: { total: 1, fields: [{ field: 'Email', count: 1, ids: [idOf(107)] }] },
      });
      expect(org.row(idOf(5))?.FirstName).toBe('First5');
    });
  });

  describe('of a masking the previews of the org ask about', () => {
    /** The fields the org's checkpoints still count as masked. */
    const masked = async (): Promise<string[]> =>
      (await dataChangesOfOrg(ORG_ID)).flatMap((mark) =>
        mark.kind === 'masked' ? mark.fields : [],
      );
    const answer = () => last('dataops:rollback:response')?.payload;
    const restore = (id: string, more: Record<string, unknown> = {}, operationId = 'run-1') =>
      send('dataops:rollback', { orgId: 'org-1', operationId, ...more }, id);

    beforeEach(() => {
      settings['backup.maxRecordsPerObject'] = 100;
    });

    const ASKED = { orgId: 'org-1', templateId: 'tpl-gdpr-standard', objects: ['Contact'] };

    it('lifts it once its slices, put back one restore at a time, hold their first values again', async () => {
      const org = orgOf(contactsOf(250));
      await send('dataops:anonymize', { ...ASKED, snapshot: true, slices: true }, 'run-1');
      expect(await masked()).toContain('Contact.Email');

      await restore('rb-1', { slices: [2] });
      await restore('rb-2', { slices: [1] });
      expect(answer()).not.toHaveProperty('maskingLifted');
      expect(await masked()).toContain('Contact.Email');

      await restore('rb-3');
      expect(answer()).toMatchObject({ status: 'success', maskingLifted: true });
      expect(String(answer()?.message)).toContain('The masking of set run-1 is lifted');
      expect(await masked()).toEqual([]);
      expect(org.row(idOf(1))?.Email).toBe('person1@example.com');
    });

    it('counts it on, and says why, when a record put back before was changed since, until the set is written back whole', async () => {
      const org = orgOf(contactsOf(150));
      await send('dataops:anonymize', { ...ASKED, snapshot: true, slices: true }, 'run-1');
      await restore('rb-1', { slices: [1] });
      Object.assign(org.row(idOf(5)) ?? {}, { Email: 'typed@example.com' });

      await restore('rb-2', { slices: [2] });

      expect(answer()).toMatchObject({ status: 'success', maskingLifted: false });
      expect(String(answer()?.message)).toContain('Contact 1 (Email)');
      expect(answer()?.maskingCounts).toMatchObject({ slicesBefore: true });
      expect(answer()?.maskingCounts).not.toHaveProperty('leftOut');
      expect(String(answer()?.message)).not.toContain('typed@example.com');
      // The panel says it in the language of the interface: no sentence of the log beside it.
      expect(last('notification')?.payload).toMatchObject({
        level: 'warning',
        restoreEnded: { maskingCounts: true },
      });
      expect(last('notification')?.payload.restoreEnded).not.toHaveProperty('notices');
      expect(await masked()).toContain('Contact.Email');

      await restore('rb-3', { rewriteAll: true });
      expect(answer()).toMatchObject({ status: 'success', maskingLifted: true });
      expect(await masked()).toEqual([]);
    });

    it('counts on the field the org lets no one write any more, says so of it alone, and offers no restore that would change nothing', async () => {
      const org = orgOf(contactsOf(250));
      await send('dataops:anonymize', { ...ASKED, snapshot: true, slices: true }, 'run-1');
      const { connection } = org;
      const describeNow = connection.describe as () => Promise<{ fields: Array<{ name: string }> }>;
      vi.mocked(getJsforceConnection).mockResolvedValue({
        ...connection,
        describe: async () => {
          const answer = await describeNow();
          const formula = { calculated: true, createable: false, updateable: false };
          return {
            ...answer,
            fields: answer.fields.map((f) => (f.name === 'Phone' ? { ...f, ...formula } : f)),
          };
        },
      } as never);

      const still = { fields: ['Contact.Phone'], leftOut: ['Contact.Phone'] };
      await restore('rb-1');
      expect(answer()).toMatchObject({ status: 'success', maskingLifted: false });
      expect(answer()?.maskingCounts).toEqual(still);
      expect(String(answer()?.message)).toContain(
        'for Contact.Phone. The org lets no one write Contact.Phone now',
      );
      expect(String(answer()?.message)).not.toContain('Write every row of the backup back');
      expect(await masked()).toEqual(['Contact.Phone']);

      await restore('rb-2', { rewriteAll: true });
      expect(answer()?.maskingCounts).toEqual(still);
    });

    it('leaves a field closed to its user since, named with every record, and the same restore puts it back once they may edit it', async () => {
      const org = orgOf(contactsOf(150));
      await send('dataops:anonymize', { ...ASKED, snapshot: true, slices: true }, 'run-1');
      vi.mocked(getJsforceConnection).mockResolvedValue(phoneClosed(org) as never);

      await restore('rb-1');
      expect(org.row(idOf(1))?.Email).toBe('person1@example.com');
      expect(answer()).toMatchObject({
        status: 'partial',
        totalRestored: 150,
        totalFailed: 0,
        valuesRefused: {
          total: 150,
          fields: [{ field: 'Phone', leftOut: 'notWritable', count: 150 }],
        },
        slices: [
          { index: 1, valuesRefused: 100 },
          { index: 2, valuesRefused: 50 },
        ],
        maskingLifted: false,
        maskingCounts: { fields: ['Contact.Phone'], refused: ['Contact.Phone'] },
      });
      expect(answer()?.maskingCounts).not.toHaveProperty('leftOut');
      expect(String(answer()?.message)).not.toContain('The org lets no one write');
      expect(await masked()).toEqual(['Contact.Phone']);

      vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
      await restore('rb-2');
      expect(answer()).toMatchObject({
        status: 'success',
        totalRestored: 150,
        maskingLifted: true,
      });
      expect(valuesOf(org.row(idOf(150)))).toEqual(valuesOf(contactsOf(150)[149]));
      expect(await masked()).toEqual([]);
    });

    it('counts it on for a field closed to its user that a slice put back before lacks, when the last one lacks nothing', async () => {
      const org = orgOf(contactsOf(150));
      await send('dataops:anonymize', { ...ASKED, snapshot: true, slices: true }, 'run-1');
      // The phones of the second slice are back already, given by hand.
      for (const row of contactsOf(150).slice(100)) {
        Object.assign(org.row(row.Id) ?? {}, { Phone: row.Phone });
      }
      vi.mocked(getJsforceConnection).mockResolvedValue(phoneClosed(org) as never);
      await restore('rb-1', { slices: [1] });

      await restore('rb-2', { slices: [2] });

      expect(answer()).toMatchObject({
        status: 'success',
        totalRestored: 50,
        maskingLifted: false,
        maskingCounts: { fields: ['Contact.Phone'], refused: ['Contact.Phone'] },
      });
      expect(answer()).not.toHaveProperty('valuesRefused');
      const said = String(answer()?.message);
      expect(said).toContain('still counts, for Contact.Phone of those records alone');
      expect(said).toContain(`the org does not hold every value kept: Contact.Phone: ${idOf(1)}`);
      expect(said).not.toContain(idOf(101));
      expect(await masked()).toEqual(['Contact.Phone']);
    });

    it('counts it on for a field its user reads masked now, in the slices put back before or in its own, and lifts it once the user reads it', async () => {
      const options: NonNullable<ConstructorParameters<typeof SlicedOrg>[1]> = { fields: FIELDS };
      // The second slice holds no phone: nothing of it is read masked.
      const org = new SlicedOrg(
        contactsOf(150).map((row, i) => (i < 100 ? row : { ...row, Phone: null })),
        options,
      );
      vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
      const phone = org.row(idOf(5))?.Phone;
      await send('dataops:anonymize', { ...ASKED, snapshot: true, slices: true }, 'run-1');
      await restore('rb-0', { slices: [1] });
      options.encryptedUnseen = ['Phone'];

      await restore('rb-1', { slices: [2] });
      expect(answer()).toMatchObject({
        status: 'success',
        maskingLifted: false,
        maskingCounts: { slicesBefore: true, readMasked: ['Contact.Phone'] },
      });
      expect(String(answer()?.message)).toContain('100 record(s) of the slices put back before');
      expect(String(answer()?.message)).not.toContain('another value');

      await restore('rb-2', { rewriteAll: true });
      expect(answer()).toMatchObject({
        status: 'success',
        maskingLifted: false,
        maskingCounts: { unproven: true, readMasked: ['Contact.Phone'] },
      });
      expect(String(answer()?.message)).toContain('Once that user has View Encrypted Data');
      expect(await masked()).toContain('Contact.Phone');

      options.encryptedUnseen = undefined;
      await restore('rb-3', { rewriteAll: true });
      expect(answer()).toMatchObject({ status: 'success', maskingLifted: true });
      expect(org.row(idOf(5))?.Phone).toBe(phone);
      expect(await masked()).toEqual([]);
    });

    it('lifts what a run stopped part way and the resume of it masked, once their one snapshot is back', async () => {
      let updates = 0;
      const org = orgOf(contactsOf(600), {
        afterUpdate: () => {
          updates += 1;
          if (updates === 1) registry.abort('run-1');
        },
      });
      const before = org.rows.map((row) => ({ ...row }));
      settings['backup.maxRecordsPerObject'] = 1000;
      await send('dataops:anonymize', { ...ASKED, snapshot: true }, 'run-1');
      expect(last('dataops:anonymize:response')?.payload).toMatchObject({ cancelled: true });
      await send('dataops:anonymize', { ...ASKED, resumeFrom: 'run-1' }, 'run-2');
      expect(last('dataops:anonymize:response')?.payload).toMatchObject({ status: 'success' });
      expect(await masked()).toContain('Contact.Email');

      await restore('rb-1', {}, 'run-1-snapshot');

      expect(answer()).toMatchObject({ status: 'success', maskingLifted: true });
      expect(String(answer()?.message)).toContain('The masking of run run-1 is lifted');
      for (const row of before) expect(valuesOf(org.row(row.Id))).toEqual(valuesOf(row));
      expect(await masked()).toEqual([]);
    });
  });

  describe('of an org whose contacts are its person accounts', () => {
    const SHARED: Record<string, string> = {
      FirstName: 'FirstName',
      LastName: 'LastName',
      Phone: 'Phone',
      Email: 'PersonEmail',
      MailingStreet: 'PersonMailingStreet',
      MailingCity: 'PersonMailingCity',
      MailingPostalCode: 'PersonMailingPostalCode',
    };
    const ACCOUNT_FIELDS = [
      'Id',
      'Name',
      'IsPersonAccount',
      'PersonContactId',
      'BillingStreet',
      ...Object.values(SHARED),
    ];

    /** Two orgs behind one connection: each contact is a view of the fields of its account. */
    function peopleOrg(count: number): { accounts: SlicedOrg; before: SlicedRow[] } {
      const people = contactsOf(count);
      const accounts = new SlicedOrg(
        people.map((person, i) => ({
          Id: `001${String(i + 1).padStart(12, '0')}AAA`,
          Name: `${String(person.FirstName)} ${String(person.LastName)}`,
          IsPersonAccount: true,
          PersonContactId: person.Id,
          BillingStreet: `${i + 1} rue Example`,
          ...Object.fromEntries(
            Object.entries(SHARED).map(([ofContact, ofAccount]) => [ofAccount, person[ofContact]]),
          ),
        })),
        { objectApiName: 'Account', fields: ACCOUNT_FIELDS },
      );
      const contacts = new SlicedOrg(people, { fields: FIELDS });
      contacts.rows.forEach((contact, i) => {
        for (const [ofContact, ofAccount] of Object.entries(SHARED)) {
          Object.defineProperty(contact, ofContact, {
            get: () => accounts.rows[i][ofAccount],
            set: (value: unknown) => {
              accounts.rows[i][ofAccount] = value;
            },
          });
        }
      });
      const on = (org: SlicedOrg) =>
        org.connection as {
          query: (soql: string, options?: unknown) => Promise<unknown>;
          describe: () => Promise<unknown>;
          sobject: () => unknown;
          request: (request: string | { url: string }) => Promise<unknown>;
        };
      const orgOfObject = (objectApiName: string | undefined): SlicedOrg =>
        objectApiName === 'Account' ? accounts : contacts;
      vi.mocked(getJsforceConnection).mockResolvedValue({
        ...contacts.connection,
        query: (soql: string, options?: unknown) =>
          on(orgOfObject(/ FROM (\w+)/.exec(soql)?.[1])).query(soql, options),
        describe: (objectApiName: string) => on(orgOfObject(objectApiName)).describe(),
        sobject: (objectApiName: string) => on(orgOfObject(objectApiName)).sobject(),
        request: (request: string | { url: string }) =>
          on(
            orgOfObject(JSON.stringify(request).includes('sObjects=Account') ? 'Account' : ''),
          ).request(request),
      } as never);
      return { accounts, before: accounts.rows.map((row) => ({ ...row })) };
    }

    const MASK = {
      orgId: 'org-1',
      templateId: 'tpl-gdpr-standard',
      objects: ['Contact', 'Account'],
      snapshot: true,
      slices: true,
    };

    it('puts back what each person was before the masking, the object masked last first', async () => {
      const { accounts, before } = peopleOrg(5);
      await send('dataops:anonymize', MASK, 'run-1');
      expect(last('dataops:anonymize:response')?.payload).toMatchObject({ status: 'success' });
      expect(accounts.rows[0].PersonEmail).not.toBe('person1@example.com');

      await send('dataops:rollback', { orgId: 'org-1', operationId: 'run-1' }, 'restore-1');

      expect(last('dataops:rollback:response')?.payload).toMatchObject({ status: 'success' });
      expect(accounts.rows).toEqual(before);
    });

    it('says what an account slice restored after the contacts left masked, and the restore it names puts it back', async () => {
      const { accounts, before } = peopleOrg(5);
      await send('dataops:anonymize', MASK, 'run-1');
      await send(
        'dataops:rollback',
        { orgId: 'org-1', operationId: 'run-1', slices: [1] },
        'restore-1',
      );
      expect(String(last('dataops:rollback:response')?.payload.message)).not.toContain('slice');
      expect(last('dataops:rollback:response')?.payload).not.toHaveProperty('maskingLifted');

      await send(
        'dataops:rollback',
        { orgId: 'org-1', operationId: 'run-1', slices: [2] },
        'restore-2',
      );
      const said = String(last('dataops:rollback:response')?.payload.message);
      expect(said).toContain('slice 2 of Account');
      expect(said).toContain('Restore slice 1 of Contact after it');
      // The page reads what a restore left only from a notification.
      expect(last('notification')?.payload).toMatchObject({
        level: 'warning',
        restoreEnded: {
          leftMasked: {
            objectApiName: 'Account',
            slices: [2],
            after: { objectApiName: 'Contact', slices: [1] },
          },
        },
      });
      expect(last('dataops:rollback:response')?.payload).toMatchObject({ maskingLifted: false });

      await send(
        'dataops:rollback',
        { orgId: 'org-1', operationId: 'run-1', slices: [1] },
        'restore-3',
      );
      expect(accounts.rows).toEqual(before);
      // The accounts' backup holds the masked names: their contacts' says what they were.
      expect(last('dataops:rollback:response')?.payload).toMatchObject({ maskingLifted: true });
    });
  });

  it('offers no resume of a masking of whole objects whose records were put back since: the next run masks them all', async () => {
    let updates = 0;
    const org = orgOf(contactsOf(600), {
      afterUpdate: () => {
        updates += 1;
        if (updates === 1) registry.abort('run-1');
      },
    });
    const MASK = { orgId: 'org-1', templateId: 'tpl-gdpr-standard', objects: ['Contact'] };
    const inClear = (): number =>
      org.rows.filter((row) => String(row.Email).endsWith('@example.com')).length;

    await send('dataops:anonymize', { ...MASK, snapshot: true }, 'run-1');
    await send('dataops:anonymize:coverage', MASK, 'cov-1');
    expect(last('dataops:anonymize:coverage:response')?.payload.checkpoint).toMatchObject({
      id: 'run-1',
    });
    expect(inClear()).toBe(400);

    await send('dataops:rollback', { orgId: 'org-1', operationId: 'run-1-snapshot' }, 'restore-1');
    expect(inClear()).toBe(600);
    expect(String(last('dataops:rollback:response')?.payload.message)).toContain(
      'where a masking of these records had stopped is forgotten',
    );

    await send('dataops:anonymize:coverage', MASK, 'cov-2');
    expect(last('dataops:anonymize:coverage:response')?.payload.checkpoint).toBeUndefined();
    await send('dataops:anonymize', { ...MASK, resumeFrom: 'run-1' }, 'run-2');
    expect(last('dataops:error')?.payload).toMatchObject({ code: 'NOTHING_TO_RESUME' });
    expect(inClear()).toBe(600);

    await send('dataops:anonymize', MASK, 'run-3');
    expect(last('dataops:anonymize:response')?.payload).toMatchObject({ status: 'success' });
    expect(inClear()).toBe(0);
  });

  const WHOLE = { orgId: 'org-1', templateId: 'tpl-gdpr-standard', objects: ['Contact'] };

  /** The contacts that hold the address they had. */
  function addressesInClear(org: SlicedOrg): number {
    return org.rows.filter((row) => String(row.Email).endsWith('@example.com')).length;
  }

  it('keeps the resume of a masking of whole objects when what is put back lies past where it stopped', async () => {
    let updates = 0;
    const org = orgOf(contactsOf(600), {
      afterUpdate: () => {
        updates += 1;
        if (updates === 1) registry.abort('run-1');
      },
    });
    await send('dataops:anonymize', WHOLE, 'run-1');
    await send('backup:execute', { orgId: 'org-1', objects: ['Contact'] }, 'bk-1');
    Object.assign(org.row(idOf(500)) as SlicedRow, { Email: 'changed@example.org' });

    await send('dataops:rollback', { orgId: 'org-1', operationId: 'bk-1' }, 'restore-1');

    expect(org.row(idOf(500))?.Email).toBe('person500@example.com');
    expect(String(last('dataops:rollback:response')?.payload.message)).not.toContain('forgotten');
    await send('dataops:anonymize', { ...WHOLE, resumeFrom: 'run-1' }, 'run-2');
    expect(last('dataops:anonymize:response')?.payload).toMatchObject({ status: 'success' });
    expect(addressesInClear(org)).toBe(0);
  });

  it('keeps the resume of a masking of whole objects when only fields it does not mask are put back', async () => {
    let updates = 0;
    const org = orgOf(contactsOf(600), {
      afterUpdate: () => {
        updates += 1;
        if (updates === 1) registry.abort('run-1');
      },
    });
    await send('dataops:anonymize', WHOLE, 'run-1');
    await send('backup:execute', { orgId: 'org-1', objects: ['Contact'] }, 'bk-1');
    Object.assign(org.row(idOf(3)) as SlicedRow, { Department: 'Changed' });

    await send('dataops:rollback', { orgId: 'org-1', operationId: 'bk-1' }, 'restore-1');

    expect(org.row(idOf(3))?.Department).toBe('Unmasked');
    expect(String(last('dataops:rollback:response')?.payload.message)).not.toContain('forgotten');
    await send('dataops:anonymize', { ...WHOLE, resumeFrom: 'run-1' }, 'run-2');
    expect(last('dataops:anonymize:response')?.payload).toMatchObject({ status: 'success' });
    expect(addressesInClear(org)).toBe(0);
  });

  describe('put back from another backup while a masking in slices is open', () => {
    const MASK = { ...WHOLE, snapshot: true, slices: true };

    /** Back 2,500 contacts up as `bk-1`, as they are. */
    async function backedUp(org: SlicedOrg): Promise<void> {
      settings['backup.maxRecordsPerObject'] = 5000;
      await send('backup:execute', { orgId: 'org-1', objects: ['Contact'] }, 'bk-1');
      expect(last('dataops:backup:response')?.payload).toMatchObject({
        totalRecords: org.rows.length,
      });
      settings['backup.maxRecordsPerObject'] = 1000;
    }

    async function resumed(): Promise<Record<string, unknown> | undefined> {
      await send('dataops:anonymize', { ...MASK, resumeFrom: 'run-1' }, 'run-2');
      return last('dataops:anonymize:response')?.payload;
    }

    /** What the coverage says a resume does, and the set left open. */
    async function coverage(): Promise<Record<string, unknown> | undefined> {
      await send('dataops:anonymize:coverage', WHOLE, 'cov-1');
      return last('dataops:anonymize:coverage:response')?.payload;
    }

    it('are masked again by its resume, which its dry run and the result of the restore say', async () => {
      const org = orgOf(contactsOf(2500));
      await backedUp(org);
      await send('dataops:anonymize', { ...MASK, maxRequests: 12 }, 'run-1');
      expect(new BackupSetStore(config).get('run-1')?.state).toBe('open');
      const masked = 2500 - addressesInClear(org);
      expect(masked).toBe(1000);

      await send('dataops:rollback', { orgId: 'org-1', operationId: 'bk-1' }, 'restore-1');

      expect(addressesInClear(org)).toBe(2500);
      expect(String(last('dataops:rollback:response')?.payload.message)).toContain(
        'the masking in slices run-1 is still open, and 1000 of the records it had handled ' +
          'hold their values again: sandforge dataops anonymize, run again as it was with ' +
          '--resume, masks them, and with --abandon leaves them as they are now',
      );
      expect(await coverage()).toMatchObject({
        sliceSet: { setId: 'run-1', putBack: 1000 },
        checkpoint: { objects: [{ objectApiName: 'Contact', putBack: 1000, toRetry: 0 }] },
      });

      expect(await resumed()).toMatchObject({ status: 'success', recordsNotMasked: 0 });
      expect(addressesInClear(org)).toBe(0);
      const set = new BackupSetStore(config).get('run-1');
      expect(set?.state).toBe('done');
      expect(set?.objects[0]?.slices.map((slice) => [slice.masked, slice.putBack])).toEqual([
        [1000, undefined],
        [1000, undefined],
        [500, undefined],
      ]);
    });

    it('are those before where it stopped in a slice, and no other', async () => {
      let updates = 0;
      const org = orgOf(contactsOf(2500), {
        afterUpdate: () => {
          updates += 1;
          if (updates === 7) registry.abort('run-1');
        },
      });
      await backedUp(org);
      await send('dataops:anonymize', MASK, 'run-1');
      expect(2500 - addressesInClear(org)).toBe(1400);

      await send('dataops:rollback', { orgId: 'org-1', operationId: 'bk-1' }, 'restore-1');

      const slices = new BackupSetStore(config).get('run-1')?.objects[0]?.slices;
      expect(slices?.map((slice) => [slice.state, slice.putBack])).toEqual([
        ['masked', 1000],
        ['masking', 400],
      ]);
      expect(await resumed()).toMatchObject({ status: 'success', recordsNotMasked: 0 });
      expect(addressesInClear(org)).toBe(0);
    });

    it('are the deleted ones too past where it stopped in a slice, whose snapshot never held them', async () => {
      let updates = 0;
      const org = orgOf(contactsOf(2500), {
        afterUpdate: () => {
          updates += 1;
          if (updates === 7) registry.abort('run-1');
        },
      });
      await backedUp(org);
      org.delete(idOf(1900));
      await send('dataops:anonymize', MASK, 'run-1');
      const inProgress = new BackupSetStore(config).get('run-1')?.objects[0]?.slices[1];
      expect(inProgress).toMatchObject({ state: 'masking', masked: 400 });

      await send('dataops:rollback', { orgId: 'org-1', operationId: 'bk-1' }, 'restore-1');
      expect(org.row(idOf(1900))?.Email).toBe('person1900@example.com');

      expect(await resumed()).toMatchObject({ status: 'success', recordsNotMasked: 0 });
      expect(org.row(idOf(1900))?.Email).not.toBe('person1900@example.com');
      expect(addressesInClear(org)).toBe(0);
      expect(new BackupSetStore(config).get('run-1')?.state).toBe('done');
    });

    it('are said, not masked, when a masking held to a filter never read them: a new run under it masks them', async () => {
      const org = orgOf(contactsOf(2500));
      const FILTERED = { ...MASK, where: "LastName LIKE 'Even%'" };
      const evenInClear = (): string[] =>
        org.rows
          .filter((row) => Number(row.Id.slice(3, 15)) % 2 === 0)
          .filter((row) => String(row.Email).endsWith('@example.com'))
          .map((row) => row.Id);
      await backedUp(org);
      org.delete(idOf(4));
      org.delete(idOf(5));
      await send('dataops:anonymize', { ...FILTERED, maxRequests: 12 }, 'run-1');
      expect(new BackupSetStore(config).get('run-1')?.objects[0]?.slices).toHaveLength(1);

      await send('dataops:rollback', { orgId: 'org-1', operationId: 'bk-1' }, 'restore-1');

      const said = String(last('dataops:rollback:response')?.payload.message);
      expect(said).toContain('1000 of the records it had handled hold their values again');
      expect(said).toContain(
        '2 Contact records came back from the recycle bin that the masking in slices run-1, held ' +
          'to a filter, never read: its resume leaves them as they are, and once it is done, a ' +
          'new run with the same filter masks those the filter keeps',
      );
      // The page reads what a restore left only from a notification.
      expect(last('notification')?.payload).toMatchObject({ level: 'warning' });

      await send('dataops:anonymize', { ...FILTERED, resumeFrom: 'run-1' }, 'run-2');
      expect(last('dataops:anonymize:response')?.payload).toMatchObject({ status: 'success' });
      expect(new BackupSetStore(config).get('run-1')?.state).toBe('done');
      expect(evenInClear()).toEqual([idOf(4)]);

      await send('dataops:anonymize', FILTERED, 'run-3');
      expect(last('dataops:anonymize:response')?.payload).toMatchObject({ status: 'success' });
      expect(evenInClear()).toEqual([]);
    });

    it('are left out when only fields it does not mask are put back', async () => {
      const org = orgOf(contactsOf(2500));
      await send('dataops:anonymize', { ...MASK, maxRequests: 12 }, 'run-1');
      settings['backup.maxRecordsPerObject'] = 5000;
      await send('backup:execute', { orgId: 'org-1', objects: ['Contact'] }, 'bk-1');
      Object.assign(org.row(idOf(3)) as SlicedRow, { Department: 'Changed' });

      await send('dataops:rollback', { orgId: 'org-1', operationId: 'bk-1' }, 'restore-1');

      expect(org.row(idOf(3))?.Department).toBe('Unmasked');
      expect(String(last('dataops:rollback:response')?.payload.message)).not.toContain('open');
      expect(new BackupSetStore(config).get('run-1')?.objects[0]?.slices[0]).not.toHaveProperty(
        'putBack',
      );
    });

    it('are the deleted ones brought back too, with the values the masking never read', async () => {
      const org = orgOf(contactsOf(2500));
      await backedUp(org);
      org.delete(idOf(5));
      org.delete(idOf(2500));
      await send('dataops:anonymize', MASK, 'run-0');
      expect(new BackupSetStore(config).get('run-0')?.state).toBe('done');
      // The next masking is stopped, and the backup put back over it.
      await send('dataops:anonymize', { ...MASK, maxRequests: 12 }, 'run-1');
      for (const row of org.rows) Object.assign(row, { Email: `kept-${row.Id}@example.org` });

      await send('dataops:rollback', { orgId: 'org-1', operationId: 'bk-1' }, 'restore-1');
      expect(org.row(idOf(5))?.Email).toBe('person5@example.com');

      expect(await resumed()).toMatchObject({ status: 'success' });
      expect(org.row(idOf(5))?.Email).not.toBe('person5@example.com');
      expect(org.row(idOf(2500))?.Email).not.toBe('person2500@example.com');
      expect(addressesInClear(org)).toBe(0);
    });

    it('stop the restore before they are written when the disk cannot keep which they are', async () => {
      const org = orgOf(contactsOf(2500));
      await backedUp(org);
      await send('dataops:anonymize', { ...MASK, maxRequests: 12 }, 'run-1');
      const set = files.set.bind(files);
      const full = vi.spyOn(files, 'set').mockImplementation((file, content) => {
        if (file.includes('_refused_')) throw new Error('ENOSPC: no space left on device');
        return set(file, content);
      });

      await send('dataops:rollback', { orgId: 'org-1', operationId: 'bk-1' }, 'restore-1');
      full.mockRestore();

      expect(String(last('dataops:error')?.payload.message)).toMatch(
        /masking in slices run-1 is still open.*could not be noted — ENOSPC.*restore again/,
      );
      expect(addressesInClear(org)).toBe(1500);
    });
  });

  it('keeps with a set of slices that it was read as a user without View All Data, asked once and counted, and lists the set so', async () => {
    const org = orgOf(contactsOf(2500));
    // The connection the handler is given, its user without View All Data.
    const connection = org.connection as unknown as {
      query: (soql: string, options?: unknown) => Promise<unknown>;
    };
    vi.mocked(getJsforceConnection).mockResolvedValue(connection as never);
    const query = connection.query;
    let asked = 0;
    connection.query = (soql, options) => {
      if (soql !== 'SELECT PermissionsViewAllData FROM UserPermissionAccess') {
        return query(soql, options);
      }
      asked += 1;
      return Promise.resolve({
        records: [{ PermissionsViewAllData: false }],
        done: true,
        totalSize: 1,
      });
    };

    await send('backup:execute', { orgId: 'org-1', objects: ['Contact'], slices: true }, 'bk-1');

    expect(asked).toBe(1);
    // The slices' reads, page by page, and the read of who the set read the org as.
    const reads = org.journal.filter(
      (call) =>
        (call.kind === 'query' || call.kind === 'queryMore') &&
        call.soql !== 'SELECT Id FROM Organization',
    ).length;
    expect(last('dataops:backup:response')?.payload).toMatchObject({
      readAs: { viewAllData: false },
      slices: { requestsSpent: reads + 1 },
    });
    expect(new BackupSetStore(config).get('bk-1')?.readAs).toEqual({ viewAllData: false });
    await send('backup:list', { orgId: 'org-1' }, 'list-1');
    const { sets } = last('backup:list:result')?.payload as { sets: unknown[] };
    expect(sets).toContainEqual(
      expect.objectContaining({ setId: 'bk-1', readAs: { viewAllData: false } }),
    );
  });

  it('backs up an object past one snapshot in slices, lists the set as one entry, and restores it with nothing to write', async () => {
    const org = orgOf(contactsOf(2500));

    await send('backup:execute', { orgId: 'org-1', objects: ['Contact'], slices: true }, 'bk-1');

    expect(last('dataops:backup:response')?.payload).toMatchObject({
      status: 'completed',
      totalRecords: 2500,
      slices: { setId: 'bk-1', state: 'done', slicesLeft: false },
    });
    await send('backup:list', { orgId: 'org-1' }, 'list-1');
    const list = last('backup:list:result')?.payload as {
      backups: unknown[];
      sets: Array<{ setId: string; kind: string; slices: unknown[]; totalRecords: number }>;
    };
    expect(list.backups).toEqual([]);
    expect(list.sets).toEqual([
      expect.objectContaining({ setId: 'bk-1', kind: 'backup', totalRecords: 2500 }),
    ]);
    expect(list.sets[0].slices).toHaveLength(3);

    org.journal.length = 0;
    await send('dataops:rollback', { orgId: 'org-1', operationId: 'bk-1' }, 'restore-1');
    expect(last('dataops:rollback:response')?.payload).toMatchObject({
      totalRestored: 0,
      totalUnchanged: 2500,
    });
    expect(org.journal.some((c) => c.kind === 'upsert')).toBe(false);
  });

  /** Backs contacts up in slices of 1,000, `at` met as the second is read; its notification and answer. */
  async function backedUpUntil(at: () => void): Promise<[unknown, unknown]> {
    const org = orgOf(contactsOf(2500));
    let met = false;
    vi.mocked(getJsforceConnection).mockResolvedValue({
      ...org.connection,
      query: async (soql: string, options?: unknown) => {
        if (!met && soql.includes(idOf(1000))) {
          met = true;
          at();
        }
        return (org.connection.query as (s: string, o?: unknown) => Promise<unknown>)(
          soql,
          options,
        );
      },
    } as never);
    await send('backup:execute', { orgId: 'org-1', objects: ['Contact'], slices: true }, 'bk-1');
    return [last('notification')?.payload, last('dataops:backup:response')?.payload];
  }

  it('says a backup in slices its user stopped keeps what it had read, with what the panel words it by', async () => {
    const [notified, answer] = await backedUpUntil(() => registry.abort('bk-1'));

    expect(answer).toMatchObject({ status: 'partial', totalRecords: 1000, partial: true });
    expect(notified).toMatchObject({
      level: 'warning',
      title: 'Backup',
      message:
        'The backup in slices was cancelled. Set bk-1 holds 1000 record(s) in 1 slice(s), listed ' +
        'as partial.',
      code: 'BACKUP_CANCELLED',
      params: { count: 1000, formatted: 1000, slices: 1 },
    });
  });

  it('says why a backup in slices the org refused stopped, and never that it was to mask', async () => {
    const [notified] = await backedUpUntil(() => {
      throw new Error('INSUFFICIENT_ACCESS: no read');
    });

    expect(notified).toMatchObject({
      message:
        'The next slice of Contact was not taken (INSUFFICIENT_ACCESS: no read): the backup ' +
        'stopped there. Set bk-1 holds 1000 record(s) in 1 slice(s), listed as partial.',
      code: 'BACKUP_SLICE_NOT_TAKEN',
      params: { object: 'Contact', said: 'INSUFFICIENT_ACCESS: no read', count: 1000, slices: 1 },
    });
  });

  it('says a backup in slices stopped at a slice the org never reads in time, and the setting that makes them smaller', async () => {
    orgOf(contactsOf(1500), { timeoutAbove: 100 });

    await send('backup:execute', { orgId: 'org-1', objects: ['Contact'], slices: true }, 'bk-1');

    expect(last('notification')?.payload).toMatchObject({
      message: expect.stringMatching(
        /^The org would not read a slice of Contact in time, even halved 3 times \(.+\): the backup stopped there\. Lower sandforge\.backup\.maxRecordsPerObject to take smaller slices\. Set bk-1 holds 0 record/,
      ) as unknown,
      code: 'BACKUP_READ_TOO_HEAVY',
      params: { object: 'Contact', halved: 3, count: 0, slices: 0 },
    });
  });

  it.each(['stopped', 'cut off'])(
    'takes up again the slices a restore %s part way put back without a field closed to its user, until that field is back too',
    async (how) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      onTestFinished(() => void vi.useRealTimers());
      settings['backup.maxRecordsPerObject'] = 100;
      const rows = contactsOf(150);
      const org = orgOf(rows);
      await send('backup:execute', { orgId: 'org-1', objects: ['Contact'], slices: true }, 'bk-1');
      for (const row of org.rows) Object.assign(row, { Phone: 'changed', FirstName: 'changed' });
      const restore = (id: string) =>
        send('dataops:rollback', { orgId: 'org-1', operationId: 'bk-1' }, id);
      const answer = () => last('dataops:rollback:response')?.payload;
      const slices = () => new BackupSetStore(config).get('bk-1')?.objects[0].slices ?? [];
      const closed = phoneClosed(org);
      const second = idOf(101);
      const query = closed.query as (soql: string, options?: unknown) => Promise<unknown>;
      const sobject = closed.sobject as (name: string) => {
        upsert: (sent: SlicedRow[], ...more: unknown[]) => Promise<unknown>;
      };
      vi.mocked(getJsforceConnection).mockResolvedValue({
        ...closed,
        query: async (soql: string, options?: unknown) => {
          if (how === 'stopped' && soql.includes('IsDeleted = true') && soql.includes(second)) {
            registry.abort('rb-1');
          }
          return query(soql, options);
        },
        sobject: (name: string) => ({
          ...sobject(name),
          upsert: async (sent: SlicedRow[], ...more: unknown[]) => {
            if (sent.some(({ Id }) => Id === second)) throw new Error('ECONNRESET');
            return sobject(name).upsert(sent, ...more);
          },
        }),
      } as never);

      await restore('rb-1');
      expect(org.row(idOf(5))).toMatchObject({ FirstName: 'First5', Phone: 'changed' });
      expect(org.row(second)?.FirstName).toBe('changed');
      expect(slices()[0]).toMatchObject({ state: 'restored', restoredBut: { fields: ['Phone'] } });
      expect(slices()[0]).not.toHaveProperty('restoredAt');
      expect(slices()[1]).not.toHaveProperty('restoredBut');

      vi.mocked(getJsforceConnection).mockResolvedValue(closed as never);
      if (how === 'cut off') {
        // The org may still be running the call nobody answered: it is waited for.
        await restore('rb-too-soon');
        expect(last('dataops:error')?.payload).toMatchObject({ code: 'RESTORE_CALL_UNDERWAY' });
        expect(org.row(second)?.FirstName).toBe('changed');
        vi.setSystemTime(Date.now() + 11 * 60_000);
      }

      // The same line names the records of both slices.
      await restore('rb-2');
      expect(answer()).toMatchObject({
        status: 'partial',
        totalRestored: 50,
        valuesRefused: { total: 150, fields: [{ field: 'Phone', leftOut: 'notWritable' }] },
        slices: [
          { index: 1, unchanged: 100, valuesRefused: 100 },
          { index: 2, restored: 50, valuesRefused: 50 },
        ],
      });

      // And puts the field back in both, once the user may edit it.
      vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
      await restore('rb-3');
      expect(answer()).toMatchObject({ status: 'success', totalRestored: 150 });
      for (const row of rows) expect(valuesOf(org.row(row.Id))).toEqual(valuesOf(row));
      expect(slices().every((slice) => slice.restoredAt && !slice.restoredBut)).toBe(true);
    },
  );

  it('notes a slice restored whole when the fields closed to its user hold the values of the backup', async () => {
    const org = orgOf(contactsOf(3));
    await send('backup:execute', { orgId: 'org-1', objects: ['Contact'], slices: true }, 'bk-1');
    Object.assign(org.row(idOf(2)) ?? {}, { FirstName: 'changed' });
    vi.mocked(getJsforceConnection).mockResolvedValue(phoneClosed(org) as never);

    await send('dataops:rollback', { orgId: 'org-1', operationId: 'bk-1' }, 'rb-1');

    expect(last('dataops:rollback:response')?.payload).toMatchObject({ status: 'success' });
    const [slice] = new BackupSetStore(config).get('bk-1')?.objects[0].slices ?? [];
    expect(slice).toMatchObject({ state: 'restored', restoredAt: expect.any(String) });
    expect(slice).not.toHaveProperty('restoredBut');
  });

  it('says of each slice of a set how many of its records came back from the recycle bin', async () => {
    const org = orgOf(contactsOf(2500));
    await send('backup:execute', { orgId: 'org-1', objects: ['Contact'], slices: true }, 'bk-1');
    for (const n of [5, 6, 2500]) org.delete(idOf(n));

    await send('dataops:rollback', { orgId: 'org-1', operationId: 'bk-1' }, 'restore-1');

    expect(last('dataops:rollback:response')?.payload).toMatchObject({
      status: 'success',
      totalRestored: 0,
      totalBroughtBack: 3,
      slices: [
        { index: 1, restored: 0, unchanged: 1000, broughtBack: 2 },
        { index: 2, restored: 0, unchanged: 1000 },
        { index: 3, restored: 0, unchanged: 500, broughtBack: 1 },
      ],
    });
    expect((last('dataops:rollback:response')?.payload.slices as object[])[1]).not.toHaveProperty(
      'broughtBack',
    );
  });

  it('refuses to delete a slice alone, and deletes a set whole: its slices, their files, its manifest', async () => {
    orgOf(contactsOf(2500));
    await send('backup:execute', { orgId: 'org-1', objects: ['Contact'], slices: true }, 'bk-1');

    await send('backup:delete', { orgId: 'org-1', operationIds: ['bk-1-s0002'] }, 'del-1');
    expect(last('dataops:error')?.payload).toMatchObject({ code: 'SLICE_DELETE_ALONE' });
    expect(config.get('backup:bk-1-s0002')).toBeDefined();

    await send('backup:delete', { orgId: 'org-1', operationIds: ['bk-1'] }, 'del-2');
    expect(last('backup:delete:result')?.payload).toEqual({ orgId: 'org-1', deleted: ['bk-1'] });
    expect(config.getKeysByPrefix('backup:bk-1')).toEqual([]);
    expect(new BackupSetStore(config).get('bk-1')).toBeUndefined();
    expect([...files.keys()].filter((f) => f.includes('bk-1'))).toEqual([]);
  });

  it('sweeps later the list of the rows a slice was refused, when its removal with the set is refused', async () => {
    orgOf(contactsOf(2500));
    await send('backup:execute', { orgId: 'org-1', objects: ['Contact'], slices: true }, 'bk-1');
    const side = path.join('/storage', 'backups', `bk-1-s0002__${refusedSideOf('Contact')}.ndjson`);
    files.set(side, '{"Id":"003"}\n');
    // Held open by another process.
    const remove = files.delete.bind(files);
    const held = vi.spyOn(files, 'delete').mockImplementation((p) => {
      if (p === side) throw new Error('EBUSY: resource busy or locked');
      return remove(p);
    });

    await send('backup:delete', { orgId: 'org-1', operationIds: ['bk-1'] }, 'del-1');

    expect([...files.keys()]).toEqual([side]);
    held.mockRestore();
    await handler.sweepBackupFiles(Date.now() + 2 * 24 * 60 * 60_000);
    expect([...files.keys()]).toEqual([]);
    expect(config.getKeysByPrefix('backupUnlisted:')).toEqual([]);
  });

  it('expires a set whole by when it last moved, an open one among them', async () => {
    settings['backup.maxAgeDays'] = 1;
    orgOf(contactsOf(2500));
    await handler.swept();
    // The retention takes what was taken since it first ran here.
    config.set('backupRetention:since', '2026-11-01T00:00:00.000Z');
    await send('backup:execute', { orgId: 'org-1', objects: ['Contact'], slices: true }, 'bk-1');
    const sets = new BackupSetStore(config);
    const set = sets.get('bk-1');
    if (!set) throw new Error('no set');
    sets.save({ ...set, state: 'open', lastActivityAt: '2026-11-10T00:00:00.000Z' });

    await handler.sweepBackupFiles(Date.parse('2026-11-14T00:00:00.000Z'));

    expect(sets.get('bk-1')).toBeUndefined();
    expect(config.getKeysByPrefix('backup:bk-1')).toEqual([]);
    expect(deps.log).toHaveBeenCalledWith(
      '[INFO] Deleted set of slices bk-1: last moved more than 1 day(s) ago, its run left open and now over',
    );
  });

  it('backs up each object under its filter, keeps the filter, and a masking coverage counts it under the filter, without its values (T14)', async () => {
    const org = orgOf(contactsOf(10));

    await send(
      'backup:execute',
      { orgId: 'org-1', objects: ['Contact'], wheres: { contact: "LastName LIKE 'Even%'" } },
      'bk-1',
    );

    expect(org.journal.find((c) => c.kind === 'query')?.soql).toContain(
      "FROM Contact WHERE (LastName LIKE 'Even%')",
    );
    expect(config.get('backup:bk-1')).toMatchObject({
      totalRecords: 5,
      objects: [{ objectApiName: 'Contact', where: "LastName LIKE 'Even%'" }],
    });
    await send(
      'dataops:anonymize:coverage',
      { orgId: 'org-1', templateId: 'tpl-gdpr-standard', objects: ['Contact'] },
      'cov-1',
    );
    expect(
      (last('dataops:anonymize:coverage:response')?.payload.objects as unknown[])[0],
    ).toMatchObject({
      // The count its list gives of it: it read 0, of a backup that holds 5.
      backedUp: 5,
      filtered: true,
      underFilter: { condition: "LastName LIKE '…'" },
    });
    await send('backup:list', { orgId: 'org-1' }, 'list-1');
    expect(last('backup:list:result')?.payload.backups).toMatchObject([
      { totalRecords: 5, objectResults: [{ objectApiName: 'Contact', recordCount: 5 }] },
    ]);
    await send(
      'dataops:anonymize:coverage',
      {
        orgId: 'org-1',
        templateId: 'tpl-gdpr-standard',
        objects: ['Contact'],
        where: "LastName LIKE 'Even%'",
      },
      'cov-2',
    );
    expect(
      (last('dataops:anonymize:coverage:response')?.payload.objects as unknown[])[0],
    ).toMatchObject({
      count: 5,
      backedUp: 5,
    });
  });

  it('refuses a filter on an object the backup does not read, and one that does more than filter (T14)', async () => {
    const org = orgOf(contactsOf(3));

    await send(
      'backup:execute',
      { orgId: 'org-1', objects: ['Contact'], wheres: { Lead: "Status = 'Open'" } },
      'bk-1',
    );
    expect(last('dataops:error')?.payload).toMatchObject({ code: 'INVALID_PAYLOAD' });
    await send(
      'backup:execute',
      { orgId: 'org-1', objects: ['Contact'], wheres: { Contact: 'Name = null LIMIT 1' } },
      'bk-2',
    );
    expect(last('dataops:error')?.payload).toMatchObject({ code: 'INVALID_PAYLOAD' });
    expect(org.journal).toEqual([]);
  });
});
