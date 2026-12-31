import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BaseMessage } from '@sandforge/shared';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import type { RunConfirmation } from '../../core/precheck/ProductionGuard.js';
import type { AutopilotRunKeeper } from '../../modules/autopilot/autopilotRuns.js';
import { autopilotRuns } from '../../modules/autopilot/autopilotRuns.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { AutopilotHandler } from './AutopilotHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';

/*
 * An Autopilot run started a second time between the same two orgs made every
 * record again: the panel ran it with no word of the first.
 */

const PLAN = {
  waves: [
    { order: 0, objects: ['Account'], dependsOn: [] },
    { order: 1, objects: ['Contact'], dependsOn: [0] },
  ],
  totalRecords: 3,
  estimatedDurationSec: 1,
  estimatedApiCalls: 2,
  complianceFramework: 'none',
  anonymizationSummary: { totalRules: 0, rulesByType: {} },
  cycleResolutions: [],
};

const ORGS: Record<string, { orgId: string; alias: string; orgType: string }> = {
  src: { orgId: '00D000000000001AAA', alias: 'SRC', orgType: 'Sandbox' },
  tgt: { orgId: '00D000000000002AAA', alias: 'My DEV', orgType: 'Sandbox' },
};

describe('AutopilotHandler, a second run between the same two orgs', () => {
  let dir: string;
  let deps: HandlerDeps;
  let handler: AutopilotHandler;
  let questions: RunConfirmation[];
  let answers: boolean[];
  let selected: string[];
  /** The records the target holds of those a run created. */
  let held: Set<string>;
  let made: number;

  const executePlan = vi.fn(async (...args: unknown[]) => {
    const { kept } = args.at(-1) as { kept?: AutopilotRunKeeper };
    const insert = (objectApiName: string, prefix: string, rows: number) =>
      kept?.insert(
        objectApiName,
        Array.from({ length: rows }, (_, n) => ({ Name: `Row ${n}` })),
        async () =>
          Array.from({ length: rows }, () => {
            const id = `${prefix}${String(++made).padStart(12, '0')}AAA`;
            held.add(id);
            return { success: true, id, errors: [] };
          }),
      );
    await insert('Account', '001', 1);
    await insert('Contact', '003', 2);
    return {
      totalSuccess: 3,
      totalFailure: 0,
      totalSkipped: 0,
      elapsedMs: 1,
      completedObjects: ['Account', 'Contact'],
      failedObjects: [],
      skippedObjects: [],
      objectOutcomes: {},
    };
  });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge autopilot again-'));
    questions = [];
    answers = [];
    selected = ['Account', 'Contact'];
    held = new Set();
    made = 0;
    executePlan.mockClear();
    let n = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      orgManager: { getOrg: (id: string) => ORGS[id] },
      infraServices: {
        productionGuard: new ProductionGuard({
          requestRunConfirmation: async (question) => {
            questions.push(question);
            return answers.shift() ?? true;
          },
        }),
      },
      nextId: () => String(++n),
    } as unknown as HandlerDeps;
    vi.mocked(getJsforceConnection).mockResolvedValue({
      identity: async () => ({ user_id: '005000000000007AAA' }),
      request: async () => ({ DataStorageMB: { Max: 200, Remaining: 150 } }),
      query: async (soql: string) => {
        const ids = /^SELECT COUNT\(\) FROM \w+ WHERE \(?Id IN \((.*?)\)/.exec(soql)?.[1];
        const asked = (ids ?? '').split(',').map((id) => id.trim().replaceAll("'", ''));
        return { records: [], done: true, totalSize: asked.filter((id) => held.has(id)).length };
      },
    } as never);
    handler = new AutopilotHandler(deps);
    handler.setStorage(dir);
    handler.setTargetAutomation({
      read: async () => ({
        objectsRead: ['Account', 'Contact'],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 25,
        requests: 6,
      }),
    });
    handler.setOrchestrator({
      scanSchemas: vi.fn(async () => ({
        objectDescribes: new Map(),
        recordCounts: new Map([
          ['Account', 1],
          ['Contact', 2],
        ]),
        parentIds: new Map(),
        totalObjectsScanned: 2,
        scope: { selected, parents: [] },
      })),
      buildGraph: vi.fn(() => ({ nodes: [], edges: [] })),
      buildCompliance: vi.fn(() => ({ profile: {}, rules: [] })),
      generatePlan: vi.fn(() => PLAN),
      executePlan,
      generateReport: vi.fn(),
    } as unknown as Parameters<AutopilotHandler['setOrchestrator']>[0]);
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const send = (id: string, type: string, payload: Record<string, unknown>) =>
    handler.handle(inboundRequest({ id, type, timestamp: Date.now(), payload } as BaseMessage));

  const answered = (type: string, id: string) =>
    vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
      .find((m) => m.type === type && m.correlationId === id)?.payload;

  /** Scan, plan and run, as the wizard does; what the plan was answered with. */
  async function run(name: string): Promise<Record<string, unknown> | undefined> {
    await send(`scan-${name}`, 'autopilot:scan-schema', {
      sourceOrgId: 'src',
      targetOrgId: 'tgt',
      selectedObjects: selected,
      includeStandardObjects: true,
    });
    await send(`plan-${name}`, 'autopilot:generate-plan', { complianceFramework: 'none' });
    await send(`run-${name}`, 'autopilot:execute', {
      sourceOrgId: 'src',
      targetOrgId: 'tgt',
      grappeThreshold: 100,
    });
    return answered('autopilot:plan-ready', `plan-${name}`);
  }

  it('says on the plan and asks before the first write, with when, how many and the line that deletes them', async () => {
    expect(await run('first')).not.toHaveProperty('earlierCopies');
    expect(questions).toEqual([]);

    answers = [false];
    const plan = await run('second');

    const earlierCopies = {
      asked: true,
      objects: [
        { objectApiName: 'Account', count: 1 },
        { objectApiName: 'Contact', count: 2 },
      ],
      takeBack: expect.stringMatching(
        /^npx sandforge sync --remove "[^"]*run-first\.ndjson" --target "My DEV" --preview$/,
      ),
    };
    expect(plan).toMatchObject({ earlierCopies });
    expect(questions).toMatchObject([{ stage: 'write', module: 'autopilot', earlierCopies }]);
    expect(answered('autopilot:error', 'run-second')).toBeDefined();
    expect(executePlan).toHaveBeenCalledTimes(1);
  });

  it('gives, once the run has ended, the line that deletes what it created', async () => {
    await run('first');

    expect(answered('autopilot:completed', 'run-first')?.['takeBack']).toMatch(
      /^npx sandforge sync --remove "[^"]*run-first\.ndjson" --target "My DEV" --preview$/,
    );
  });

  it('gives a production org no line that deletes, which refuses there: the plan, the question and the end say it is deleted in the org', async () => {
    ORGS['tgt']!.orgType = 'Production';
    try {
      await run('first');
      const end = answered('autopilot:completed', 'run-first');
      expect(end).toMatchObject({ deleteInOrg: true });
      expect(end).not.toHaveProperty('takeBack');

      questions = [];
      const plan = await run('second');
      expect(plan?.['earlierCopies']).toMatchObject({ asked: true });
      expect(plan?.['earlierCopies']).not.toHaveProperty('takeBack');
      const asked = questions.find((question) => 'earlierCopies' in question);
      expect(asked).toBeDefined();
      expect(asked).not.toHaveProperty('earlierCopies.takeBack');
    } finally {
      ORGS['tgt']!.orgType = 'Sandbox';
    }
  });

  it('gives no such line of a run that created nothing', async () => {
    vi.mocked(executePlan as () => Promise<unknown>).mockResolvedValueOnce({
      totalSuccess: 0,
      totalFailure: 3,
      totalSkipped: 0,
      elapsedMs: 1,
      completedObjects: [],
      failedObjects: ['Account', 'Contact'],
      skippedObjects: [],
      objectOutcomes: {},
    });
    await run('first');

    expect(answered('autopilot:completed', 'run-first')).toBeDefined();
    expect(answered('autopilot:completed', 'run-first')).not.toHaveProperty('takeBack');
    expect(answered('autopilot:completed', 'run-first')).not.toHaveProperty('deleteInOrg');
  });

  it('goes on once confirmed, and asks nothing once the copies are gone from the target', async () => {
    await run('first');
    await run('second');
    expect(executePlan).toHaveBeenCalledTimes(2);

    held.clear();
    questions = [];
    expect(await run('third')).not.toHaveProperty('earlierCopies');
    expect(questions).toEqual([]);
    expect(executePlan).toHaveBeenCalledTimes(3);
  });

  it('asks nothing when only a parent of what was chosen is there already', async () => {
    await run('first');
    // The contacts of the first run were deleted by hand; its account was not.
    for (const id of held) if (id.startsWith('003')) held.delete(id);
    selected = ['Contact'];

    expect(await run('second')).toMatchObject({
      earlierCopies: { asked: false, objects: [{ objectApiName: 'Account', count: 1 }] },
    });
    expect(questions).toEqual([]);
  });

  it('asks of the run that left what was chosen, though a later one left a parent of it alone', async () => {
    selected = ['Contact'];
    await run('first');
    const ofTheFirst = new Set(held);
    await run('second');
    // The contacts of the second run were deleted by hand; its account was not.
    for (const id of held) if (id.startsWith('003') && !ofTheFirst.has(id)) held.delete(id);
    questions = [];

    expect(await run('third')).toMatchObject({
      earlierCopies: {
        asked: true,
        takeBack: expect.stringContaining('run-second.ndjson'),
        olderRuns: [{ takeBack: expect.stringContaining('run-first.ndjson') }],
      },
    });
    expect(questions).toHaveLength(1);
  });

  it('says on the plan, and asks before the first write, when a run kept or their folder could not be read', async () => {
    await run('first');
    const folder = join(dir, 'autopilot-runs');
    const file = join(folder, 'run-first.ndjson');
    writeFileSync(file, 'not a run\n');

    answers = [false];
    const plan = await run('second');
    const unread = (path: string) => ({ earlierRunsUnread: { path, reason: expect.any(String) } });
    expect(plan).toMatchObject(unread(file));
    expect(plan).not.toHaveProperty('earlierCopies');
    expect(questions).toMatchObject([{ stage: 'write', module: 'autopilot', ...unread(file) }]);
    expect(executePlan).toHaveBeenCalledTimes(1);

    // A file where the folder goes: nothing under it can be listed.
    rmSync(folder, { recursive: true });
    writeFileSync(folder, '');
    questions = [];
    expect(await run('third')).toMatchObject(unread(folder));
    expect(questions).toMatchObject([unread(folder)]);
    expect(executePlan).toHaveBeenCalledTimes(2);
  });

  it('tells of a run whose file the bound dropped though its records are still in their org', async () => {
    const onDropped = vi.fn();
    handler.setRunDropped(onDropped);
    await run('first');
    // Past the hard bound of the runs' files.
    const file = join(dir, 'autopilot-runs', 'run-first.ndjson');
    const id = `001${'0'.repeat(12)}AAA`;
    const ids = JSON.stringify(Array.from({ length: 5_000 }, () => id));
    const line = `{"object":"Account","created":${ids}}\n`;
    writeFileSync(file, line.repeat(Math.ceil((64 * 1024 * 1024) / line.length)), { flag: 'a' });

    await run('second');

    expect(onDropped).toHaveBeenCalledWith(expect.objectContaining({ runId: 'run-first' }));
    expect(deps.log).toHaveBeenCalledWith(
      expect.stringContaining('the record of the Autopilot run run-first, started '),
    );
  });

  it('keeps what a run created with the org it is in, and how it ended', async () => {
    await run('first');

    expect(await autopilotRuns(dir).list()).toEqual([
      expect.objectContaining({
        runId: 'run-first',
        sourceOrgId: ORGS['src']!.orgId,
        targetOrganizationId: ORGS['tgt']!.orgId,
        end: expect.objectContaining({ status: 'success' }),
        // Who it wrote as: a run killed in its first call has no record to say it.
        runUserId: '005000000000007AAA',
      }),
    ]);
  });

  it('names the org a sandbox refreshed since it was registered answers as, and still finds the runs kept before', async () => {
    await run('first');
    // The same runs, their target seen to answer with another Id since: the
    // file of the first names the registered one alone.
    deps.sandboxRefreshes = {
      organizationIdOf: (id: string) => (id === 'tgt' ? '00D000000000009AAA' : undefined),
      refreshesOf: () => [],
    } as unknown as HandlerDeps['sandboxRefreshes'];

    expect(await run('second')).toMatchObject({
      earlierCopies: { takeBack: expect.stringContaining('run-first.ndjson') },
    });
    const kept = await autopilotRuns(dir).get('run-second');
    expect(kept).toMatchObject({
      sourceOrgId: ORGS['src']!.orgId,
      targetOrgId: 'tgt',
      targetAlias: 'My DEV',
      targetOrganizationId: '00D000000000009AAA',
    });
    // And the run that names it is found by the one after it.
    held = new Set([...held].slice(3));
    expect(await run('third')).toMatchObject({
      earlierCopies: { takeBack: expect.stringContaining('run-second.ndjson') },
    });
  });
});
