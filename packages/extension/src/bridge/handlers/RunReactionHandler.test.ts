/**
 * What the target did because of a run, read from the panel once asked
 * (`run:reaction`): a Sync and a Seed run kept by the real stores, their real
 * handlers building what the read is told, over an org whose flow opens a task
 * on each account and whose trigger queues a job that fails.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BaseMessage, ForgeExecutionResult, RunReactionAnswer } from '@sandforge/shared';
import { RUN_REACTION_MOST } from '@sandforge/shared';

import { RunReactionHandler, type ReactionRunOf } from './RunReactionHandler.js';
import { SyncRemovalHandler } from './SyncRemovalHandler.js';
import { SeedRemovalHandler } from './SeedRemovalHandler.js';
import { cloneReactionRun } from './keptReactionRun.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { nodeSeedRunCreations } from '../../modules/seed/SeedRunCreations.js';
import {
  nodeSyncRunCreations,
  type SyncRunCreations,
} from '../../modules/sync/SyncRunCreations.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { tiedTargetOrg } from '../../test/tiedTargetOrg.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../core/connection/ConnectionHelper.js', () => ({ getJsforceConnection: vi.fn() }));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const USER = id('005', 7);
const ACCOUNT = id('001', 1);
const CANARY = 'Leak canary';
const WRITTEN_AT = '2026-09-20T10:02:00.000Z';
const TARGET_ORG = 'org-dev';

const made = (recordId: string, more: Record<string, unknown> = {}) => ({
  Id: recordId,
  CreatedById: USER,
  CreatedDate: WRITTEN_AT,
  LastModifiedDate: WRITTEN_AT,
  LastModifiedById: USER,
  ...more,
});

/**
 * The org after the run: its account, the task the flow opened on it, and the
 * job the trigger queued. `Task` is a child of no object it describes: only
 * the flow, read from its metadata, says to look there. `flows` record-triggered
 * flows run on accounts, and `asked` counts every request sent.
 */
function orgAfterTheRun(flows = 1) {
  const tied = tiedTargetOrg(USER);
  const system = ['Id', 'CreatedById', 'CreatedDate', 'LastModifiedDate', 'LastModifiedById'];
  tied.shape('Account', {});
  tied.shape('Task', { fields: [...system, 'Subject'], references: { WhatId: ['Account'] } });
  tied.shape('AsyncApexJob', {
    fields: ['Id', 'JobType', 'Status', 'NumberOfErrors', 'CreatedById', 'CreatedDate'],
  });
  tied.add('Account', made(ACCOUNT, { Name: CANARY }));
  tied.add('Task', made(id('00T', 1), { Subject: CANARY, WhatId: ACCOUNT }));
  tied.add('AsyncApexJob', {
    ...made(id('707', 1)),
    JobType: 'Queueable',
    Status: 'Failed',
    NumberOfErrors: 1,
  });
  const page = (records: unknown[]) => ({ records, totalSize: records.length, done: true });
  const asked: string[] = [];
  const conn = {
    ...tied.conn,
    query: async (soql: string, options?: { scanAll?: boolean }) => {
      asked.push(soql);
      if (soql.includes('FROM FlowDefinitionView')) {
        return page(
          soql.includes('RecordTriggerType')
            ? Array.from({ length: flows }, (_, n) => ({
                ApiName: `Follow_Up_${n}`,
                Label: `Follow up ${n}`,
                TriggerType: 'RecordAfterSave',
                RecordTriggerType: 'Create',
                TriggerObjectOrEvent: { QualifiedApiName: 'Account' },
                ActiveVersionId: id('301', n + 1),
              }))
            : [],
        );
      }
      if (/FROM (Task|Account|AsyncApexJob)\b/.test(soql)) return tied.conn.query(soql, options);
      return page([]);
    },
    request: async (request: { method?: string; url: string; body?: string }) => {
      asked.push(request.url);
      if (!request.url.startsWith('/tooling/')) return tied.conn.request(request);
      const { compositeRequest } = JSON.parse(request.body ?? '{}') as {
        compositeRequest: Array<{ referenceId: string; url: string }>;
      };
      return {
        compositeResponse: compositeRequest.map(({ referenceId }) => ({
          referenceId,
          httpStatusCode: 200,
          body: {
            Metadata: {
              processType: 'AutoLaunchedFlow',
              start: { object: 'Account', triggerType: 'RecordAfterSave' },
              recordCreates: [{ name: 'Open_task', object: 'Task' }],
            },
          },
        })),
      };
    },
    tooling: {
      query: async (soql: string) => {
        asked.push(soql);
        return page([]);
      },
      queryMore: async () => page([]),
    },
  };
  return { tied, conn, asked };
}

describe('RunReactionHandler', () => {
  let storage: string;
  let deps: HandlerDeps;
  let runs: SyncRunCreations;
  let handler: RunReactionHandler;
  let org: ReturnType<typeof orgAfterTheRun>;
  let writing: string | undefined;
  let clone: ReturnType<ReactionRunOf>;

  const posted = <T>(type: string): T[] =>
    vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as BaseMessage & { payload: T })
      .filter((m) => m.type === type)
      .map((m) => m.payload);
  const ask = async (payload: unknown): Promise<RunReactionAnswer | undefined> => {
    await handler.handle(
      inboundRequest({ id: 'req-1', type: 'run:reaction', timestamp: 1, payload } as BaseMessage),
    );
    return posted<RunReactionAnswer>('run:reaction:response')[0];
  };
  const refused = () => posted<{ code: string; message: string }>('run:reaction:error')[0];
  /** Keep a Sync run that created the account. */
  const keep = async (runId: string): Promise<void> => {
    const recorder = runs.recorder({
      runId,
      configId: 'cfg-1',
      configName: 'Accounts',
      sourceOrgId: 'org-source',
      targetOrgId: TARGET_ORG,
      startedAt: '2026-09-20T10:01:50.000Z',
      runUserId: USER,
    });
    recorder.note('Account', [ACCOUNT], WRITTEN_AT);
    await recorder.end({ status: 'success' });
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    // The two clocks agree: the run's window is where the org dated it.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-09-20T10:05:00.000Z') });
    storage = mkdtempSync(join(tmpdir(), 'sandforge-run-reaction-'));
    const store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    let n = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      orgManager: { getOrg: vi.fn().mockReturnValue({ orgType: 'Sandbox', alias: 'DEV' }) },
      orgRegistry: {},
      configStore: store,
      nextId: () => String(++n),
    } as unknown as HandlerDeps;
    writing = undefined;
    runs = nodeSyncRunCreations(join(storage, 'sync'));
    const seeds = nodeSeedRunCreations(join(storage, 'seed'));
    const sync = new SyncRemovalHandler(deps, { list: () => [] }, (runId) => runId === writing);
    sync.setRunCreations(runs);
    const seed = new SeedRemovalHandler(deps, undefined, (runId) => runId === writing);
    seed.setRunCreations(seeds);
    const seeded = seeds.recorder({
      runId: 'run-seed',
      configId: 'seed-1',
      configName: 'Accounts',
      targetOrgId: TARGET_ORG,
      startedAt: '2026-09-20T10:01:50.000Z',
      runUserId: USER,
    } as Parameters<typeof seeds.recorder>[0]);
    seeded.note('Account', [ACCOUNT]);
    await seeded.end({ status: 'success', objectResults: [], finishedAt: WRITTEN_AT } as never);
    await keep('run-sync');
    clone = Promise.resolve({ refused: 'gone', code: 'NOT_KEPT' });
    handler = new RunReactionHandler(deps, {
      sync: (runId) => sync.reactionRunOf(runId),
      seed: (runId) => seed.reactionRunOf(runId),
      forge: () => clone,
    });
    org = orgAfterTheRun();
    vi.mocked(getJsforceConnection).mockResolvedValue(org.conn as never);
  });

  afterEach(() => {
    vi.useRealTimers();
    rmSync(storage, { recursive: true, force: true });
  });

  it.each([
    ['sync', 'run-sync'],
    ['seed', 'run-seed'],
  ])('counts what a %s run made the target do, and its jobs', async (module, runId) => {
    const answer = await ask({ module, runId });

    expect(refused()).toBeUndefined();
    expect(answer?.reaction).toMatchObject({
      made: [{ objectApiName: 'Task', count: 1 }],
      jobs: [{ jobType: 'Queueable', status: 'Failed', count: 1, errors: 1 }],
      late: [],
      untied: [],
    });
    expect(answer?.takenBack).toBeUndefined();
    // Counts alone: no record of the org leaves it.
    expect(JSON.stringify(answer)).not.toMatch(new RegExp(`${CANARY}|${ACCOUNT}|${USER}`));
  });

  it('says every request it sent, under the most the button names, and writes nothing', async () => {
    const answer = await ask({ module: 'sync', runId: 'run-sync' });

    // What a SOAP read costs is counted by the read itself.
    expect(answer?.requests).toBeGreaterThanOrEqual(org.asked.length);
    expect(answer?.requests).toBeLessThanOrEqual(RUN_REACTION_MOST);
    expect(org.tied.events).not.toContain('write');
  });

  it('stays within its limit where thousands of flows run, and says what it did not read', async () => {
    org = orgAfterTheRun(2_000);
    vi.mocked(getJsforceConnection).mockResolvedValue(org.conn as never);

    const answer = await ask({ module: 'sync', runId: 'run-sync' });

    expect(org.asked.length).toBeLessThanOrEqual(RUN_REACTION_MOST);
    expect(answer?.requests).toBeLessThanOrEqual(RUN_REACTION_MOST);
    expect(answer?.automationGaps?.flowsNotRead).toBeGreaterThan(0);
    // The flows it did read still say where to look.
    expect(answer?.reaction.made).toEqual([{ objectApiName: 'Task', count: 1 }]);
  });

  it('leaves the connection of the window as it was', async () => {
    const request = org.conn.request;
    await ask({ module: 'sync', runId: 'run-sync' });
    await ask({ module: 'sync', runId: 'run-sync' });
    expect(org.conn.request).toBe(request);
  });

  it('says of a run a removal took back that what it took is not counted', async () => {
    await runs.updateRemoval('run-sync', () => ({
      removalSpans: [{ first: WRITTEN_AT, last: WRITTEN_AT, userId: USER }],
    }));
    expect((await ask({ module: 'sync', runId: 'run-sync' }))?.takenBack).toBe(true);
  });

  it.each([
    ['a run not kept', { module: 'sync', runId: 'run-other' }, 'NOT_KEPT'],
    ['a clone its history lost', { module: 'forge', runId: 'forge-1' }, 'NOT_KEPT'],
  ])('refuses %s, and asks the org nothing', async (_what, payload, code) => {
    await ask(payload);
    expect(refused()?.code).toBe(code);
    expect(org.asked).toEqual([]);
  });

  it('refuses a run still writing, and one whose org is gone', async () => {
    writing = 'run-sync';
    await ask({ module: 'sync', runId: 'run-sync' });
    writing = undefined;
    vi.mocked(deps.orgManager.getOrg).mockReturnValue(undefined as never);
    await ask({ module: 'sync', runId: 'run-sync' });

    expect(posted<{ code: string }>('run:reaction:error').map(({ code }) => code)).toEqual([
      'RUNNING',
      'ORG_GONE',
    ]);
    expect(org.asked).toEqual([]);
  });

  it('refuses a payload that names no module it knows', async () => {
    await ask({ module: 'frozen', runId: 'run-1' });
    expect(refused()).toBeDefined();
    expect(org.asked).toEqual([]);
  });

  it('says the org’s error when it cannot be reached, and that it can be asked again', async () => {
    vi.mocked(getJsforceConnection).mockRejectedValue(new Error('no route'));
    await ask({ module: 'sync', runId: 'run-sync' });
    expect(refused()).toMatchObject({ code: 'REACTION_ERROR', retryable: true });
  });

  it('reads a clone from its history entry, as its removal’s sweep is told of it', async () => {
    const entry = {
      forgeId: 'forge-1',
      targetOrgId: TARGET_ORG,
      runUserId: USER,
      idRemapCreated: { Account: ['src-1'] },
      writtenBetween: { first: WRITTEN_AT, last: WRITTEN_AT },
    } as unknown as ForgeExecutionResult;
    clone = Promise.resolve(
      cloneReactionRun(entry, {
        writing: () => false,
        openCalls: () => [],
        inputOf: async (_entry, _conn, read) => {
          const automation = await read.automation.read(TARGET_ORG, ['Account']);
          return {
            writtenBetween: entry.writtenBetween,
            created: [{ objectApiName: 'Account', ids: [ACCOUNT] }],
            remap: new Set([ACCOUNT.slice(0, 15)]),
            automation: { creates: automation.objects[0]?.flows[0]?.creates ?? [] },
            runUserId: USER,
            ties: {},
            signal: read.signal,
          };
        },
      }),
    );
    const answer = await ask({ module: 'forge', runId: 'forge-1' });
    expect(refused()).toBeUndefined();
    expect(answer?.reaction.made).toEqual([{ objectApiName: 'Task', count: 1 }]);
  });
});
