import type { Connection } from 'jsforce';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import { BulkDataWriter } from '../sync/BulkDataWriter.js';
import { createBulkDmlWriter } from './BulkDmlWriterAdapter.js';
import { SasPathGuard, findRepoRoot } from './SasPathGuard.js';
import { SasReferenceIdMappingStore } from './SasReferenceIdMappingStore.js';
import {
  FrozenDatasetLoader,
  FrozenLoadCancelledError,
  type FrozenDatasetLoaderDeps,
} from './FrozenDatasetLoader.js';
import { FROZEN_EARLIER_LOAD_OPEN, FrozenEarlierLoadOpenError } from './earlierLoadOpen.js';
import type { FrozenDataset } from './types.js';
import type { FrozenDmlWriter, TargetObjectDescribe } from './loadTypes.js';

/**
 * A load killed during a call, then the next load of the sas into the same
 * org, through the real journal, the real adapter and the real batch writer,
 * on an org that keeps every record it was sent: the call's records are in it,
 * and their ids never came back. Run before the guard, a reload purged what
 * the killed load's journal named and wrote the dataset again: the call's
 * contacts were in the org twice.
 */

const repoRoot = findRepoRoot(process.cwd());
const tmpDirs: string[] = [];

afterEach(() => {
  vi.resetModules();
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop() as string, { recursive: true, force: true });
  }
});

/** An account and four contacts: the account's call, then two calls of two contacts. */
function dataset(): FrozenDataset {
  return {
    datasetVersion: '1.0.0',
    objects: [
      {
        objectApiName: 'Account',
        records: [{ referenceId: 'Account-000001', fields: { Name: 'Anon Account' } }],
      },
      {
        objectApiName: 'Contact',
        records: [1, 2, 3, 4].map((n) => ({
          referenceId: `Contact-00000${n}`,
          fields: { LastName: `Doe ${n}`, AccountId: 'Account-000001' },
        })),
      },
    ],
    recordTypes: {},
    personContactSidecar: [],
  };
}

const DESCRIBES: Record<string, TargetObjectDescribe> = {
  Account: {
    name: 'Account',
    fields: [{ name: 'Name', type: 'string', createable: true, nillable: false }],
  },
  Contact: {
    name: 'Contact',
    fields: [
      { name: 'LastName', type: 'string', createable: true, nillable: false },
      {
        name: 'AccountId',
        type: 'reference',
        createable: true,
        nillable: true,
        referenceTo: ['Account'],
      },
    ],
  },
} as unknown as Record<string, TargetObjectDescribe>;

/** The org's records, by object: what each call created, the call killed included. */
type OrgTable = Map<string, Array<{ Id: string; name: string }>>;

/**
 * The real adapter and batch writer, two rows a call, on an org that keeps
 * what each call creates; its `hangsAt`-th call creates its records and never
 * answers: the process killed then. Each call `breaks` names creates them, and
 * its connection is reset before its answer comes back.
 */
function writerOver(
  table: OrgTable,
  hangsAt?: number,
  breaks: (call: number) => boolean = () => false,
): FrozenDmlWriter & { creates: number } {
  let calls = 0;
  let made = 0;
  const counted = { creates: 0 };
  const writer = createBulkDmlWriter(
    new BulkDataWriter({
      connection: {
        sobject: (objectApiName: string) => ({
          create: (rows: Array<Record<string, unknown>>) => {
            calls++;
            counted.creates++;
            const prefix = objectApiName === 'Account' ? '001' : '003';
            const created = rows.map((row) => ({
              Id: `${prefix}${String(++made).padStart(12, '0')}AAA`,
              name: String(row.LastName ?? row.Name),
            }));
            table.set(objectApiName, [...(table.get(objectApiName) ?? []), ...created]);
            if (calls === hangsAt) return new Promise(() => undefined);
            if (breaks(calls)) {
              return Promise.reject(
                Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
              );
            }
            return Promise.resolve(created.map(({ Id }) => ({ success: true, id: Id })));
          },
          destroy: (ids: string[]) => {
            table.set(
              objectApiName,
              (table.get(objectApiName) ?? []).filter(({ Id }) => !ids.includes(Id)),
            );
            return Promise.resolve(ids.map((id) => ({ success: true, id })));
          },
        }),
      } as unknown as Connection,
      bulkExecutor: new BulkApiExecutor(200),
      bulkManager: new BulkApiManager(),
      retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
      onProgress: () => undefined,
      log: () => undefined,
    }),
    2,
  );
  // Onto the count, never the other way: a getter is copied as its value then.
  return Object.assign(counted, writer);
}

function depsOf(
  writer: FrozenDmlWriter,
  mappingStore: SasReferenceIdMappingStore,
): FrozenDatasetLoaderDeps {
  return {
    orgAccess: {
      query: vi.fn(async () => []),
      describe: vi.fn(async (_org: string, objectApiName: string) => {
        const describe = DESCRIBES[objectApiName];
        if (!describe) throw new Error(`sObject ${objectApiName} not found`);
        return describe;
      }),
      picklistValues: vi.fn(async () => []),
    },
    writer,
    guard: new ProductionGuard(),
    mockDetector: { areCalloutsMocked: vi.fn(async () => true) },
    recordTypeResolver: { resolveByDeveloperName: vi.fn(async () => '012RT-RESOLVED') },
    mappingStore,
    sasGuard: new SasPathGuard(repoRoot),
  };
}

/** The store of the sas, as another process reads it once this one is killed. */
async function storeAfterTheKill(sasDir: string): Promise<SasReferenceIdMappingStore> {
  vi.resetModules();
  const fresh = await import('./SasReferenceIdMappingStore.js');
  return new fresh.SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) });
}

/**
 * A load killed during its `hangsAt`-th call: its journal names that call on the
 * disk, which it does before the call goes out, and the org has the call.
 */
async function killedLoad(table: OrgTable, hangsAt: number): Promise<string> {
  const sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-earlier-load-'));
  tmpDirs.push(sasDir);
  const store = new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) });
  const writer = writerOver(table, hangsAt);
  void new FrozenDatasetLoader(depsOf(writer, store))
    .load({ orgId: '00D-target', orgTier: 'development', dataset: dataset(), sasDir })
    .catch(() => undefined);
  await vi.waitFor(
    () => {
      const name = fs.readdirSync(sasDir).find((file) => file.endsWith('.ndjson'));
      const text = name ? fs.readFileSync(path.join(sasDir, name), 'utf8') : '';
      expect(text.match(/"sending":/g)?.length ?? 0).toBe(hangsAt);
      expect(writer.creates).toBe(hangsAt);
    },
    { timeout: 10_000 },
  );
  return sasDir;
}

/** The names the org holds of an object, sorted. */
const namesOf = (table: OrgTable, objectApiName: string): string[] =>
  (table.get(objectApiName) ?? []).map(({ name }) => name).sort();

describe('FrozenDatasetLoader — a load after one killed during a call', () => {
  it.each([
    ['a reload', true],
    ['a load added to it', false],
  ])(
    'refuses %s before it writes, naming the load, the call and the way out',
    async (_name, reload) => {
      const table: OrgTable = new Map();
      // The account's call, the first two contacts', then the last two's, never answered.
      const sasDir = await killedLoad(table, 3);
      const before = structuredClone([...table]);
      const store = await storeAfterTheKill(sasDir);
      const [stopped] = await store.stoppedCalls();
      const writer = writerOver(table);

      const error: unknown = await new FrozenDatasetLoader(depsOf(writer, store))
        .load({
          orgId: '00D-target',
          orgName: 'TGT',
          orgTier: 'development',
          dataset: dataset(),
          sasDir,
          ...(reload ? { reload: true } : {}),
        })
        .catch((err: unknown) => err);

      // The org as the killed load left it: the call's two contacts once.
      expect(namesOf(table, 'Contact')).toEqual(['Doe 1', 'Doe 2', 'Doe 3', 'Doe 4']);
      expect(error).toBeInstanceOf(FrozenEarlierLoadOpenError);
      expect((error as FrozenEarlierLoadOpenError).code).toBe(FROZEN_EARLIER_LOAD_OPEN);
      expect((error as Error).message).toContain(
        `An earlier load of this sas into TGT stopped during a call: the load of ` +
          `${stopped?.loadedAt} stopped during a call of 2 Contact row(s), sent at ` +
          `${stopped?.call.at}.`,
      );
      expect((error as Error).message).toContain('Nothing was written.');
      expect((error as Error).message).toContain('--sweep-list');
      // Nothing sent: no purge, no insert; the org as the killed load left it.
      expect(writer.creates).toBe(0);
      expect([...table]).toEqual(before);
      // And the call still named, for the removal to settle it.
      await expect(store.stoppedCalls()).resolves.toHaveLength(1);
    },
  );

  it('refuses a load after one killed during its first call, which named no record', async () => {
    const table: OrgTable = new Map();
    const sasDir = await killedLoad(table, 1);
    const store = await storeAfterTheKill(sasDir);
    const writer = writerOver(table);

    const error: unknown = await new FrozenDatasetLoader(depsOf(writer, store))
      .load({
        orgId: '00D-target',
        orgTier: 'development',
        dataset: dataset(),
        sasDir,
        reload: true,
      })
      .catch((err: unknown) => err);

    expect(error).toBeInstanceOf(FrozenEarlierLoadOpenError);
    expect((error as Error).message).toMatch(
      /a load begun at \S+, before it named a record it created, stopped during a call of 1 Account row\(s\)/,
    );
    expect(writer.creates).toBe(0);
    expect(namesOf(table, 'Account')).toEqual(['Anon Account']);
  });

  it('refuses a load whose sas holds a journal it cannot read, a read that failed being no call settled', async () => {
    const table: OrgTable = new Map();
    const sasDir = await killedLoad(table, 3);
    const store = await storeAfterTheKill(sasDir);
    vi.spyOn(store, 'openCalls').mockRejectedValue(new Error('EACCES: permission denied'));
    const writer = writerOver(table);

    const error: unknown = await new FrozenDatasetLoader(depsOf(writer, store))
      .load({
        orgId: '00D-target',
        orgTier: 'development',
        dataset: dataset(),
        sasDir,
        reload: true,
      })
      .catch((err: unknown) => err);

    expect(error).toBeInstanceOf(FrozenEarlierLoadOpenError);
    expect((error as Error).message).toContain('could not be read (EACCES: permission denied)');
    expect(writer.creates).toBe(0);
  });

  it('loads again once the call is settled, the sweep having taken what the call left: the dataset in the org once', async () => {
    const table: OrgTable = new Map();
    const sasDir = await killedLoad(table, 3);
    const store = await storeAfterTheKill(sasDir);
    const [stopped] = await store.stoppedCalls();
    if (stopped === undefined) throw new Error('the killed load names no call');
    // What the removal's sweep took, the call's two contacts, and the mark it
    // wrote once it found nothing of the call left in its window.
    table.set(
      'Contact',
      (table.get('Contact') ?? []).filter(({ name }) => name !== 'Doe 3' && name !== 'Doe 4'),
    );
    await expect(
      store.settleCall(stopped.call, stopped.loadedAt, 'sweep', new Date().toISOString()),
    ).resolves.toBe(true);

    const report = await new FrozenDatasetLoader(depsOf(writerOver(table), store)).load({
      orgId: '00D-target',
      orgTier: 'development',
      dataset: dataset(),
      sasDir,
      reload: true,
    });

    expect(report.status).toBe('completed');
    // The killed load's account and contacts purged, the dataset written once.
    expect(namesOf(table, 'Account')).toEqual(['Anon Account']);
    expect(namesOf(table, 'Contact')).toEqual(['Doe 1', 'Doe 2', 'Doe 3', 'Doe 4']);
  });

  it('loads as before into a sas whose loads stopped during no call', async () => {
    const table: OrgTable = new Map();
    const sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-earlier-load-'));
    tmpDirs.push(sasDir);
    const store = new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) });

    const report = await new FrozenDatasetLoader(depsOf(writerOver(table), store)).load({
      orgId: '00D-target',
      orgTier: 'development',
      dataset: dataset(),
      sasDir,
    });

    expect(report.status).toBe('completed');
    expect(namesOf(table, 'Contact')).toEqual(['Doe 1', 'Doe 2', 'Doe 3', 'Doe 4']);
  });
});

describe('FrozenDatasetLoader — a load whose only call got no answer', () => {
  /** The account alone: one call, whose answer does not come back. */
  const accountAlone = (): FrozenDataset => ({
    ...dataset(),
    objects: dataset().objects.slice(0, 1),
  });
  const newStore = (): { sasDir: string; store: SasReferenceIdMappingStore } => {
    const sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-earlier-load-'));
    tmpDirs.push(sasDir);
    return {
      sasDir,
      store: new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }),
    };
  };

  it('names in its report, once ended, the rows the target may hold of that call', async () => {
    const table: OrgTable = new Map();
    const { sasDir, store } = newStore();

    const report = await new FrozenDatasetLoader(
      depsOf(
        writerOver(table, undefined, () => true),
        store,
      ),
    ).load({ orgId: '00D-target', orgTier: 'development', dataset: accountAlone(), sasDir });

    expect(report.perObject).toMatchObject([{ objectApiName: 'Account', inserted: 0 }]);
    expect(report.mayHaveBeenWritten).toEqual([{ objectApiName: 'Account', rows: 1 }]);
    // It did: the account the report counts refused is in the org.
    expect(namesOf(table, 'Account')).toEqual(['Anon Account']);
  });

  it('says so when a cancel stops it there, and not that it wrote nothing', async () => {
    const table: OrgTable = new Map();
    const { sasDir, store } = newStore();
    const cancel = new AbortController();
    const writer = writerOver(table, undefined, () => {
      cancel.abort();
      return true;
    });

    const error: unknown = await new FrozenDatasetLoader(depsOf(writer, store))
      .load({
        orgId: '00D-target',
        orgTier: 'development',
        dataset: dataset(),
        sasDir,
        signal: cancel.signal,
      })
      .catch((err: unknown) => err);

    expect(error).toBeInstanceOf(FrozenLoadCancelledError);
    const stopped = error as FrozenLoadCancelledError;
    expect(stopped.written.mayHaveBeenWritten).toEqual([{ objectApiName: 'Account', rows: 1 }]);
    expect(stopped.message).toBe(
      'The load was cancelled: a call of 1 Account row(s) had no answer, and the target may hold ' +
        'them. No other record was created or deleted, and the mapping is left as it was. The ' +
        'next load is refused until that call is settled, and says how.',
    );
    expect(namesOf(table, 'Account')).toEqual(['Anon Account']);
    // Nothing named, no mapping kept: the call alone, for a removal to settle.
    await expect(store.stoppedCalls()).resolves.toMatchObject([
      { call: { objectApiName: 'Account', rows: 1 } },
    ]);
  });

  it('says nothing of a call when each of its calls answered', async () => {
    const { sasDir, store } = newStore();

    const report = await new FrozenDatasetLoader(depsOf(writerOver(new Map()), store)).load({
      orgId: '00D-target',
      orgTier: 'development',
      dataset: accountAlone(),
      sasDir,
    });

    expect(report).not.toHaveProperty('mayHaveBeenWritten');
  });
});
