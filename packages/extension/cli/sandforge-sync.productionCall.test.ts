/**
 * A Sync run of the page into a production org whose window closed during
 * its first call: the card refuses its removal, the sweep its one write, and
 * gives the command line that lists the call's window instead. That command,
 * on the run's file as the page's recorder wrote it, lists what the run's
 * user created there, deleting nothing, and settles the call once nothing of
 * it is left; the card then names the call no more.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import type { BaseMessage, ForgeTargetAutomation, SyncRunRemovalInfo } from '@sandforge/shared';
import { MEMORY_ORG_USER, MemoryRemovalOrg } from '../src/test/memoryRemovalOrg.js';
import {
  nodeSyncRunCreations,
  type SyncRunCreations,
} from '../src/modules/sync/SyncRunCreations.js';
import { SyncRemovalHandler } from '../src/bridge/handlers/SyncRemovalHandler.js';
import type { HandlerDeps } from '../src/bridge/handlers/HandlerTypes.js';
import { ProductionGuard } from '../src/core/precheck/ProductionGuard.js';
import { ConfigStore } from '../src/core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../src/test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../src/test/mockFactories.js';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', () => ({
  loadOrg: vi.fn(async (alias: string) => ({ alias })),
  makeConn: vi.fn(),
}));
vi.mock('../src/core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(async () => {
    throw new Error('the card asks nothing of the org to say what it says');
  }),
}));
vi.mock('../src/modules/forge/ForgeRunRemoval.js', async (original) => ({
  ...(await original<typeof import('../src/modules/forge/ForgeRunRemoval.js')>()),
  removalOrg: vi.fn(),
}));
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(() => ({
    read: async (): Promise<ForgeTargetAutomation> => ({
      objectsRead: [],
      objects: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 0,
    }),
  })),
}));

import { makeConn } from './sfSession.js';
import { removalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import { main } from './sandforge-sync.js';

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** The production org, as the page's registry names it: by its Organization Id. */
const ORG_ID = '00D000000000001AAA';

describe('a Sync run of the page into a production org, its window closed during its first call', () => {
  let storage: string;
  let runs: SyncRunCreations;
  let org: MemoryRemovalOrg;
  let handler: SyncRemovalHandler;
  let deps: HandlerDeps;
  let runFile: string;
  let stdout: string;
  let stderr: string;
  /** When the call went, on this machine's clock, as the run's file dates it. */
  let at: string;

  beforeEach(async () => {
    storage = mkdtempSync(join(tmpdir(), 'sandforge-sync-production-call-'));
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(storage, 'journal'));
    // Its clock read as it is asked: a test moves both clocks.
    org = new MemoryRemovalOrg({}, { now: () => Date.now() });
    // A contact of someone else's, long before the run: the object is there.
    org.add(
      'Contact',
      { Id: fakeId('003', 90), CreatedById: fakeId('005', 9) },
      '2026-01-01T00:00:00.000Z',
    );
    vi.mocked(removalOrg).mockReturnValue(org);
    vi.mocked(makeConn).mockReturnValue({
      version: org.version,
      query: vi.fn(async (soql: string, options?: { scanAll?: boolean }) =>
        soql.startsWith('SELECT Id, IsSandbox')
          ? { records: [{ Id: ORG_ID, IsSandbox: false }] }
          : soql.startsWith('SELECT OrganizationType')
            ? { records: [{ OrganizationType: 'Enterprise Edition' }] }
            : org.query(soql, options),
      ),
      queryMore: (url: string) => org.queryMore(url),
      request: (request: Parameters<MemoryRemovalOrg['request']>[0]) => org.request(request),
    } as unknown as Connection);

    // As the page's recorder writes the run: its target named by the
    // registry's id, the user it writes as, then the call the window closed
    // during, and no end.
    runs = nodeSyncRunCreations(storage);
    const recorder = runs.recorder({
      runId: 'run-panel',
      configId: 'cfg-1',
      configName: 'Contacts',
      sourceOrgId: '00D000000000002AAA',
      targetOrgId: ORG_ID,
    });
    recorder.runUser?.(MEMORY_ORG_USER);
    recorder.sending?.('Contact', 2);
    runFile = runs.pathOf('run-panel');
    await vi.waitFor(() => expect(readFileSync(runFile, 'utf8')).toContain('"sending"'));
    at = (await runs.get('run-panel'))?.inFlight?.at ?? '';

    let n = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
      stateSync: {} as HandlerDeps['stateSync'],
      orgManager: {
        getOrg: vi.fn().mockReturnValue({
          orgType: 'Production',
          alias: 'PROD',
          metadata: { edition: 'Enterprise Edition' },
        }),
      } as unknown as HandlerDeps['orgManager'],
      orgRegistry: {} as HandlerDeps['orgRegistry'],
      configStore: (() => {
        const store = new ConfigStore(new InMemoryConfigStoreBackend());
        store.initialize();
        return store;
      })(),
      secretVault: {} as HandlerDeps['secretVault'],
      authProvider: {} as HandlerDeps['authProvider'],
      sfdxBridge: {} as HandlerDeps['sfdxBridge'],
      infraServices: {
        productionGuard: new ProductionGuard(),
      } as unknown as HandlerDeps['infraServices'],
      nextId: () => String(++n),
    };
    handler = new SyncRemovalHandler(deps, { list: () => [] }, () => false);
    handler.setRunCreations(runs);

    stdout = '';
    stderr = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      stdout += chunk;
      return true;
    }) as never);
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
      stderr += chunk;
      return true;
    }) as never);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(storage, { recursive: true, force: true });
  });

  /** What the page is told of the run now. */
  const info = async (): Promise<SyncRunRemovalInfo | null | undefined> => {
    vi.mocked(deps.broker.postToWebview).mockClear();
    await handler.handle(
      inboundRequest({
        id: 'req-info',
        type: 'sync:removal:info',
        timestamp: Date.now(),
        payload: { runId: 'run-panel' },
      } as BaseMessage),
    );
    const [answer] = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([message]) => message as BaseMessage & { payload: Record<string, unknown> })
      .filter((message) => message.type === 'sync:removal:info:response');
    return answer?.payload.info as SyncRunRemovalInfo | null | undefined;
  };

  /**
   * The org describes a contact as a real one does: who created it and when,
   * the account it hangs from, and records that may be deleted.
   */
  const describeContact = (): void => {
    org.changeSchema(
      'Contact',
      [
        ['Id', 'id'],
        ['Name', 'string'],
        ['CreatedById', 'reference', 'User'],
        ['CreatedDate', 'datetime'],
        ['LastModifiedById', 'reference', 'User'],
        ['LastModifiedDate', 'datetime'],
        ['AccountId', 'reference', 'Account'],
      ].map(([name, type, to]) => ({
        name,
        label: name,
        type,
        ...(to ? { referenceTo: [to] } : {}),
      })),
    );
    const described = org.describe.bind(org);
    vi.spyOn(org, 'describe').mockImplementation(async (name: string) => ({
      ...((await described(name)) as object),
      queryable: true,
      deletable: true,
    }));
  };

  /** Both clocks moved to `minutes` after the call went. */
  const minutesAfter = (minutes: number): void => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse(at) + minutes * 60_000);
  };

  /** The command the card gives, as it gives it: the run's file, the target's alias, the list. */
  const cardCommand = async (): Promise<number> => {
    stdout = '';
    try {
      await main([
        'node',
        'sandforge-sync.ts',
        '--remove',
        runFile,
        '--target',
        'PROD',
        '--sweep-list',
        '--json',
      ]);
      return 0;
    } catch (err: unknown) {
      return Number(/exit (\d+)/.exec(String(err))?.[1] ?? -1);
    }
  };

  it('is not settled by a listing the org may answer before it has written the call, which says when to ask again', async () => {
    // Settled three minutes after it went, the listing having found nothing,
    // the call was named no more, and the org wrote its contacts after.
    describeContact();
    minutesAfter(3);
    expect(await cardCommand()).toBe(3);
    const { inFlightCall } = JSON.parse(stdout);
    expect(inFlightCall).toEqual({
      objectApiName: 'Contact',
      rows: 2,
      at,
      retryAt: expect.stringMatching(/Z$/),
    });
    expect(Math.abs(Date.parse(inFlightCall.retryAt) - Date.parse(at) - 600_000)).toBeLessThan(
      5_000,
    );
    expect(stderr).toContain(
      'stays named: the org may still be running it, which Salesforce lets last ten minutes at ' +
        `most, and what it writes would come after this read: ask again from ${inFlightCall.retryAt}`,
    );
    expect((await info())?.inFlight).toMatchObject({ objectApiName: 'Contact', rows: 2 });

    // Written nine minutes after the call went, past the run's own window.
    const wrote = new Date(Date.parse(at) + 9 * 60_000).toISOString();
    org.add('Contact', { Id: fakeId('003', 1), CreatedById: MEMORY_ORG_USER }, wrote);
    minutesAfter(11);
    expect(await cardCommand()).toBe(3);
    expect(JSON.parse(stdout).inFlightCall).not.toHaveProperty('settled');
    expect(stderr).toContain(
      "1 Contact record(s) the run's user created in its window are still in the org",
    );
  });

  it('is refused before any button, then listed and settled by the command the card gives, deleting nothing, and named no more', async () => {
    minutesAfter(11);
    expect(await info()).toMatchObject({
      inFlight: { objectApiName: 'Contact', rows: 2 },
      runFile,
      refusal: { code: 'GUARD_BLOCKED' },
    });

    expect(await cardCommand()).toBe(0);

    expect(JSON.parse(stdout)).toMatchObject({
      action: 'sweep-list',
      inFlightCall: { objectApiName: 'Contact', settled: true, by: 'sweep-list' },
    });
    expect(org.deletes).toEqual([]);
    const after = await info();
    expect(after?.inFlight).toBeUndefined();
    expect(after?.refusal).toBeUndefined();
  });

  it('lists what the call left, settling nothing, and settles it once those records are deleted in the org', async () => {
    // What the call wrote before the window closed: two contacts of the
    // run's user, a second after the call went.
    const wrote = new Date(Date.parse(at) + 1_000).toISOString();
    const left = [fakeId('003', 1), fakeId('003', 2)];
    for (const id of left) org.add('Contact', { Id: id, CreatedById: MEMORY_ORG_USER }, wrote);
    describeContact();

    minutesAfter(11);
    expect(await cardCommand()).toBe(3);
    expect(JSON.parse(stdout).inFlightCall).not.toHaveProperty('settled');
    expect(stderr).toContain(
      "2 Contact record(s) the run's user created in its window are still in the org",
    );
    expect(org.deletes).toEqual([]);
    expect((await info())?.refusal?.code).toBe('GUARD_BLOCKED');

    // Deleted in the org itself, as the card says.
    for (const id of left) org.trash('Contact', id);

    expect(await cardCommand()).toBe(0);
    expect(JSON.parse(stdout).inFlightCall).toMatchObject({ settled: true, by: 'sweep-list' });
    expect((await info())?.inFlight).toBeUndefined();
  });
});
