/**
 * A CSV import its own file stopped: the disk filled up as its second call
 * was out, so the file names the first call's records and not the second's.
 * The results name no run to take back from, and the page sends the person to
 * History: the import has to be there, removable, with the call whose records
 * its file lacks.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import {
  appendFile,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BaseMessage, SeedRunRemovalInfo } from '@sandforge/shared';
import { SeedCsvHandler } from './SeedCsvHandler.js';
import { SeedRemovalHandler } from './SeedRemovalHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import {
  SEED_RUNS_DIR,
  SeedRunCreations,
  nodeSeedRunCreations,
} from '../../modules/seed/SeedRunCreations.js';
import { SyncRunCreations } from '../../modules/sync/SyncRunCreations.js';
import { limitTriggerOrg, type SentRow } from '../../test/limitTriggerOrg.js';
import { inboundRequest } from '../../test/mockFactories.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));
vi.mock('../../core/common/sforceLimitParser.js', () => ({
  checkApiLimits: vi.fn(),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';

/** The id the import runs under: its request's. */
const OPERATION_ID = 'msg-seed:csv:execute';
const PER_CALL = 50;

function buildMsg(type: string, payload: unknown): InboundRequest {
  return inboundRequest({ id: `msg-${type}`, type, timestamp: Date.now(), payload } as BaseMessage);
}

describe('a CSV import its own file stopped', () => {
  let storage: string;
  let deps: HandlerDeps;
  /** Whether the disk takes no more lines. */
  let full: boolean;

  const posted = (type: string) =>
    vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([message]) => message as BaseMessage & { payload: Record<string, unknown> })
      .filter((message) => message.type === type)
      .map((message) => message.payload);

  /** The store of the extension, over the disk of {@link full}. */
  const runsOnTheDisk = (): SeedRunCreations =>
    new SeedRunCreations(
      new SyncRunCreations({
        storagePath: storage,
        runsDir: SEED_RUNS_DIR,
        readFile: (path) => readFile(path, 'utf8'),
        writeFile: (path, content) => writeFile(path, content, 'utf8'),
        appendFile: async (path, content) => {
          if (full) throw new Error('ENOSPC: no space left on device, write');
          await appendFile(path, content, 'utf8');
        },
        rename: (from, to) => rename(from, to),
        mkdir: async (path) => {
          await mkdir(path, { recursive: true });
        },
        rm: (path) => rm(path, { force: true }),
        listFiles: async (path) =>
          Promise.all(
            (await readdir(path)).map(async (name) => ({
              name,
              size: (await stat(join(path, name))).size,
            })),
          ),
      }),
    );

  beforeEach(() => {
    vi.clearAllMocks();
    full = false;
    storage = mkdtempSync(join(tmpdir(), 'sandforge-csv-stopped-'));
    let id = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      stateSync: {},
      orgManager: { getOrg: vi.fn().mockReturnValue({ orgType: 'Sandbox', alias: 'DEV' }) },
      orgRegistry: {},
      configStore: { get: vi.fn(), set: vi.fn() },
      secretVault: {},
      authProvider: {},
      sfdxBridge: {},
      infraServices: { productionGuard: new ProductionGuard() },
      services: {
        getSandforgeSetting: (key: string, fallback: unknown) =>
          key === 'seed.defaultBatchSize' ? PER_CALL : fallback,
      },
      nextId: () => String(++id),
    } as unknown as HandlerDeps;
  });

  afterEach(() => {
    rmSync(storage, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  });

  it('names no run on its results, and is in History, removable, with the call whose records its file lacks', async () => {
    const org = limitTriggerOrg({ above: 200 });
    vi.mocked(getJsforceConnection).mockResolvedValue({
      ...org.connection,
      sobject: (name: string) => {
        const object = org.connection.sobject(name);
        return {
          ...object,
          create: async (rows: SentRow[]) => {
            // The disk fills up once the second call is out.
            if (org.rest.length === 1) full = true;
            return object.create(rows);
          },
        };
      },
      describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Name', type: 'string' }] }),
      limitInfo: undefined,
    } as never);
    const handler = new SeedCsvHandler(deps);
    handler.setTargetAutomation({
      read: async (_orgId: string, objects: readonly string[]) => ({
        objectsRead: [...objects],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 25,
        requests: 1,
      }),
    });
    handler.setRunCreations(runsOnTheDisk());

    await handler.handle(
      buildMsg('seed:csv:execute', {
        orgId: 'tgt-org',
        objectApiName: 'Account',
        records: Array.from({ length: 180 }, (_, i) => ({ name: `Acme ${i}` })),
        columnMappings: [
          { csvHeader: 'name', sfFieldApiName: 'Name', sfFieldType: 'string', sfFieldLength: 255 },
        ],
      }),
    );

    expect(org.written).toHaveLength(2 * PER_CALL);
    const [answer] = posted('seed:csv:execute:response');
    expect(answer).toMatchObject({
      insertedCount: 2 * PER_CALL,
      cancelled: true,
      stoppedFor: [expect.stringContaining('ENOSPC')],
    });
    expect(answer).not.toHaveProperty('runId');

    // Space made on the disk, History as the Seed page reads it.
    full = false;
    const history = new SeedRemovalHandler(deps);
    history.setRunCreations(nodeSeedRunCreations(storage));
    await history.handle(buildMsg('seed:removal:list', {}));

    const [{ runs }] = posted('seed:removal:list:response') as unknown as [
      { runs: SeedRunRemovalInfo[] },
    ];
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      runId: OPERATION_ID,
      origin: 'csv',
      unfinished: true,
      created: PER_CALL,
      left: [{ objectApiName: 'Account', count: PER_CALL }],
      inFlight: { objectApiName: 'Account', rows: PER_CALL },
    });
    expect(runs[0].refusal).toBeUndefined();
  });
});
