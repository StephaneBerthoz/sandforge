import { describe, it, expect, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  AuditLogEntry,
  BaseMessage,
  ForgeExecutionResult,
  ForgeGraphNode,
  SalesforceOrg,
  SyncHistoryEntry,
} from '@sandforge/shared';

import { ReportsHandler, summarise } from './ReportsHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { emptyCounts, recordWriteRun } from '../../modules/audit/auditTrail.js';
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
