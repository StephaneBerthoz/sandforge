import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  AuditLogEntry,
  BaseMessage,
  ForgeExecutionResult,
  ForgeGraphNode,
  ReportsInventoryResponse,
  SalesforceOrg,
  SyncHistoryEntry,
} from '@sandforge/shared';
import { fakeId, frozenLoad, runFile } from '../../modules/audit/orgInventory.fixtures.js';
import { indexLoad, sasMarkOf } from '../../modules/frozendataset/otherSasLoads.js';

import { ReportsHandler, summarise } from './ReportsHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { AuditTrailStore, emptyCounts, recordWriteRun } from '../../modules/audit/auditTrail.js';
import type { WriteRun } from '../../modules/audit/auditTrail.js';
import { appendDiskAuditEntry } from '../../modules/audit/diskAuditTrail.js';

type Deps = Pick<HandlerDeps, 'nextId' | 'broker' | 'log' | 'configStore'>;

/** A store holding exactly what Forge and Sync write today. */
function makeDeps(store: Record<string, unknown>): {
  deps: Deps;
  posted: BaseMessage[];
} {
  const posted: BaseMessage[] = [];
  const deps = {
    nextId: () => 'resp-1',
    log: vi.fn(),
    broker: { postToWebview: (m: BaseMessage) => posted.push(m) },
    configStore: { get: (key: string) => store[key] },
  } as unknown as Deps;
  return { deps, posted };
}

const forgeRun = (over: Partial<ForgeExecutionResult> = {}): ForgeExecutionResult =>
  ({
    forgeId: 'f-1',
    status: 'success',
    duration: 4_000,
    timestamp: '2026-09-02T10:00:00.000Z',
    idRemapCount: 12,
    graph: {
      nodes: [
        { objectApiName: 'Account', recordCount: 30 },
        { objectApiName: 'Contact', recordCount: 12 },
      ],
    },
    ...over,
  }) as unknown as ForgeExecutionResult;

const syncRun = (over: Partial<SyncHistoryEntry> = {}): SyncHistoryEntry =>
  ({
    id: 's-1',
    configSnapshot: { name: 'Nightly refresh' },
    result: {
      status: 'completed',
      totalProcessed: 120,
      totalSuccess: 118,
      totalFailed: 2,
      duration: 9_000,
    },
    startTime: '2026-09-03T10:00:00.000Z',
    endTime: '2026-09-03T10:00:09.000Z',
    triggeredBy: 'manual',
    ...over,
  }) as unknown as SyncHistoryEntry;

const listMsg = (payload?: Record<string, unknown>): InboundRequest =>
  inboundRequest({
    id: 'req-1',
    type: 'reports:list',
    timestamp: 1,
    payload,
  } as BaseMessage);

describe('ReportsHandler', () => {
  it('builds reports from the history Forge and Sync already keep', async () => {
    // The module shipped with no producer and printed 0 / 0 / 0.0% / 0 — read
    // as a measurement rather than as an absent feature. The data was there
    // the whole time, under these two keys.
    const { deps, posted } = makeDeps({
      'forge:history': [forgeRun()],
      'sync:history:all': [syncRun()],
    });

    await new ReportsHandler(deps).handle(listMsg());

    const payload = (posted[0] as BaseMessage & { payload: { reports: unknown[] } }).payload;
    expect(posted[0].type).toBe('reports:list:response');
    expect(payload.reports).toHaveLength(2);
  });

  it("gives the name of a Sync's configuration apart from the English title that holds it", async () => {
    const { deps, posted } = makeDeps({ 'sync:history:all': [syncRun()] });

    await new ReportsHandler(deps).handle(listMsg());

    const { reports } = (
      posted[0] as BaseMessage & { payload: { reports: { metadata: Record<string, unknown> }[] } }
    ).payload;
    expect(reports[0].metadata.configuration).toBe('Nightly refresh');
  });

  it("types a Forge run as Forge's: the badge of its report said it was a seed", async () => {
    const { deps, posted } = makeDeps({
      'forge:history': [forgeRun()],
      'sync:history:all': [syncRun()],
    });

    await new ReportsHandler(deps).handle(listMsg());

    const { reports } = (
      posted[0] as BaseMessage & { payload: { reports: { id: string; type: string }[] } }
    ).payload;
    expect(reports.find((r) => r.id.startsWith('forge-'))?.type).toBe('forge_execution');
    expect(reports.find((r) => r.id.startsWith('sync-'))?.type).toBe('sync_execution');
  });

  it('orders newest first, across both modules', async () => {
    const { deps, posted } = makeDeps({
      'forge:history': [forgeRun({ forgeId: 'old', timestamp: '2026-01-01T00:00:00.000Z' })],
      'sync:history:all': [syncRun({ id: 'new', endTime: '2026-09-09T00:00:00.000Z' })],
    });

    await new ReportsHandler(deps).handle(listMsg());

    const { reports } = (posted[0] as BaseMessage & { payload: { reports: { id: string }[] } })
      .payload;
    expect(reports.map((r) => r.id)).toEqual(['sync-new', 'forge-old']);
  });

  it('counts the records a Forge run read, not the rows discovery counted in the tables of its graph', () => {
    // The graph's counts are of whole tables: the clone of one account and
    // two of its contacts read 3 rows of the 42 its two tables held.
    const { deps } = makeDeps({
      'forge:history': [
        forgeRun({
          readByObject: [
            { objectApiName: 'Account', read: 1 },
            { objectApiName: 'Contact', read: 2 },
          ],
        }),
      ],
    });

    const [report] = new ReportsHandler(deps).build().reports;

    expect(report.metadata.recordCount).toBe(3);
    expect(report.summary).toContain('3 record(s) across 2 object(s)');
    expect(report.sections[0].content).toMatchObject({ records: 3 });
  });

  it('counts a Forge run recorded before it said what it read from its graph, as it did', () => {
    const { deps } = makeDeps({ 'forge:history': [forgeRun()] });

    const [report] = new ReportsHandler(deps).build().reports;

    expect(report.metadata.recordCount).toBe(42);
  });

  describe('the objects of a Forge run', () => {
    /** A node as discovery gives it: included, unless `over` leaves it out. */
    const node = (objectApiName: string, over: Partial<ForgeGraphNode> = {}) => ({
      objectApiName,
      recordCount: 1,
      included: true,
      status: 'idle',
      errors: [],
      ...over,
    });

    /**
     * The clone of one opportunity: it read the opportunity and its account.
     * Discovery found leads and assets empty and left them out, could not
     * count email statuses, and left cases out by choice; nothing read points
     * at the campaigns.
     */
    const cloneOfOneOpportunity = (over: Partial<ForgeExecutionResult> = {}) =>
      forgeRun({
        graph: {
          nodes: [
            node('Opportunity'),
            node('Account', { recordCount: 5 }),
            node('Lead', { included: false, recordCount: 0 }),
            node('Asset', { included: false, recordCount: 0 }),
            node('EmailStatus', {
              included: false,
              recordCount: 0,
              status: 'error',
              errors: ['Record count unavailable: INVALID_TYPE_FOR_OPERATION'],
            }),
            node('Case', { included: false, recordCount: 9 }),
            node('Campaign', { recordCount: 40 }),
          ],
        } as unknown as ForgeExecutionResult['graph'],
        readByObject: [
          { objectApiName: 'Opportunity', read: 1 },
          { objectApiName: 'Account', read: 1 },
        ],
        ...over,
      });

    it('counts the objects the run dealt with, not the empty tables discovery left out', () => {
      // Counted from the graph, a clone of one opportunity between two
      // sandboxes was reported as 400 objects, 315 of them empty tables.
      const { deps } = makeDeps({ 'forge:history': [cloneOfOneOpportunity()] });

      const [report] = new ReportsHandler(deps).build().reports;

      expect(report.title).toBe('Forge clone — 5 object(s)');
      expect(report.summary).toContain('2 record(s) across 5 object(s)');
      expect(report.sections[0].content).toMatchObject({ objects: 5, records: 2 });
    });

    it('counts, once each, the objects the run read or wrote from outside its graph', () => {
      // The run adds the selling model options of the products it reads
      // itself, and clones on the way the parent a record needed that
      // discovery never reached (`expandOrphanParents`): neither is a node of
      // the graph the history keeps.
      const { deps } = makeDeps({
        'forge:history': [
          cloneOfOneOpportunity({
            readByObject: [
              { objectApiName: 'Opportunity', read: 1 },
              { objectApiName: 'Account', read: 1 },
              { objectApiName: 'ProductSellingModelOption', read: 2 },
            ],
            idRemapByObject: [
              { objectApiName: 'Account', created: 1, linked: 0 },
              { objectApiName: 'Region__c', created: 1, linked: 0 },
              { objectApiName: 'Territory__c', created: 1, linked: 0 },
              { objectApiName: 'ProductSellingModelOption', created: 2, linked: 0 },
              { objectApiName: 'Opportunity', created: 1, linked: 0 },
            ],
          }),
        ],
      });

      const [report] = new ReportsHandler(deps).build().reports;

      // The five it dealt with in its graph, and three from outside it.
      expect(report.title).toBe('Forge clone — 8 object(s)');
      expect(report.sections[0].content).toMatchObject({ objects: 8, records: 4 });
    });

    it('counts an object outside its graph whose read failed', () => {
      const { deps } = makeDeps({
        'forge:history': [cloneOfOneOpportunity({ failedReads: ['ProductSellingModelOption'] })],
      });

      const [report] = new ReportsHandler(deps).build().reports;

      expect(report.title).toBe('Forge clone — 6 object(s)');
    });
  });

  it('answers with an empty list — not an error — when nothing has run', async () => {
    // "No runs yet" is a measurement. It is only honest because the page now
    // has a producer: the same zeros used to mean "no feature".
    const { deps, posted } = makeDeps({});

    await new ReportsHandler(deps).handle(listMsg());

    const payload = (
      posted[0] as BaseMessage & {
        payload: { reports: unknown[]; summary: { totalOperations: number } };
      }
    ).payload;
    expect(payload.reports).toEqual([]);
    expect(payload.summary.totalOperations).toBe(0);
  });

  it('bounds the requested limit instead of trusting it', async () => {
    const { deps, posted } = makeDeps({
      'forge:history': Array.from({ length: 10 }, (_, i) =>
        forgeRun({
          forgeId: `f-${i}`,
          timestamp: `2026-09-0${(i % 9) + 1}T00:00:00.000Z`,
        }),
      ),
    });

    await new ReportsHandler(deps).handle(listMsg({ limit: 3 }));

    expect(
      (posted[0] as BaseMessage & { payload: { reports: unknown[] } }).payload.reports,
    ).toHaveLength(3);
  });

  it('ignores a limit that is not a usable number', async () => {
    const { deps, posted } = makeDeps({ 'forge:history': [forgeRun()] });

    await new ReportsHandler(deps).handle(listMsg({ limit: -4 }));

    expect(
      (posted[0] as BaseMessage & { payload: { reports: unknown[] } }).payload.reports,
    ).toHaveLength(1);
  });

  it('leaves messages it does not own alone', async () => {
    const { deps, posted } = makeDeps({});
    const handled = await new ReportsHandler(deps).handle(
      inboundRequest({
        id: 'x',
        type: 'org:list',
        timestamp: 1,
      } as BaseMessage),
    );

    expect(handled).toBe(false);
    expect(posted).toHaveLength(0);
  });
});

describe('ReportsHandler — audit trail and lineage', () => {
  const TARGET = '00D000000000001AAA';
  const SOURCE = '00D000000000002AAA';

  /** A real store, so what a write path records is what the handler reads. */
  function makeRecordingDeps(): { deps: Deps; posted: BaseMessage[]; store: ConfigStore } {
    const store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    const posted: BaseMessage[] = [];
    const deps = {
      nextId: () => 'resp-1',
      log: vi.fn(),
      broker: { postToWebview: (m: BaseMessage) => posted.push(m) },
      configStore: store,
    } as unknown as Deps;
    return { deps, posted, store };
  }

  /** Record a run the way every write path does when it ends. */
  function recordRun(store: ConfigStore, over: Partial<WriteRun> = {}): void {
    recordWriteRun(
      {
        configStore: store,
        orgManager: {
          getOrg: (id: string) =>
            id === TARGET
              ? ({ id, alias: 'target-sandbox' } as unknown as SalesforceOrg)
              : undefined,
        },
        log: vi.fn(),
      },
      {
        action: 'sync_execute',
        module: 'sync',
        operationId: 'op-1',
        orgId: TARGET,
        outcome: 'success',
        objects: [{ ...emptyCounts('Account'), created: 2 }],
        source: { origin: 'org', orgId: SOURCE },
        ...over,
      },
    );
  }

  const request = (type: string, payload?: unknown): InboundRequest =>
    inboundRequest({
      id: 'req-2',
      type,
      timestamp: 1,
      ...(payload !== undefined ? { payload } : {}),
    } as BaseMessage);

  type AuditPayload = {
    entries: Array<{ operationId?: string; module: string }>;
    total: number;
    facets: { modules: string[] };
  };

  it('answers reports:audit with the recorded runs, newest first, correlated to the request', async () => {
    const { deps, posted, store } = makeRecordingDeps();
    recordRun(store, { operationId: 'first' });
    recordRun(store, { operationId: 'second' });

    await new ReportsHandler(deps).handle(request('reports:audit'));

    expect(posted[0].type).toBe('reports:audit:response');
    expect(posted[0].correlationId).toBe('req-2');
    const payload = (posted[0] as BaseMessage & { payload: AuditPayload }).payload;
    expect(payload.entries.map((e) => e.operationId)).toEqual(['second', 'first']);
    expect(payload.total).toBe(2);
  });

  it('filters the trail by module and pages it', async () => {
    const { deps, posted, store } = makeRecordingDeps();
    recordRun(store, { operationId: 's-1' });
    recordRun(store, { operationId: 'f-1', module: 'forge', action: 'forge_execute' });
    recordRun(store, { operationId: 's-2' });

    await new ReportsHandler(deps).handle(
      request('reports:audit', { module: 'sync', offset: 1, limit: 1 }),
    );

    const payload = (posted[0] as BaseMessage & { payload: AuditPayload }).payload;
    expect(payload.entries.map((e) => e.operationId)).toEqual(['s-1']);
    expect(payload.total).toBe(2);
    expect(payload.facets.modules).toEqual(['forge', 'sync']);
  });

  it("lists the runs of the command line, of MCP tools and of pipelines beside the panel's, each marked by where it was started", async () => {
    const { deps, posted, store } = makeRecordingDeps();
    const folder = mkdtempSync(join(tmpdir(), 'sandforge-reports-'));
    try {
      recordRun(store, { operationId: 'panel-run' });
      const later = Date.now() + 60_000;
      const ran = (operationId: string, minutesLater: number): AuditLogEntry => ({
        id: operationId,
        action: 'seed_execute',
        module: 'seed',
        orgId: TARGET,
        operationId,
        outcome: 'success',
        objects: [{ ...emptyCounts('Contact'), created: 9 }],
        details: {},
        timestamp: new Date(later + minutesLater * 60_000).toISOString(),
      });
      appendDiskAuditEntry(folder, ran('seed-from-terminal', 2), 'cli');
      appendDiskAuditEntry(folder, ran('clone-from-agent', 1), 'mcp');

      await new ReportsHandler(deps, { auditFolder: folder }).handle(
        request('reports:audit', { orgId: TARGET }),
      );

      const payload = (
        posted[0] as BaseMessage & {
          payload: { entries: AuditLogEntry[]; total: number };
        }
      ).payload;
      expect(payload.entries.map((e) => [e.operationId, e.surface])).toEqual([
        ['seed-from-terminal', 'cli'],
        ['clone-from-agent', 'mcp'],
        ['panel-run', 'panel'],
      ]);
      expect(payload.total).toBe(3);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('counts the runs from a time on when asked: what Home counts over seven days', async () => {
    const { deps, posted, store } = makeRecordingDeps();
    recordRun(store, { operationId: 'now' });

    await new ReportsHandler(deps).handle(
      request('reports:audit', {
        since: new Date(Date.now() + 60_000).toISOString(),
      }),
    );

    const payload = (posted[0] as BaseMessage & { payload: AuditPayload }).payload;
    expect(payload.total).toBe(0);
  });

  it('answers an install with nothing recorded with an empty trail, not an error', async () => {
    const { deps, posted } = makeRecordingDeps();

    await new ReportsHandler(deps).handle(request('reports:audit'));

    const payload = (posted[0] as BaseMessage & { payload: AuditPayload }).payload;
    expect(payload).toMatchObject({ entries: [], total: 0 });
  });

  describe('a refreshed sandbox', () => {
    /** The org the sandbox registered as TARGET became when it was refreshed. */
    const REFRESHED = '00D000000000003AAA';

    /** A window whose registry holds TARGET, seen as REFRESHED since its refresh. */
    function refreshedDeps(): ReturnType<typeof makeRecordingDeps> {
      const made = makeRecordingDeps();
      Object.assign(made.deps, {
        orgManager: {
          getOrg: (id: string) => (id === TARGET ? { id, orgId: TARGET } : undefined),
          getAllOrgs: () => [{ id: TARGET, orgId: TARGET }],
        },
        sandboxRefreshes: {
          organizationIdsOf: (id: string) =>
            id === TARGET ? [REFRESHED.slice(0, 15), TARGET.slice(0, 15)] : [],
        },
      });
      return made;
    }

    it('lists its command-line runs, filed under its new Organization Id, with its panel runs, and offers it once', async () => {
      const { deps, posted, store } = refreshedDeps();
      const folder = mkdtempSync(join(tmpdir(), 'sandforge-reports-'));
      try {
        recordRun(store, { operationId: 'panel-run' });
        appendDiskAuditEntry(
          folder,
          {
            id: 'after-refresh',
            action: 'seed_execute',
            module: 'seed',
            orgId: REFRESHED,
            orgAlias: 'target-sandbox',
            operationId: 'after-refresh',
            outcome: 'success',
            objects: [{ ...emptyCounts('Contact'), created: 9 }],
            details: {},
            timestamp: new Date(Date.now() + 60_000).toISOString(),
          },
          'cli',
        );

        await new ReportsHandler(deps, { auditFolder: folder }).handle(
          request('reports:audit', { orgId: TARGET }),
        );

        const payload = (
          posted[0] as BaseMessage & {
            payload: { entries: AuditLogEntry[]; facets: { orgs: Array<{ orgId: string }> } };
          }
        ).payload;
        expect(payload.entries.map((e) => e.operationId)).toEqual(['after-refresh', 'panel-run']);
        expect(payload.facets.orgs.map((o) => o.orgId)).toEqual([TARGET]);
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    });
  });

  it('offers an org once when an earlier version filed its command line’s runs under its alias, and lists them all', async () => {
    const { deps, posted, store } = makeRecordingDeps();
    Object.assign(deps, {
      orgManager: {
        getOrg: (id: string) =>
          id === TARGET ? { id, orgId: TARGET, alias: 'renamed-since' } : undefined,
        getAllOrgs: () => [{ id: TARGET, orgId: TARGET, alias: 'renamed-since' }],
      },
    });
    const folder = mkdtempSync(join(tmpdir(), 'sandforge-reports-'));
    try {
      recordRun(store, { operationId: 'panel-run' });
      const [recorded] = new AuditTrailStore(store).read();
      const alias = recorded.orgAlias ?? '';
      expect(alias).not.toBe('');
      appendDiskAuditEntry(
        folder,
        { ...recorded, id: 'cli-run', operationId: 'cli-run', orgId: alias, details: {} },
        'cli',
      );

      await new ReportsHandler(deps, { auditFolder: folder }).handle(
        request('reports:audit', { orgId: TARGET }),
      );

      const payload = (posted[0] as BaseMessage & { payload: AuditPayload }).payload;
      expect(payload.entries.map((e) => e.operationId).sort()).toEqual(['cli-run', 'panel-run']);
      const { facets } = payload as unknown as { facets: { orgs: unknown[] } };
      expect(facets.orgs).toEqual([{ orgId: TARGET, orgAlias: alias }]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('keeps the runs that wrote alone when asked: a verification is no such run', async () => {
    const { deps, posted, store } = makeRecordingDeps();
    recordRun(store, { operationId: 'sync' });
    recordRun(store, { operationId: 'verify', action: 'sync_verify' });

    await new ReportsHandler(deps).handle(request('reports:audit', { writesOnly: true }));

    const payload = (posted[0] as BaseMessage & { payload: AuditPayload }).payload;
    expect(payload.entries.map((e) => e.operationId)).toEqual(['sync']);
    expect(payload.total).toBe(1);
  });

  it('says on reports:error, by its path and the reason, a trail on disk that is there and cannot be read: it listed the panel runs alone as all there was', async () => {
    const { deps, posted, store } = makeRecordingDeps();
    const folder = mkdtempSync(join(tmpdir(), 'sandforge-reports-'));
    try {
      recordRun(store, { operationId: 'panel-run' });
      mkdirSync(join(folder, 'trail.jsonl'), { recursive: true });

      await new ReportsHandler(deps, { auditFolder: folder }).handle(request('reports:audit'));

      expect(posted).toHaveLength(1);
      expect(posted[0].type).toBe('reports:error');
      expect(posted[0].correlationId).toBe('req-2');
      expect(
        (posted[0] as BaseMessage & { payload: { message: string; code: string } }).payload,
      ).toMatchObject({
        message: `${join(folder, 'trail.jsonl')} (EISDIR)`,
        code: 'AUDIT_TRAIL_UNREAD',
      });
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('refuses a malformed audit request on reports:error instead of reading it', async () => {
    const { deps, posted } = makeRecordingDeps();

    await new ReportsHandler(deps).handle(request('reports:audit', { limit: -1 }));

    expect(posted).toHaveLength(1);
    expect(posted[0].type).toBe('reports:error');
    expect((posted[0] as BaseMessage & { payload: { code: string } }).payload.code).toBe(
      'INVALID_PAYLOAD',
    );
  });

  it('answers reports:lineage with the latest run’s graph and the runs one is kept for', async () => {
    const { deps, posted, store } = makeRecordingDeps();
    recordRun(store, { operationId: 'first' });
    recordRun(store, { operationId: 'second' });

    await new ReportsHandler(deps).handle(request('reports:lineage'));

    expect(posted[0].type).toBe('reports:lineage:response');
    const payload = (
      posted[0] as BaseMessage & {
        payload: {
          lineage: { operationId: string; nodes: Array<{ label: string }> } | null;
          runs: Array<{ operationId: string }>;
        };
      }
    ).payload;
    expect(payload.lineage?.operationId).toBe('second');
    expect(payload.lineage?.nodes.map((n) => n.label)).toEqual([
      SOURCE,
      'Account',
      'target-sandbox',
    ]);
    expect(payload.runs.map((r) => r.operationId)).toEqual(['second', 'first']);
  });

  it('answers the lineage of the run asked for, and null for one it does not keep', async () => {
    const { deps, posted, store } = makeRecordingDeps();
    recordRun(store, { operationId: 'first' });
    recordRun(store, { operationId: 'second' });

    await new ReportsHandler(deps).handle(request('reports:lineage', { operationId: 'first' }));
    await new ReportsHandler(deps).handle(request('reports:lineage', { operationId: 'gone' }));

    const [asked, missing] = posted as Array<
      BaseMessage & { payload: { lineage: { operationId: string } | null } }
    >;
    expect(asked.payload.lineage?.operationId).toBe('first');
    expect(missing.payload.lineage).toBeNull();
  });
});

describe('summarise', () => {
  it('computes the KPI row from the reports it sits above', () => {
    // Not tracked separately: a total that can disagree with the list under it
    // is the failure this module is recovering from.
    const { deps } = makeDeps({
      'forge:history': [
        forgeRun({ forgeId: 'ok', status: 'success', duration: 1_000 }),
        forgeRun({ forgeId: 'bad', status: 'failure', duration: 3_000 }),
      ],
    });
    const { reports, summary } = new ReportsHandler(deps).build();

    expect(reports).toHaveLength(2);
    expect(summary).toEqual({
      totalOperations: 2,
      successRate: 50,
      avgDuration: 2_000,
      errorRate: 50,
    });
  });

  it('counts a partial run as a failure, because it is not a success', () => {
    const { deps } = makeDeps({
      'forge:history': [forgeRun({ status: 'partial', duration: 500 })],
    });
    expect(new ReportsHandler(deps).build().summary.errorRate).toBe(100);
  });

  it('gives zeros for an empty list rather than dividing by nothing', () => {
    expect(summarise([])).toEqual({
      totalOperations: 0,
      successRate: 0,
      avgDuration: 0,
      errorRate: 0,
    });
  });
});

describe('ReportsHandler — in this org', () => {
  const ORG = '00D000000000001AAA';
  const BEFORE = '00D000000000009AAA';
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-reports-inventory-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** A window whose registry holds the org under `registryId`, with what a test asks of it. */
  function windowOf(
    registryId: string,
    over: {
      refreshedTo?: string;
      /** When the refresh was seen. */
      refreshedAt?: string;
      /** What the registry holds the org for; a sandbox when not told. */
      kind?: { orgType: string; metadata?: { edition: string } };
      connect?: () => Promise<{
        query: (
          soql: string,
        ) => Promise<{ totalSize: number; records: Array<Record<string, unknown>> }>;
      }>;
    } = {},
  ): { handler: ReportsHandler; posted: BaseMessage[]; store: ConfigStore } {
    const store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    const posted: BaseMessage[] = [];
    const org = {
      id: registryId,
      orgId: registryId,
      alias: 'TGT',
      username: 'admin@example.com.test',
      ...(over.kind ?? { orgType: 'Sandbox' }),
    };
    const deps = {
      nextId: () => 'resp-1',
      log: vi.fn(),
      broker: { postToWebview: (m: BaseMessage) => posted.push(m) },
      configStore: store,
      orgManager: {
        getOrg: (id: string) => (id === registryId ? org : undefined),
        getAllOrgs: () => [org],
      },
      ...(over.refreshedTo !== undefined
        ? {
            sandboxRefreshes: {
              organizationIdOf: (id: string) =>
                id === registryId ? (over.refreshedTo as string) : undefined,
              organizationIdsOf: (id: string) =>
                id === registryId ? [over.refreshedTo as string, registryId] : [],
              refreshesOf: () =>
                over.refreshedAt !== undefined
                  ? [{ detectedAt: over.refreshedAt, organizationId: over.refreshedTo }]
                  : [],
            },
          }
        : {}),
    } as unknown as Deps;
    const handler = new ReportsHandler(deps, {
      auditFolder: join(dir, 'journal', 'audit'),
      journalRoot: join(dir, 'journal'),
      sasDirs: [join(dir, 'sas')],
      muteLeasesDir: join(dir, 'mute-leases'),
      ...(over.connect ? { connect: over.connect } : {}),
    });
    handler.setPanelStorage(join(dir, 'storage'));
    return { handler, posted, store };
  }

  const ask = (type: string, payload: unknown): InboundRequest =>
    inboundRequest({ id: 'req-9', type, timestamp: 1, payload } as BaseMessage);

  type InventoryPayload = ReportsInventoryResponse['payload'];

  it('answers what the panel’s and the command line’s runs left in the org, with the attestation, and never an Id', async () => {
    runFile(join(dir, 'storage'), 'seed-runs', 'panel-seed', { targetOrgId: ORG }, [
      ['Account', [fakeId('001', 1)]],
    ]);
    const file = runFile(
      join(dir, 'journal'),
      'seed-runs',
      'cli-seed',
      { targetOrgId: ORG, targetAlias: 'TGT', targetOrganizationId: ORG },
      [['Contact', [fakeId('003', 1), fakeId('003', 2)]]],
    );
    const { handler, posted } = windowOf(ORG);

    expect(await handler.handle(ask('reports:inventory', { orgId: ORG }))).toBe(true);

    expect(posted[0]?.type).toBe('reports:inventory:response');
    const payload = (posted[0] as BaseMessage & { payload: InventoryPayload }).payload;
    expect(payload.inventory.panelRead).toBe(true);
    expect(payload.inventory.rows.map((row) => [row.runId, row.surface, row.takeBack])).toEqual([
      ['panel-seed', 'panel', { page: 'seed' }],
      [
        'cli-seed',
        'cli',
        { command: { tool: 'seed', words: ['--remove', file, '--target', 'TGT', '--preview'] } },
      ],
    ]);
    expect(payload.recountRequests).toBe(2);
    expect(payload.maxRequests).toBe(50);
    expect(payload.markdown).toContain('# What SandForge left in TGT');
    const sent = JSON.stringify(payload);
    expect(sent).not.toContain(fakeId('001', 1));
    expect(sent).not.toContain(fakeId('003', 1));
    expect(sent).not.toContain('admin@example.com.test');
  });

  it('gives no line for a copy of Autopilot left in a production org, where the command refuses every removal, and one in a Developer Edition', async () => {
    const file = runFile(
      join(dir, 'storage'),
      'autopilot-runs',
      'panel-copy',
      { targetOrgId: ORG, targetOrganizationId: ORG },
      [['Account', [fakeId('001', 1)]]],
    );
    const answered = async (edition: string): Promise<InventoryPayload> => {
      const kind = { orgType: 'Production', metadata: { edition } };
      const { handler, posted } = windowOf(ORG, { kind });
      await handler.handle(ask('reports:inventory', { orgId: ORG }));
      return (posted[0] as BaseMessage & { payload: InventoryPayload }).payload;
    };

    const production = await answered('Enterprise Edition');
    const [row] = production.inventory.rows;
    expect(row?.takeBack).toEqual({ none: 'production' });
    expect(row?.objects).toEqual([{ objectApiName: 'Account', left: 1 }]);
    expect(production.markdown).toContain('hand, in the org itself: a production org');

    // One of the command line, which asked the org what it is, keeps its line.
    const cli = runFile(
      join(dir, 'journal'),
      'seed-runs',
      'cli-seed',
      { targetOrgId: ORG, targetOrganizationId: ORG },
      [['Contact', [fakeId('003', 1)]]],
    );
    const both = await answered('Enterprise Edition');
    expect(Object.fromEntries(both.inventory.rows.map((one) => [one.runId, one.takeBack]))).toEqual(
      {
        'panel-copy': { none: 'production' },
        'cli-seed': {
          command: { tool: 'seed', words: ['--remove', cli, '--target', 'TGT', '--preview'] },
        },
      },
    );
    rmSync(cli);

    expect((await answered('Developer Edition')).inventory.rows[0]?.takeBack).toEqual({
      command: { tool: 'sync', words: ['--remove', file, '--target', 'TGT', '--preview'] },
    });
  });

  it('answers from a folder no repository holds, as an editor opened from the desktop starts in', async () => {
    runFile(join(dir, 'storage'), 'seed-runs', 'panel-seed', { targetOrgId: ORG }, [
      ['Account', [fakeId('001', 1)]],
    ]);
    const { handler, posted } = windowOf(ORG);
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(dir);
    try {
      await handler.handle(ask('reports:inventory', { orgId: ORG }));
    } finally {
      cwd.mockRestore();
    }

    expect(posted.map((message) => message.type)).toEqual(['reports:inventory:response']);
    const { inventory } = (posted[0] as BaseMessage & { payload: InventoryPayload }).payload;
    expect(inventory.rows.map((row) => row.runId)).toEqual(['panel-seed']);
  });

  it('reads the loads of the sas the window’s Frozen configuration names, beside the default one', async () => {
    const own = join(dir, 'sas of the project');
    frozenLoad(own, ORG, { 'ref-1': fakeId('001', 1) });
    indexLoad(join(dir, 'journal'), {
      organizationId: ORG,
      sas: sasMarkOf(own),
      endedAt: '2026-12-03T08:00:00.000Z',
    });
    const { handler, posted, store } = windowOf(ORG);

    await handler.handle(ask('reports:inventory', { orgId: ORG }));
    store.set('frozen:config', { sasDir: own }, 'frozen');
    await handler.handle(ask('reports:inventory', { orgId: ORG }));

    const [before, after] = posted.map(
      (message) => (message as BaseMessage & { payload: InventoryPayload }).payload.inventory,
    );
    expect(before?.rows).toEqual([]);
    expect(before?.unread).toMatchObject([{ store: 'sas', loads: { folders: 1 } }]);
    expect(after?.unread).toEqual([]);
    expect(after?.rows).toMatchObject([{ kind: 'frozen' }]);
  });

  it('files a refreshed sandbox’s runs of before the refresh as gone with it', async () => {
    runFile(
      join(dir, 'journal'),
      'seed-runs',
      'before',
      { targetOrgId: BEFORE, targetOrganizationId: BEFORE },
      [['Contact', [fakeId('003', 1)]]],
    );
    runFile(
      join(dir, 'journal'),
      'seed-runs',
      'after',
      { targetOrgId: ORG, targetOrganizationId: ORG },
      [['Contact', [fakeId('003', 2)]]],
    );
    const { handler, posted } = windowOf(BEFORE, { refreshedTo: ORG });

    await handler.handle(ask('reports:inventory', { orgId: BEFORE }));

    const { inventory } = (posted[0] as BaseMessage & { payload: InventoryPayload }).payload;
    expect(new Map(inventory.rows.map((row) => [row.runId, row.state]))).toEqual(
      new Map([
        ['before', 'beforeRefresh'],
        ['after', 'ended'],
      ]),
    );
  });

  it('files the page’s own runs of before a refresh as gone with it, those of an earlier version too', async () => {
    const panel = join(dir, 'storage');
    const contact: Array<[string, string[]]> = [['Contact', [fakeId('003', 1)]]];
    const of = { targetOrgId: BEFORE };
    runFile(panel, 'seed-runs', 'before', { ...of, targetOrganizationId: BEFORE }, contact);
    runFile(panel, 'sync-runs', 'older', of, contact);
    runFile(panel, 'sync-runs', 'after', { ...of, targetOrganizationId: ORG }, contact);
    // The runs last wrote on 1 December.
    const states = async (refreshedAt: string): Promise<Record<string, string>> => {
      const { handler, posted } = windowOf(BEFORE, { refreshedTo: ORG, refreshedAt });
      await handler.handle(ask('reports:inventory', { orgId: BEFORE }));
      const { inventory } = (posted[0] as BaseMessage & { payload: InventoryPayload }).payload;
      return Object.fromEntries(inventory.rows.map((row) => [row.runId, row.state]));
    };

    expect(await states('2026-12-02T08:00:00.000Z')).toEqual({
      before: 'beforeRefresh',
      older: 'beforeRefresh',
      after: 'ended',
    });
    expect(await states('2026-11-02T08:00:00.000Z')).toEqual({
      before: 'ended',
      older: 'ended',
      after: 'ended',
    });
  });

  it('recounts on asking alone, within the budget asked', async () => {
    runFile(
      join(dir, 'journal'),
      'seed-runs',
      'cli-seed',
      { targetOrgId: ORG, targetOrganizationId: ORG },
      [['Contact', [fakeId('003', 1), fakeId('003', 2)]]],
    );
    const sent: string[] = [];
    const connect = vi.fn(() =>
      Promise.resolve({
        query: (soql: string) => {
          sent.push(soql);
          return Promise.resolve({ totalSize: 1, records: [{ Id: fakeId('003', 1) }] });
        },
      }),
    );
    const { handler, posted } = windowOf(ORG, { connect });

    await handler.handle(ask('reports:inventory', { orgId: ORG }));
    expect(connect).not.toHaveBeenCalled();
    await handler.handle(ask('reports:inventory:recount', { orgId: ORG, maxRequests: 3 }));

    expect(sent).toHaveLength(1);
    const { inventory } = (posted[1] as BaseMessage & { payload: InventoryPayload }).payload;
    expect(inventory.recount).toMatchObject({ requests: 1, maxRequests: 3 });
    expect(inventory.rows[0]?.objects).toEqual([
      { objectApiName: 'Contact', left: 2, present: 1, notFound: 1 },
    ]);
  });

  it('refuses an org the window does not hold, and a payload that is not one', async () => {
    const { handler, posted } = windowOf(ORG);

    await handler.handle(ask('reports:inventory', { orgId: '00D000000000005AAA' }));
    await handler.handle(ask('reports:inventory', { orgId: 42 }));

    expect(
      posted.map((m) => [m.type, (m as BaseMessage & { payload: { code: string } }).payload.code]),
    ).toEqual([
      ['reports:error', 'ORG_NOT_FOUND'],
      ['reports:error', 'INVALID_PAYLOAD'],
    ]);
  });
});
