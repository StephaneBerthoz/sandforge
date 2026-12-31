import { describe, it, expect, vi, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type {
  BaseMessage,
  FrozenDiscoveryOrigin,
  FrozenProjectConfig,
  FrozenSelectProgress,
  FrozenSelectionSummary,
  FrozenStatusInfo,
} from '@sandforge/shared';
import { FrozenDatasetHandler } from './FrozenDatasetHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import {
  FrozenDatasetAnonymizer,
  NonReidentificationControl,
} from '../../modules/frozendataset/index.js';
import { compositeOver } from '../../test/compositeOver.js';
import { answerQuery, countingConnection, largeOrg } from '../../test/largeOrg.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/** The selection request, by its id. */
function selectMsg(id = 'select-1'): InboundRequest {
  return inboundRequest({
    id,
    type: 'frozen:select',
    timestamp: Date.now(),
    payload: { sourceOrgId: 'org-1' },
  } as BaseMessage);
}

/** Handler deps over a saved configuration. */
function depsWith(config: FrozenProjectConfig): HandlerDeps {
  let id = 0;
  const store = new Map<string, unknown>([['frozen:config', config]]);
  return {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
    stateSync: {} as HandlerDeps['stateSync'],
    orgManager: { getOrg: vi.fn() } as unknown as HandlerDeps['orgManager'],
    orgRegistry: {} as unknown as HandlerDeps['orgRegistry'],
    configStore: {
      get: vi.fn((key: string) => store.get(key)),
      set: vi.fn((key: string, value: unknown) => store.set(key, value)),
    } as unknown as HandlerDeps['configStore'],
    secretVault: {} as unknown as HandlerDeps['secretVault'],
    authProvider: {} as unknown as HandlerDeps['authProvider'],
    sfdxBridge: {} as unknown as HandlerDeps['sfdxBridge'],
    infraServices: { piiDetector: new PIIDetector() } as unknown as HandlerDeps['infraServices'],
    nextId: () => String(++id),
  };
}

/** Every message of a type the handler posted. */
function posted<T>(deps: HandlerDeps, type: string): T[] {
  const calls = (deps.broker.postToWebview as unknown as { mock: { calls: unknown[][] } }).mock
    .calls;
  return calls
    .map((call) => call[0] as { type: string; payload: T })
    .filter((message) => message.type === type)
    .map((message) => message.payload);
}

const sasDirs: string[] = [];

/** A selection of cases by origin over a large org: `values` origins, `candidates` each. */
function caseSelection(
  values: number,
  candidates: number,
  extra: Partial<FrozenProjectConfig> = {},
) {
  const sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-select-'));
  sasDirs.push(sasDir);
  return {
    rootObject: 'Case',
    axes: [
      {
        name: 'origin',
        label: 'Origin',
        filterField: 'Origin',
        valuesSoql: `SELECT Origin axisValue FROM Case GROUP BY Origin LIMIT ${values}`,
      },
    ],
    edgeCases: [],
    budgetMaxRecords: 100_000,
    candidatesPerCombination: candidates,
    maxNodes: 30,
    sasDir,
    ...extra,
  } satisfies FrozenProjectConfig;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const dir of sasDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('a selection on an org shaped like a large one', () => {
  it('names the figures of a budget it went past, for the panel to say them in its language', async () => {
    const { conn } = countingConnection(largeOrg({ cases: 12 }));
    vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
    const deps = depsWith(caseSelection(4, 3, { budgetMaxRecords: 1 }));

    await new FrozenDatasetHandler(deps).handle(selectMsg());

    expect(posted(deps, 'frozen:select:error')).toEqual([
      expect.objectContaining({
        code: 'BUDGET_EXCEEDED',
        budgetMax: 1,
        total: expect.any(Number),
        heaviest: expect.any(Array),
      }),
    ]);
  });

  it('is kept, and shown by the page, from a folder no repository holds', async () => {
    // An editor opened from the desktop starts there: the selection ended on
    // "No repository root found above …", and the page showed none.
    const { conn } = countingConnection(largeOrg({ cases: 12 }));
    vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
    const config = caseSelection(1, 1);
    vi.spyOn(process, 'cwd').mockReturnValue(config.sasDir);
    const deps = depsWith(config);
    const handler = new FrozenDatasetHandler(deps);

    await handler.handle(selectMsg());
    await handler.handle(
      inboundRequest({ id: 'status-1', type: 'frozen:status', timestamp: Date.now() }),
    );

    expect(posted(deps, 'frozen:select:error')).toEqual([]);
    expect(posted(deps, 'frozen:select:response')).toHaveLength(1);
    const [{ status }] = posted<{ status: FrozenStatusInfo }>(deps, 'frozen:status:response');
    expect(status.selection).toMatchObject({ rootCount: 1 });
  });

  it('is refused in the user’s repository, which the editor was not started from, nothing read', async () => {
    const { conn, calls } = countingConnection(largeOrg({ cases: 12 }));
    vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
    const config = caseSelection(1, 1);
    const project = config.sasDir;
    fs.mkdirSync(path.join(project, '.git'));
    // Where an editor opened from the desktop starts: no repository's.
    vi.spyOn(process, 'cwd').mockReturnValue(os.tmpdir());
    const sasDir = path.join(project, 'exports', 'sas');
    const deps = depsWith({ ...config, sasDir });

    await new FrozenDatasetHandler(deps).handle(selectMsg());

    expect(posted(deps, 'frozen:select:error')).toEqual([
      expect.objectContaining({
        code: 'SAS_PATH_REFUSED',
        path: sasDir,
        repo: fs.realpathSync(project),
      }),
    ]);
    expect(calls.queries).toEqual([]);
    expect(fs.existsSync(path.join(project, 'exports'))).toBe(false);
  });

  it('describes each object once for the whole selection, however many candidates it probes', async () => {
    // Every candidate's extraction described every object of the graph again:
    // half the calls of a selection were describes discovery had made.
    const { conn, calls } = countingConnection(largeOrg({ cases: 12 }));
    vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
    // No candidate holds the object expected: each of the twelve is probed.
    const deps = depsWith(caseSelection(4, 3, { expectedObjects: ['Obj999__c'] }));

    await new FrozenDatasetHandler(deps).handle(selectMsg());

    expect(posted(deps, 'frozen:select:error')).toEqual([]);
    expect(calls.describes.length).toBe(new Set(calls.describes).size);
    expect(calls.describes.length).toBeLessThanOrEqual(4 * 30);
  });

  it('spends a bounded number of calls on each candidate after the first', async () => {
    const run = async (candidates: number): Promise<{ total: number; objects: number }> => {
      const { conn, total } = countingConnection(largeOrg({ cases: 12 }));
      vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
      const deps = depsWith(caseSelection(1, candidates, { expectedObjects: ['Obj999__c'] }));
      await new FrozenDatasetHandler(deps).handle(selectMsg());
      const [selection] = posted<{ selection: FrozenSelectionSummary }>(
        deps,
        'frozen:select:response',
      );
      expect(selection.selection.uncovered).toHaveLength(1);
      return { total: total(), objects: selection.selection.graph?.objects ?? 0 };
    };

    const one = await run(1);
    const three = await run(3);

    // Each candidate more reads its own dossier: one statement per object of
    // the graph and a few for its parents — no describe, no count.
    const perCandidate = (three.total - one.total) / 2;
    expect(perCandidate).toBeGreaterThan(0);
    expect(perCandidate).toBeLessThanOrEqual(three.objects + 5);
  });

  it('says each step to the panel: the discovery, each combination and candidate, the measure', async () => {
    const { conn } = countingConnection(largeOrg({ cases: 12 }));
    vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
    const deps = depsWith(caseSelection(2, 1));

    await new FrozenDatasetHandler(deps).handle(selectMsg());

    const steps = posted<FrozenSelectProgress>(deps, 'frozen:select:progress');
    expect(steps[0]).toEqual({ phase: 'axis', axis: 'origin' });
    expect(steps).toContainEqual({
      phase: 'combination',
      combinationKey: 'origin=Phone',
      index: 1,
      of: 2,
    });
    expect(steps).toContainEqual({
      phase: 'candidate',
      combinationKey: 'origin=Web',
      candidate: 1,
      candidates: 1,
    });
    expect(steps.some((step) => step.phase === 'discovery' && (step.objects ?? 0) > 0)).toBe(true);
    expect(steps.at(-1)).toEqual({ phase: 'measure', roots: 2 });
  });

  /**
   * A selection of four origins whose probe of the second — Chat, Email,
   * Phone, Web, in order — never answers, started: resolves once it is
   * probing it.
   */
  async function stuckOnTheSecond(registry?: BackgroundOperationRegistry) {
    const { conn } = countingConnection(largeOrg({ cases: 12 }));
    const stuck = {
      ...conn,
      query: (soql: string) =>
        soql.includes("Origin = 'Email'") ? new Promise<never>(() => {}) : conn.query(soql),
    };
    vi.mocked(getJsforceConnection).mockResolvedValue(stuck as never);
    const deps = depsWith(caseSelection(4, 2));
    const handler = new FrozenDatasetHandler(deps);
    if (registry) handler.setRegistry(registry);
    const done = handler.handle(selectMsg('select-stuck'));
    await vi.waitFor(() =>
      expect(posted<FrozenSelectProgress>(deps, 'frozen:select:progress')).toContainEqual(
        expect.objectContaining({ phase: 'combination', combinationKey: 'origin=Email' }),
      ),
    );
    return { deps, done };
  }

  it('keeps what it decided when its time runs out, and says the combination it was probing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { deps, done } = await stuckOnTheSecond();

    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await done;

    expect(posted(deps, 'frozen:select:error')).toEqual([]);
    const [{ selection }] = posted<{ selection: FrozenSelectionSummary }>(
      deps,
      'frozen:select:response',
    );
    expect(selection.combinations.map((c) => c.combinationKey)).toEqual(['origin=Chat']);
    expect(selection.stopped).toEqual({
      reason: 'timeout',
      during: 'combination',
      combinationKey: 'origin=Email',
      notProbed: ['origin=Phone', 'origin=Web'],
    });
    expect(selection.volumetry.summed).toBe(true);
    expect(selection.volumetry.total).toBeGreaterThan(0);
  });

  it('keeps what it decided when it is cancelled, and is listed as cancelled', async () => {
    const registry = new BackgroundOperationRegistry();
    const { deps, done } = await stuckOnTheSecond(registry);

    registry.abort('select-stuck');
    await done;

    const [{ selection }] = posted<{ selection: FrozenSelectionSummary }>(
      deps,
      'frozen:select:response',
    );
    expect(selection.combinations.map((c) => c.combinationKey)).toEqual(['origin=Chat']);
    expect(selection.stopped).toMatchObject({
      reason: 'cancelled',
      combinationKey: 'origin=Email',
    });
  });
});

describe('the graph a step keeps in the sas for the next, on an org shaped like a large one', () => {
  /** The extraction request. */
  function extractMsg(): InboundRequest {
    return inboundRequest({
      id: 'extract-1',
      type: 'frozen:extract',
      timestamp: Date.now(),
      payload: { sourceOrgId: 'org-1' },
    } as BaseMessage);
  }

  /**
   * A counting connection to `org` that gives the org's clock and says
   * whether its schema changed since the date asked (`If-Modified-Since` on
   * the list of objects): it changed at `schema.changedAt`, and each such
   * question is counted in `schema.checks`. `composites` lists the size of
   * each composite of counts it answered, which its `calls` leave out.
   */
  function withSchemaClock(
    org: ReturnType<typeof largeOrg>,
    schema: { changedAt: number; checks: number },
  ) {
    const counting = countingConnection(org);
    const composite = compositeOver(async (soql) => answerQuery(org, soql));
    const conn = {
      ...counting.conn,
      version: composite.version,
      soap: { getServerTimestamp: async () => ({ timestamp: new Date().toISOString() }) },
      request: async (request: {
        url?: string;
        body?: string;
        headers?: Record<string, string>;
      }) => {
        if (request.url === '/composite') {
          return composite.request({ url: request.url, body: request.body });
        }
        if (request.url !== '/sobjects') return counting.conn.request();
        schema.checks++;
        const since = Date.parse(request.headers?.['If-Modified-Since'] ?? '');
        // Not modified: the org answers with no body.
        return schema.changedAt > since ? counting.conn.describeGlobal() : '';
      },
    };
    return { ...counting, conn, composites: composite.calls };
  }

  /** A selection of two origins, run by a handler of its own; the rules an extraction reads. */
  async function selected(
    org: ReturnType<typeof largeOrg>,
    schema: { changedAt: number; checks: number },
    extra: Partial<FrozenProjectConfig> = {},
  ) {
    vi.stubEnv('SANDFORGE_FROZEN_SALT', 'test-salt');
    const step = withSchemaClock(org, schema);
    vi.mocked(getJsforceConnection).mockResolvedValue(step.conn as never);
    const config = caseSelection(2, 1, extra);
    const deps = depsWith(config);
    await new FrozenDatasetHandler(deps).handle(selectMsg());
    fs.writeFileSync(
      path.join(config.sasDir, 'rules.json'),
      JSON.stringify({ rulesVersion: '1.0.0', rules: {} }),
    );
    const [{ selection }] = posted<{ selection: FrozenSelectionSummary }>(
      deps,
      'frozen:select:response',
    );
    return { config, selection, calls: step.calls };
  }

  /** The extraction, as the next process runs it: nothing held of the org. */
  async function extracted(
    org: ReturnType<typeof largeOrg>,
    schema: { changedAt: number; checks: number },
    config: FrozenProjectConfig,
  ) {
    const step = withSchemaClock(org, schema);
    vi.mocked(getJsforceConnection).mockResolvedValue(step.conn as never);
    const deps = depsWith(config);
    await new FrozenDatasetHandler(deps).handle(extractMsg());
    expect(posted(deps, 'frozen:extract:error')).toEqual([]);
    const [answer] = posted<{ discovery: FrozenDiscoveryOrigin }>(deps, 'frozen:extract:response');
    return { discovery: answer.discovery, calls: step.calls, composites: step.composites };
  }

  /** The counts discovery sends, a whole table each. */
  const counts = (queries: readonly string[]) =>
    queries.filter((soql) => /^SELECT COUNT\(\) FROM \w+$/.test(soql));

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('refuses an extraction whose dataset would go in the repository open in the window', async () => {
    const org = largeOrg({ cases: 12 });
    const schema = { changedAt: 0, checks: 0 };
    const { config } = await selected(org, schema);
    const project = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-project-'));
    sasDirs.push(project);
    fs.mkdirSync(path.join(project, '.git'));
    const datasetDir = path.join(project, 'dataset');
    const deps = {
      ...depsWith({ ...config, datasetDir }),
      services: { getWorkspaceFolders: () => [project] } as unknown as HandlerDeps['services'],
    };

    await new FrozenDatasetHandler(deps).handle(extractMsg());

    expect(posted(deps, 'frozen:extract:error')).toEqual([
      expect.objectContaining({ code: 'SAS_PATH_REFUSED', path: datasetDir }),
    ]);
    expect(fs.existsSync(datasetDir)).toBe(false);
  });

  it('makes an extraction after a selection reuse the graph it kept, with no discovery call', async () => {
    // Every step of the command line is a process of its own: run on the
    // Developer Edition source, the selection sent 420 requests and the
    // extraction after it 409, the same two hundred describes and counts twice.
    const org = largeOrg({ cases: 12 });
    const schema = { changedAt: 0, checks: 0 };
    const select = await selected(org, schema);
    expect(select.selection.discovery).toEqual({ rediscovered: 'no graph kept in the sas' });
    expect(select.calls.describes.length).toBeGreaterThan(10);
    expect(counts(select.calls.queries).length).toBeGreaterThan(10);

    const extract = await extracted(org, schema, select.config);

    expect(extract.discovery).toEqual({ reusedFrom: 'select', discoveredAt: expect.any(String) });
    expect(extract.calls.describes).toEqual([]);
    expect(extract.calls.describeGlobals).toBe(0);
    expect(counts(extract.calls.queries)).toEqual([]);
    // The questions that let it reuse the graph: has the schema changed, and
    // are the objects it left out as empty still so, five to a request?
    expect(schema.checks).toBe(1);
    const kept = JSON.parse(
      fs.readFileSync(path.join(select.config.sasDir, 'discovery.json'), 'utf8'),
    ) as { graph: { nodes: Array<{ included: boolean }> } };
    const empty = kept.graph.nodes.filter((node) => !node.included).length;
    expect(empty).toBeGreaterThan(0);
    expect(extract.composites).toHaveLength(Math.ceil(empty / 5));
  });

  it('discovers again once an object it left out as empty holds records, and takes them', async () => {
    // A record created changes no schema: the graph kept was reused without
    // the object, and the comments added since were left out for a day, with
    // nothing said.
    const org = largeOrg({ cases: 4, customObjects: 8 });
    const comments = org.rows.CaseComment;
    org.rows.CaseComment = [];
    const schema = { changedAt: 0, checks: 0 };
    const select = await selected(org, schema);
    expect(select.selection.volumetry.measured).not.toHaveProperty('CaseComment');
    org.rows.CaseComment = comments;

    const extract = await extracted(org, schema, select.config);

    expect(extract.discovery).toEqual({
      rediscovered: expect.stringMatching(
        /^CaseComment held no record when the graph kept was discovered, on \S+, and holds some now$/,
      ),
    });
    expect(
      fs.existsSync(path.join(select.config.sasDir, 'dataset', 'data', 'CaseComment.json')),
    ).toBe(true);
    // The schema is the one kept: only what the graph had not described is.
    expect(extract.calls.describes).not.toContain('Case');
  });

  it('discovers again when the source schema changed since, and says why', async () => {
    const org = largeOrg({ cases: 12 });
    const schema = { changedAt: 0, checks: 0 };
    const select = await selected(org, schema);
    // A field deployed after the selection began.
    schema.changedAt = Date.now() + 2_000;

    const extract = await extracted(org, schema, select.config);

    expect(extract.discovery).toEqual({
      rediscovered: expect.stringContaining("the source's schema changed since the graph kept"),
    });
    expect(extract.calls.describes.length).toBeGreaterThan(10);
    // Kept again, by the extraction that discovered it.
    const kept = JSON.parse(
      fs.readFileSync(path.join(select.config.sasDir, 'discovery.json'), 'utf8'),
    ) as { step: string };
    expect(kept.step).toBe('extract');
  });

  it('freezes what hangs under the other dossiers when the first one left the source, the graph discovered again', async () => {
    const org = largeOrg({ cases: 12, customObjects: 8 });
    const schema = { changedAt: 0, checks: 0 };
    const select = await selected(org, schema);
    const kept = JSON.parse(
      fs.readFileSync(path.join(select.config.sasDir, 'selection.json'), 'utf8'),
    ) as { selection: { roots: Array<{ rootRecordId: string }> } };
    const [first, ...others] = kept.selection.roots.map((root) => root.rootRecordId);
    expect(others).toHaveLength(1);
    org.rows.Case = org.rows.Case.filter((row) => row.Id !== first);
    schema.changedAt = Date.now() + 2_000;

    const extract = await extracted(org, schema, select.config);

    expect(extract.discovery).toEqual({
      rediscovered: expect.stringContaining("the source's schema changed since the graph kept"),
    });
    const frozen = fs.readdirSync(path.join(select.config.sasDir, 'dataset', 'data'));
    expect(frozen).toEqual(
      expect.arrayContaining(['Account.json', 'Case.json', 'CaseComment.json', 'Contact.json']),
    );
  });

  it('says an extraction out of its time would be again, with the way through, and stops reading the source', async () => {
    // Out of time, it said "try it again": it reads the same roots, and ran
    // out of time again; and it went on reading the source for a step
    // already answered.
    const org = largeOrg({ cases: 12 });
    const schema = { changedAt: 0, checks: 0 };
    const select = await selected(org, schema);
    const step = withSchemaClock(org, schema);
    let timedOut = false;
    let readAfter = 0;
    let first = true;
    const conn = {
      ...step.conn,
      query: (soql: string) => {
        if (timedOut) readAfter++;
        if (first && !/COUNT\(\)/.test(soql)) {
          // The first read of the extraction answers past its time.
          first = false;
          return new Promise((resolve) => {
            setTimeout(() => resolve(step.conn.query(soql)), 16 * 60_000);
          });
        }
        return step.conn.query(soql);
      },
    };
    vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
    const deps = depsWith(select.config);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const done = new FrozenDatasetHandler(deps).handle(extractMsg());
    // Its files read first, the extraction then sends its first read.
    await vi.waitFor(() => expect(first).toBe(false));
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    await done;
    timedOut = true;
    await vi.advanceTimersByTimeAsync(2 * 60_000);

    const [error] = posted<Record<string, unknown>>(deps, 'frozen:extract:error');
    expect(error).toMatchObject({ code: 'EXTRACT_TIMEOUT', minutes: 15, retryable: false });
    expect(String(error?.message)).toContain('Keep fewer roots: lower the budget');
    expect(readAfter).toBe(0);
  });

  it('ends an extraction whose masking and control go past the fifteen minutes its reads are given', async () => {
    // Every record is held by then: run again, it would mask as long.
    const org = largeOrg({ cases: 12 });
    const schema = { changedAt: 0, checks: 0 };
    const select = await selected(org, schema);
    const { anonymizing } = FrozenDatasetAnonymizer.prototype;
    const { running } = NonReidentificationControl.prototype;
    const late = (): unknown => vi.advanceTimersByTime(16 * 60_000);
    const steps = [
      vi.spyOn(FrozenDatasetAnonymizer.prototype, 'anonymizing').mockImplementation(function (
        this: FrozenDatasetAnonymizer,
        ...asked
      ) {
        late();
        return anonymizing.apply(this, asked);
      }),
      vi.spyOn(NonReidentificationControl.prototype, 'running').mockImplementation(function (
        this: NonReidentificationControl,
        ...asked
      ) {
        late();
        return running.apply(this, asked);
      }),
    ];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    await extracted(org, schema, select.config);

    for (const step of steps) expect(step).toHaveBeenCalledOnce();
  });

  it('discovers again a graph kept at another cap, and says so', async () => {
    const org = largeOrg({ cases: 12 });
    const schema = { changedAt: 0, checks: 0 };
    const select = await selected(org, schema);

    const extract = await extracted(org, schema, { ...select.config, maxNodes: 40 });

    expect(extract.discovery).toEqual({
      rediscovered: 'the graph kept was discovered at a cap of 30, not 40',
    });
    expect(schema.checks).toBe(0);
  });
});

describe('a dossier on an org shaped like a large one', () => {
  /** The records the selection measured for the one case it kept, per object. */
  async function measuredDossier(): Promise<Record<string, number>> {
    const org = largeOrg({
      customObjects: 8,
      cases: 4,
      fieldService: { assetsPerAccount: 2_000, territories: 3_000 },
    });
    const { conn } = countingConnection(org);
    vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
    const deps = depsWith(caseSelection(1, 1, { maxNodes: 50 }));

    await new FrozenDatasetHandler(deps).handle(selectMsg());

    expect(posted(deps, 'frozen:select:error')).toEqual([]);
    const [{ selection }] = posted<{ selection: FrozenSelectionSummary }>(
      deps,
      'frozen:select:response',
    );
    expect(selection.combinations).toHaveLength(1);
    return selection.volumetry.measured;
  }

  it('takes a case and what hangs under it, with the account it names and none of the account’s other children', async () => {
    // Run for real, the account a case named brought every policy, asset and
    // feed item of that account: thousands of records for one case.
    const measured = await measuredDossier();

    expect(measured).toMatchObject({ Case: 1, WorkOrder: 1, ServiceAppointment: 1, Account: 1 });
    expect(measured.Asset ?? 0).toBe(0);
  });

  it('takes the territory its appointment is booked in, and none of the tree it belongs to', async () => {
    // Here the territories share their operating hours with every account:
    // read as a parent in scope, a record they share brings the whole tree.
    // Run for real, three cases took 39 540 territories.
    const measured = await measuredDossier();

    expect(measured.ServiceTerritory).toBe(1);
    expect(measured.OperatingHours).toBe(1);
  });
});
