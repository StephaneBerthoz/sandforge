/**
 * Every run this machine recorded, wherever it was started: the panel's, in
 * the editor's storage (`auditTrail.ts`), and those of a command line, of an
 * MCP tool and of a pipeline step, in the trail on disk
 * (`diskAuditTrail.ts`). Reports lists them together, Home counts them, the
 * launcher names the last one.
 *
 * An entry is listed once, by its id, whichever store holds it, and under
 * where it was started: an entry of the panel says nothing of it, and is the
 * panel's. The newest {@link AUDIT_TRAIL_LIMIT} are listed, as the panel's
 * store keeps no more of its own.
 *
 * A run an earlier version filed under an alias of its org is listed under
 * the Organization Id the panel's runs say it named then
 * (`runsUnderAlias.ts`): read from the disk alone, an alias only the panel had
 * seen stayed an org of its own, and the trail's filter offered one org twice.
 * What a window names by that alias now is not what it named then: the run
 * keeps its alias, is listed with that org as one it may have written to, and
 * is neither counted nor named as a run that wrote to it.
 *
 * Another machine's runs — a teammate's, a CI job's — are on that machine's
 * disk, and are not here: what this lists is this machine's.
 */

import type { AuditAction, AuditLogEntry, AuditOutcome } from '@sandforge/shared';
import { AUDIT_TRAIL_LIMIT } from '@sandforge/shared';

import type { ConfigStore } from '../../core/storage/ConfigStore.js';
import { AuditTrailStore, pageOf, type AuditPage, type AuditQuery } from './auditTrail.js';
import { auditTrailFolderOf, diskAuditTrail, type DiskTrailUnread } from './diskAuditTrail.js';
import { namedNow, namesNoOrgId, seenInEntries, underItsOrg } from './runsUnderAlias.js';

/** Reads the runs of this machine. */
export interface MachineTrail {
  /** Part of the runs, newest first, as {@link AuditTrailStore.list} pages its own. */
  list(query?: AuditQuery): AuditPage;
  /** Every run listed, newest first. */
  entries(): AuditLogEntry[];
  /**
   * The runs of the command lines alone that wrote to an org, or may have
   * (`DiskAuditTrailReader.ofOrg`), oldest first: the panel's are in its store.
   */
  fromTerminals(organizationIds: readonly string[], alias?: string): AuditLogEntry[];
  /**
   * The file of the trail on disk the last read found there and could not
   * read: the runs listed are then the panel's and part of the others, never
   * to be said all there are.
   */
  unread(): DiskTrailUnread | undefined;
}

/** Where {@link machineTrail} reads. */
export interface MachineTrailOptions {
  /** The trail's folder on disk; by default the one the journal folder holds ({@link auditTrailFolderOf}). */
  folder?: string;
  /** Where a line of the trail on disk that does not read is said. */
  log: (line: string) => void;
  /** The orgs the window holds, as they are named when it is asked. */
  orgs?: () => ReadonlyArray<{ alias?: string; username?: string; orgId?: string }>;
}

/**
 * The runs of this machine.
 *
 * @param configStore - The panel's store, the editor's own.
 */
export function machineTrail(
  configStore: Pick<ConfigStore, 'get' | 'set'>,
  options: MachineTrailOptions,
): MachineTrail {
  const disk = diskAuditTrail(options.folder ?? auditTrailFolderOf(), options.log);
  const entries = (): AuditLogEntry[] => {
    const panel = new AuditTrailStore(configStore)
      .read()
      .map((entry): AuditLogEntry => (entry.surface ? entry : { ...entry, surface: 'panel' }));
    const seen = new Set<string>();
    const all: Array<{ entry: AuditLogEntry; time: number }> = [];
    // Each store newest first, so that two runs ended within the same
    // millisecond keep the order they were recorded in.
    for (const entry of [...panel.reverse(), ...[...disk.read()].reverse()]) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      all.push({ entry, time: Date.parse(entry.timestamp) });
    }
    // Sorted by when each run ended: the two stores are each in that order,
    // and together in none.
    const listed = all
      .sort((a, b) => b.time - a.time)
      .slice(0, AUDIT_TRAIL_LIMIT)
      .map(({ entry }) => entry);
    if (!listed.some(namesNoOrgId)) return listed;
    const named = [
      ...disk.aliases(),
      ...seenInEntries(listed),
      ...namedNow(options.orgs?.() ?? [], Date.now()),
    ];
    return listed.map((entry) => underItsOrg(entry, named));
  };
  return {
    list: (query = {}) => pageOf(entries(), query),
    entries,
    fromTerminals: (organizationIds, alias) => disk.ofOrg(organizationIds, alias),
    unread: () => disk.unread(),
  };
}

/** The last run that wrote to an org, as the launcher's Activity line names it. */
export interface LastRun {
  id: string;
  /**
   * What the run did. The module alone does not say it: a removal files
   * under the module of the run it takes back, and the launcher's hero read
   * the removal of a seed as a seed.
   */
  action: AuditAction;
  module: string;
  outcome?: AuditOutcome;
  timestamp: string;
}

/**
 * The last run of this machine that wrote to an org, wherever it was
 * started: what the launcher's Activity line says once no run is in flight.
 * It read the runs this window had seen, and said nothing once it was
 * reloaded. A verification, a take or a run stopped before it wrote is no
 * such run (`wroteToOrg`).
 *
 * @throws When a file of the trail on disk is there and could not be read, as
 *   Reports refuses its listing: the last run listed may not be the last one,
 *   and none listed is not none.
 * @param orgKeys - The ids the org's runs are filed under (`auditOrgKeysOf`):
 *   a refreshed sandbox's command line files them under its new Organization Id.
 */
export function lastRunOf(
  trail: Pick<MachineTrail, 'list' | 'unread'>,
  orgKeys: readonly string[],
): LastRun | undefined {
  const [last] = trail.list({ orgIds: orgKeys, writesOnly: true, limit: 1 }).entries;
  const unread = trail.unread();
  if (unread) throw new Error(`${unread.file} (${unread.code})`);
  if (!last) return undefined;
  return {
    id: last.id,
    action: last.action,
    module: last.module,
    ...(last.outcome ? { outcome: last.outcome } : {}),
    timestamp: last.timestamp,
  };
}
