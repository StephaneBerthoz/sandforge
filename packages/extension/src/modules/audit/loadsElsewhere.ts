/**
 * The Frozen loads into an org that this machine recorded and whose sas the
 * inventory does not read.
 *
 * What a load created is told by the mapping of the sas it wrote to, and a
 * sas is wherever `--sas-dir` or a configuration put it: the inventory read
 * the default one alone, and said nothing was left of a load kept elsewhere.
 * No folder is kept of a load, whose path often carries a user's name: the
 * audit trail and the command line's index keep the mark of its sas
 * (`sasMarkOf`), enough to tell that it is not one of those read.
 */

import type { AuditLogEntry, InventoryUnread } from '@sandforge/shared';
import { auditedLoadsOf, indexedLoadsOf, type MarkedLoad } from '../frozendataset/otherSasLoads.js';

/** Where the loads into an org are recorded, and the marks of the sas the inventory reads. */
export interface LoadsRecorded {
  /** The command lines' folder, which holds the index of their loads. */
  journalRoot: string;
  /** The Organization Id the org answers as now, when known. */
  organizationId?: string;
  /** The entries of the audit trail of the org as it is now. */
  trail: readonly AuditLogEntry[];
  /** The marks of the sas folders read, there or taken back with their environment. */
  read: ReadonlySet<string>;
}

/**
 * What the loads of an unread store are, on a line of their own: said by the
 * command line, the MCP server and the attestation alike. `last` is when the
 * last one ended, as the line dates it.
 */
export function loadsElsewhereWords(
  loads: NonNullable<InventoryUnread['loads']>,
  last: string,
): string {
  return (
    `Frozen loads into the org are recorded in ${loads.folders} other sas folder(s), the last on ` +
    `${last}, and what they created is not listed`
  );
}

/**
 * The loads recorded in a sas not read, as one unread store: how many sas
 * hold them, and when the last ended. A load recorded before loads left a
 * mark is passed over: nothing tells its sas from one read.
 */
export function loadsElsewhere(recorded: LoadsRecorded): InventoryUnread[] {
  const { journalRoot, organizationId, trail, read } = recorded;
  const loads: MarkedLoad[] = [
    ...(organizationId !== undefined ? indexedLoadsOf(journalRoot, organizationId) : []),
    // A replay of a checkpoint is a load of a folder of its own, listed as one.
    ...auditedLoadsOf(trail.filter((entry) => entry.action === 'frozen_load')),
  ].filter((load) => load.sas !== undefined && !read.has(load.sas));
  const last = loads.map((load) => load.endedAt).sort()[loads.length - 1];
  if (last === undefined) return [];
  const folders = new Set(loads.map((load) => load.sas)).size;
  return [
    {
      store: 'sas',
      folder: 'elsewhere',
      reason: `${folders} other folder(s), the last load on ${last.slice(0, 10)} UTC`,
      loads: { folders, lastAt: last },
    },
  ];
}
