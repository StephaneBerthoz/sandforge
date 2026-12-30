import { homedir } from 'node:os';
import { join } from 'node:path';
import type {
  BaseMessage,
  ForgeExecutionResult,
  GeneratedReport,
  SalesforceOrg,
  SyncHistoryEntry,
} from '@sandforge/shared';
import {
  aliasWordOf,
  isDevelopmentOrg,
  leftOutAsEmptyTable,
  objectsBeyondTheGraph,
} from '@sandforge/shared';

import type { HandlerDeps, DomainHandler, InboundRequest } from './HandlerTypes.js';
import { buildResponse, sendHandlerError } from './HandlerTypes.js';
import { refreshSeenAt } from './organizationIdNow.js';
import {
  reportsAuditPayloadSchema,
  reportsInventoryPayloadSchema,
  reportsLineagePayloadSchema,
  validatePayload,
} from '../validatePayload.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { RequestTally, tallied } from '../../core/connection/requestTally.js';
import { LineageStore } from '../../modules/audit/lineage.js';
import { machineTrail, type MachineTrail } from '../../modules/audit/machineTrail.js';
import { auditOrgKeysOf, orgFacetsOf, sameAuditOrg } from '../../modules/audit/auditOrgKeys.js';
import {
  inProductionOrg,
  publicInventoryOf,
  readOrgInventory,
  type HeldInventory,
  type InventoryOrg,
} from '../../modules/audit/orgInventory.js';
import {
  RECOUNT_DEFAULT_REQUESTS,
  recountInventory,
  recountRequestsOf,
} from '../../modules/audit/inventoryRecount.js';
import { inventoryMarkdownOf } from '../../modules/audit/inventoryMarkdown.js';
import { journalRootOf, orgNamesOf, readLocalCopies } from '../../modules/dataops/localCopies.js';
import { orgSession, type OrgSession } from '../../modules/dataops/RecordRemoval.js';
import { defaultMuteLeasesDir } from '../../modules/forge/AutomationMuteLease.js';

/** Where Reports reads besides the window's store. */
export interface ReportsOptions {
  /**
   * The folder of this machine's trail on disk, where the command line, the
   * MCP tools and the pipelines record their runs; by default the one the
   * journal folder holds.
   */
  auditFolder?: string;
  /** The command lines' folder (`journalRootOf`), the Frozen sas folders and the mute leases' folder: a test's own. */
  journalRoot?: string;
  sasDirs?: string[];
  muteLeasesDir?: string;
  /** A session on the org a recount reads, a test's own in place of the window's connection. */
  connect?: (orgId: string) => Promise<Pick<OrgSession, 'query'>>;
}

/** Message types handled by ReportsHandler. */
const REPORTS_TYPES = new Set([
  'reports:list',
  'reports:audit',
  'reports:lineage',
  'reports:inventory',
  'reports:inventory:recount',
]);

/** An Organization Id, 15 or 18 characters. */
const ORGANIZATION_ID = /^00D[0-9A-Za-z]{12}(?:[0-9A-Za-z]{3})?$/;

/** Where Forge and Sync already keep their runs. */
const FORGE_HISTORY_KEY = 'forge:history';
const SYNC_HISTORY_KEY = 'sync:history:all';

/** Reports returned when the request does not ask for a different number. */
const DEFAULT_LIMIT = 50;

/** One report per run, newest first. */
export interface ReportsResult {
  reports: GeneratedReport[];
  summary: {
    totalOperations: number;
    successRate: number;
    avgDuration: number;
    errorRate: number;
  };
}

/**
 * Records a Forge run cloned: the rows it read of each object. The graph's
 * counts are discovery's, of whole tables, which a record-scoped clone reads
 * a few rows of: summed, they reported the clone of one record as every row
 * of the tables it touched. A run recorded before it said what it read is
 * counted from its graph, as it was.
 */
function forgeRecordCount(run: ForgeExecutionResult): number {
  if (run.readByObject) return run.readByObject.reduce((total, r) => total + r.read, 0);
  const nodes = run.graph?.nodes ?? [];
  return nodes.reduce((total, node) => total + (node.recordCount ?? 0), 0);
}

/**
 * The objects a Forge run dealt with — read, wrote, or skipped for a reason:
 * every object of its graph but the empty tables discovery left out, and
 * those it read or wrote from outside the graph — the selling model options
 * it adds itself, the parent an orphan needed. Counted from the graph, the
 * clone of one opportunity between two sandboxes was reported as 400 objects,
 * 315 of them tables the source held no row of.
 */
function forgeObjectCount(run: ForgeExecutionResult): number {
  const nodes = run.graph?.nodes ?? [];
  return (
    nodes.filter((node) => !leftOutAsEmptyTable(node)).length +
    objectsBeyondTheGraph(run, nodes).length
  );
}

/**
 * Builds execution reports out of history two modules already keep.
 *
 * Reports shipped as four tabs with no producer: it printed 0 / 0 / 0.0 % / 0,
 * which reads as a measurement rather than as an absent feature. Nothing was
 * missing but the reading — Forge has stored its runs under `forge:history`
 * and Sync under `sync:history:all` since they shipped, each with a status, a
 * duration and a record count.
 *
 * So the reports add no persistence, call no org, and invent no number: they
 * read two arrays and reshape them. The audit trail and the lineage are read
 * the same way, from the stores every write path records its run into when it
 * ends (`recordWriteRun`): the audit trail of the window's, and this
 * machine's trail on disk, where the runs of the command line, of the MCP
 * tools and of the pipelines are, each entry marked by where it was started
 * (`machineTrail.ts`).
 */
export class ReportsHandler implements DomainHandler {
  /** The runs of this machine, read again only once the trail on disk has changed. */
  private readonly trail: MachineTrail;
  /** The editor's storage, where the panel's run files are kept: "In this org" reads them. */
  private panelStorage: string | undefined;

  /**
   * @param deps - Injected handler dependencies. The registry and the refresh
   *   detector, when given, say the ids a registered org's runs are filed
   *   under (`auditOrgKeys.ts`); without them, its registry id alone.
   */
  constructor(
    private readonly deps: Pick<HandlerDeps, 'nextId' | 'broker' | 'log' | 'configStore'> &
      Partial<Pick<HandlerDeps, 'orgManager' | 'sandboxRefreshes' | 'orgRegistry'>>,
    private readonly options: ReportsOptions = {},
  ) {
    this.trail = machineTrail(deps.configStore, {
      ...(options.auditFolder !== undefined ? { folder: options.auditFolder } : {}),
      log: deps.log,
      orgs: () => this.deps.orgManager?.getAllOrgs() ?? [],
    });
  }

  /**
   * The editor's storage, which the panel's Seed, Sync and Real-Time run
   * files and Forge's removal plans and journals are kept under: read, never
   * written, by "In this org".
   */
  setPanelStorage(storagePath: string): void {
    this.panelStorage = storagePath;
  }

  /**
   * Handle an incoming bridge message.
   *
   * @param msg - The typed base message from the webview.
   * @returns `true` if the message was handled, `false` otherwise.
   */
  async handle(msg: InboundRequest): Promise<boolean> {
    if (!REPORTS_TYPES.has(msg.type)) return false;
    switch (msg.type) {
      case 'reports:list':
        this.handleList(msg);
        return true;
      case 'reports:audit':
        this.handleAudit(msg);
        return true;
      case 'reports:lineage':
        this.handleLineage(msg);
        return true;
      case 'reports:inventory':
        await this.handleInventory(msg, false);
        return true;
      case 'reports:inventory:recount':
        await this.handleInventory(msg, true);
        return true;
      default:
        return false;
    }
  }

  /**
   * What SandForge left in the org asked for, as this machine keeps it
   * (`orgInventory.ts`): read from the stores alone, nothing written, no org
   * asked — but by a recount, on a click, which reads the records it names by
   * their Ids, within its budget, a production org's too. What crosses to the
   * page is counts, objects, runs and dates (`publicInventoryOf`), and the
   * Markdown attestation of them, which Export saves.
   */
  private async handleInventory(msg: InboundRequest, recount: boolean): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const query = validatePayload(reportsInventoryPayloadSchema, msg, 'reports:error', this.deps);
    if (query === null) return;
    const org = this.deps.orgManager?.getOrg(query.orgId);
    if (!org) {
      sendHandlerError(
        this.deps,
        msg.type,
        'reports:error',
        msg,
        new Error('The org asked for is not registered in this window.'),
        { code: 'ORG_NOT_FOUND' },
      );
      return;
    }
    try {
      const held = await this.inventoryOf(query.orgId, org);
      const maxRequests = query.maxRequests ?? RECOUNT_DEFAULT_REQUESTS;
      // The check of its connection is counted with what the recount reads.
      const tally = new RequestTally();
      const read = recount
        ? await recountInventory(held, await tallied(tally, () => this.connect(query.orgId)), {
            maxRequests,
            sent: () => tally.sent(),
          })
        : held;
      const inventory = publicInventoryOf(read);
      const alias = aliasWordOf(org);
      for (const store of inventory.unread) {
        this.deps.log(
          `[WARN] ${msg.type}: ${store.store} in ${store.folder} not read (${store.reason})`,
        );
      }
      this.deps.log(
        `[ReportsHandler] in this org: ${inventory.rows.length} run(s)` +
          (inventory.recount ? `, recounted in ${inventory.recount.requests} request(s)` : ''),
      );
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'reports:inventory:response', {
          inventory,
          markdown: inventoryMarkdownOf(inventory, alias === '<alias>' ? 'the org' : alias),
          recountRequests: recountRequestsOf(held),
          maxRequests,
        }),
      );
    } catch (err: unknown) {
      sendHandlerError(this.deps, msg.type, 'reports:error', msg, err);
    }
  }

  /**
   * The org as the stores of this machine file it: the panel's runs under its
   * registry id; the command line's under the Organization Id it answers as
   * now, and, of a refreshed sandbox, those it answered as before, whose
   * records the refresh took; a file of before under its alias or username.
   */
  private async inventoryOf(orgId: string, org: SalesforceOrg): Promise<HeldInventory> {
    const sources = {
      orgManager: this.deps.orgManager as NonNullable<typeof this.deps.orgManager>,
      sandboxRefreshes: this.deps.sandboxRefreshes,
    };
    const refreshed = this.deps.sandboxRefreshes?.organizationIdsOf(orgId) ?? [];
    const current = refreshed[0] ?? org.orgId;
    const refreshedAt = refreshSeenAt(sources, orgId);
    const inventoryOrg: InventoryOrg = {
      panelIds: [orgId],
      ...(ORGANIZATION_ID.test(current) ? { organizationId: current } : {}),
      formerOrganizationIds: auditOrgKeysOf(orgId, sources).filter(
        (key) => ORGANIZATION_ID.test(key) && !sameAuditOrg(key, current),
      ),
      ...(refreshedAt !== undefined ? { refreshedAt } : {}),
      names: [org.alias, org.username].filter(
        (name): name is string => name !== undefined && name !== '',
      ),
      lineAlias: aliasWordOf(org),
    };
    const journalRoot = this.options.journalRoot ?? journalRootOf();
    const held = await readOrgInventory(inventoryOrg, {
      journalRoot,
      ...(this.panelStorage !== undefined ? { panelStorage: this.panelStorage } : {}),
      panelForgeHistory: this.deps.configStore.get<ForgeExecutionResult[]>(FORGE_HISTORY_KEY) ?? [],
      sasDirs: [
        ...(this.options.sasDirs ?? [join(homedir(), '.sandforge-sas')]),
        ...this.frozenSasDirs(),
      ],
      muteLeasesDir: this.options.muteLeasesDir ?? defaultMuteLeasesDir(),
      trail: this.trail.entries(),
      localCopies: await readLocalCopies(orgNamesOf(orgId, org, refreshed), {
        journalRoot,
        window: this.deps.configStore,
      }),
    });
    // By what the registry holds the org for, as every removal of the panel is
    // judged: a kind it does not know is a production org's.
    return isDevelopmentOrg(org) ? held : inProductionOrg(held, { heldFor: true });
  }

  /** The sas the Frozen configuration saved in the window names, when it names one. */
  private frozenSasDirs(): string[] {
    const sasDir = this.deps.configStore.get<{ sasDir?: unknown }>('frozen:config')?.sasDir;
    return typeof sasDir === 'string' && sasDir !== '' ? [sasDir] : [];
  }

  /** A session on the org for a recount: the window's connection, read only. */
  private async connect(orgId: string): Promise<Pick<OrgSession, 'query'>> {
    if (this.options.connect) return this.options.connect(orgId);
    const { orgRegistry, orgManager } = this.deps;
    if (!orgRegistry || !orgManager) throw new Error('No connection to the org in this window.');
    return orgSession(
      await getJsforceConnection(orgId, orgRegistry, orgManager),
      'inventory recount',
    );
  }

  /**
   * One page of the audit trail, newest first, for a module, an org or a
   * time on when asked, and the runs that wrote alone when asked: the
   * window's runs and the trail on disk together. An org is asked for by its
   * registry id, and its runs are those of every id they are filed under: a
   * refreshed sandbox's command line files them under its new Organization Id.
   *
   * A trail on disk that is there and cannot be read is said, on
   * `reports:error`, by its path and why: the panel's runs alone were listed
   * as all there was.
   */
  private handleAudit(msg: InboundRequest): void {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const query = validatePayload(reportsAuditPayloadSchema, msg, 'reports:error', this.deps);
    if (query === null) return;
    const orgManager = this.deps.orgManager;
    const sources = orgManager
      ? { orgManager, sandboxRefreshes: this.deps.sandboxRefreshes }
      : undefined;
    const page = this.trail.list({
      ...query,
      ...(query?.orgId !== undefined && sources
        ? { orgIds: auditOrgKeysOf(query.orgId, sources) }
        : {}),
    });
    const unread = this.trail.unread();
    if (unread) {
      sendHandlerError(
        this.deps,
        'reports:audit',
        'reports:error',
        msg,
        new Error(`${unread.file} (${unread.code})`),
        { code: 'AUDIT_TRAIL_UNREAD' },
      );
      return;
    }
    const facets =
      orgManager && sources
        ? {
            ...page.facets,
            orgs: orgFacetsOf(
              page.facets.orgs,
              orgManager.getAllOrgs().map((org) => org.id),
              sources,
            ),
          }
        : page.facets;
    this.deps.log(`[ReportsHandler] audit trail: ${page.entries.length} of ${page.total} entries`);
    this.deps.broker.postToWebview(
      buildResponse(this.deps, msg, 'reports:audit:response', { ...page, facets }),
    );
  }

  /** The lineage of the run asked for, or of the latest, and the runs one is kept for. */
  private handleLineage(msg: InboundRequest): void {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const query = validatePayload(reportsLineagePayloadSchema, msg, 'reports:error', this.deps);
    if (query === null) return;
    const store = new LineageStore(this.deps.configStore);
    this.deps.broker.postToWebview(
      buildResponse(this.deps, msg, 'reports:lineage:response', {
        lineage: store.get(query?.operationId),
        runs: store.runs(),
      }),
    );
  }

  private handleList(msg: InboundRequest): void {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const limit = this.readLimit(msg);
    const result = this.build(limit);
    this.deps.log(
      `[ReportsHandler] ${result.reports.length} report(s) from stored history ` +
        `(${result.summary.successRate}% success)`,
    );
    this.deps.broker.postToWebview(
      buildResponse(this.deps, msg, 'reports:list:response', { ...result }),
    );
  }

  /** `limit` from the payload, bounded; anything unusable falls back. */
  private readLimit(msg: BaseMessage): number {
    const raw = (msg as { payload?: { limit?: unknown } }).payload?.limit;
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return DEFAULT_LIMIT;
    return Math.min(Math.floor(raw), 500);
  }

  /**
   * Reports and the figures above them, newest first.
   *
   * @param limit - Most reports to return.
   * @returns The reports, and a summary computed from those same reports —
   *   not tracked separately, so the total can never disagree with the list
   *   printed under it.
   */
  build(limit: number = DEFAULT_LIMIT): ReportsResult {
    const forge = this.deps.configStore.get<ForgeExecutionResult[]>(FORGE_HISTORY_KEY) ?? [];
    const sync = this.deps.configStore.get<SyncHistoryEntry[]>(SYNC_HISTORY_KEY) ?? [];

    const reports: GeneratedReport[] = [
      ...forge.map((run) => this.forgeReport(run)),
      ...sync.map((entry) => this.syncReport(entry)),
    ]
      .sort((a, b) => b.generatedAt.localeCompare(a.generatedAt))
      .slice(0, limit);

    return { reports, summary: summarise(reports) };
  }

  private forgeReport(run: ForgeExecutionResult): GeneratedReport {
    const objects = forgeObjectCount(run);
    const records = forgeRecordCount(run);
    return {
      id: `forge-${run.forgeId}`,
      definitionId: `forge-${run.forgeId}`,
      type: 'forge_execution',
      title: `Forge clone — ${objects} object(s)`,
      summary:
        `${run.status} · ${records} record(s) across ${objects} object(s) · ` +
        `${run.idRemapCount} id(s) remapped`,
      sections: [
        {
          title: 'Outcome',
          type: 'summary',
          order: 0,
          content: {
            status: run.status,
            objects,
            records,
            idRemapCount: run.idRemapCount,
            durationMs: run.duration,
          },
        },
      ],
      metadata: {
        module: 'forge',
        operationId: run.forgeId,
        duration: run.duration,
        recordCount: records,
      },
      generatedAt: run.timestamp,
    };
  }

  private syncReport(entry: SyncHistoryEntry): GeneratedReport {
    const result = entry.result;
    const processed = result?.totalProcessed ?? 0;
    const failed = result?.totalFailed ?? 0;
    return {
      id: `sync-${entry.id}`,
      definitionId: `sync-${entry.id}`,
      type: 'sync_execution',
      title: `Sync — ${entry.configSnapshot?.name ?? 'unnamed configuration'}`,
      summary:
        `${result?.status ?? 'unknown'} · ${processed} processed, ` +
        `${result?.totalSuccess ?? 0} succeeded, ${failed} failed · ` +
        `triggered ${entry.triggeredBy}`,
      sections: [
        {
          title: 'Outcome',
          type: 'summary',
          order: 0,
          content: {
            status: result?.status ?? 'unknown',
            processed,
            succeeded: result?.totalSuccess ?? 0,
            failed,
            skipped: result?.totalSkipped ?? 0,
            triggeredBy: entry.triggeredBy,
          },
        },
      ],
      metadata: {
        module: 'sync',
        operationId: entry.id,
        ...(entry.configSnapshot?.name ? { configuration: entry.configSnapshot.name } : {}),
        duration: result?.duration,
        recordCount: processed,
      },
      generatedAt: entry.endTime ?? entry.startTime,
    };
  }
}

/** True when a report's own summary says the run did not fully succeed. */
function failed(report: GeneratedReport): boolean {
  const status = (report.sections[0]?.content as { status?: unknown } | undefined)?.status;
  return status === 'failure' || status === 'failed' || status === 'partial';
}

/**
 * The KPI row, computed from the reports it sits above.
 *
 * An empty history gives zeros — and the page only renders this row once a
 * producer exists, so those zeros now mean "no runs yet", which is a
 * measurement, rather than "no feature", which is what they used to mean.
 *
 * @param reports - The reports being displayed.
 * @returns Totals, and rates as percentages rounded to one decimal.
 */
export function summarise(reports: GeneratedReport[]): ReportsResult['summary'] {
  const total = reports.length;
  if (total === 0) {
    return { totalOperations: 0, successRate: 0, avgDuration: 0, errorRate: 0 };
  }
  const failures = reports.filter(failed).length;
  const durations = reports.map((r) => r.metadata.duration ?? 0);
  const round1 = (n: number): number => Math.round(n * 10) / 10;

  return {
    totalOperations: total,
    successRate: round1(((total - failures) / total) * 100),
    avgDuration: Math.round(durations.reduce((a, b) => a + b, 0) / total),
    errorRate: round1((failures / total) * 100),
  };
}
