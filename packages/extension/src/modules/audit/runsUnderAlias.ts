/**
 * Which org a run wrote to, of an entry of the audit trail on disk that names
 * its org by an alias and not by its Organization Id.
 *
 * Up to 1.95, the DataOps commands kept their restores and their maskings
 * so: no reader that asks for an org by its id saw them, the sweep of a
 * removal among them, which deleted what a person made beside a restore. An
 * alias alone does not tell the org either: given since to another one, as the
 * alias of a scratch org made again is, it would lay a run at the door of an
 * org it never wrote to.
 *
 * This machine keeps enough to tell: each time a run, a snapshot or a set of
 * slices names an org by its alias and by its Organization Id at once, it
 * says what that alias named then. The last one before the run holds, an
 * alias naming its org until it is seen to name another; the first one after
 * it, when none came before. A restore only takes a snapshot of the org that
 * answers it, so the snapshot itself is one of these, until it is deleted.
 * Where one before and one soon after name two orgs, the alias changed hands
 * about then: either may be the run's.
 *
 * Nothing here is written: the entries stay as they are on disk.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as z from 'zod';
import { isOwnAlias, type AuditLogEntry } from '@sandforge/shared';

import { isOrganizationId, isOfOrg, sameAuditOrg } from './auditOrgKeys.js';

/** What an alias was seen to name, and when. */
export interface AliasSeen {
  alias: string;
  organizationId: string;
  /** In epoch milliseconds. */
  at: number;
}

/**
 * How soon after a run an alias seen to name another org leaves open which one
 * the run wrote to: a clone is seen as it ends, a restore beside it before.
 */
const SOON_AFTER_MS = 60 * 60_000;

/** What of an entry tells its org: read of an entry on disk, any of it may be missing. */
type OrgOfEntry = Pick<AuditLogEntry, 'orgId' | 'orgAlias' | 'timestamp' | 'details'> &
  Partial<Pick<AuditLogEntry, 'sourceOrgId' | 'sourceOrgAlias'>>;

/** Whether an entry names its org by another name than its id: an earlier version's. */
export function namesNoOrgId(entry: Pick<AuditLogEntry, 'orgId'>): boolean {
  return entry.orgId !== undefined && !isOrganizationId(entry.orgId);
}

/** What the entries of the trail say aliases named, as each began and as it ended. */
function seenInEntries(entries: readonly OrgOfEntry[]): AliasSeen[] {
  return entries.flatMap((entry) => {
    const times = [Date.parse(String(entry.details?.startedAt)), Date.parse(entry.timestamp)];
    return [
      [entry.orgAlias, entry.orgId ?? ''],
      [entry.sourceOrgAlias, entry.sourceOrgId ?? ''],
    ].flatMap(([alias, organizationId]) =>
      alias !== undefined && isOrganizationId(organizationId ?? '') && !isOrganizationId(alias)
        ? times
            .filter((at) => !Number.isNaN(at))
            .map((at) => ({ alias, organizationId: organizationId ?? '', at }))
        : [],
    );
  });
}

/** Of a DataOps store's file, what names an org: a snapshot's, or a set of slices'. */
const heldSchema = z.object({
  orgId: z.string().min(1),
  organizationId: z.string().min(1),
  timestamp: z.string().optional(),
  startedAt: z.string().optional(),
});

/**
 * What the snapshots of the command lines' own store say aliases named, as each
 * was taken: `backups/snapshots.json` of the journals' folder. Nothing for a
 * file that is not there, or that does not read.
 */
function seenInSnapshots(journalDir: string): AliasSeen[] {
  let held: unknown;
  try {
    held = JSON.parse(readFileSync(join(journalDir, 'backups', 'snapshots.json'), 'utf8'));
  } catch {
    return [];
  }
  if (typeof held !== 'object' || held === null) return [];
  return Object.values(held).flatMap((entry: unknown): AliasSeen[] => {
    const value = (entry as { value?: unknown } | null)?.value;
    if (typeof value !== 'string' || !value.includes('"organizationId"')) return [];
    let read: ReturnType<typeof heldSchema.safeParse>;
    try {
      read = heldSchema.safeParse(JSON.parse(value));
    } catch {
      return [];
    }
    if (!read.success) return [];
    const { orgId: alias, organizationId, timestamp, startedAt } = read.data;
    const at = Date.parse(timestamp ?? startedAt ?? '');
    return isOrganizationId(organizationId) && !isOrganizationId(alias) && !Number.isNaN(at)
      ? [{ alias, organizationId, at }]
      : [];
  });
}

/**
 * What this machine saw aliases name, from the trail and the snapshots kept
 * beside it.
 *
 * @param journalDir - The folder the trail's `audit/` is in.
 */
export function aliasesSeen(entries: readonly OrgOfEntry[], journalDir: string): AliasSeen[] {
  return [...seenInEntries(entries), ...seenInSnapshots(journalDir)];
}

/**
 * The orgs the run of an entry that {@link namesNoOrgId} may have written to:
 * one when it is told, two when its alias changed hands about then, none when
 * nothing tells it.
 */
export function orgsOfRun(entry: OrgOfEntry, seen: readonly AliasSeen[]): string[] {
  // A masking says which org answered it; an org named by a username has its id for name.
  for (const told of [entry.details?.organizationId, entry.orgAlias]) {
    if (typeof told === 'string' && isOrganizationId(told)) return [told];
  }
  const ended = Date.parse(entry.timestamp);
  let before: AliasSeen | undefined;
  let after: AliasSeen | undefined;
  for (const one of seen) {
    if (one.alias !== entry.orgId) continue;
    if (one.at <= ended) {
      if (before === undefined || one.at >= before.at) before = one;
    } else if (after === undefined || one.at < after.at) after = one;
  }
  if (before === undefined) return after === undefined ? [] : [after.organizationId];
  if (
    after !== undefined &&
    after.at - ended <= SOON_AFTER_MS &&
    !sameAuditOrg(before.organizationId, after.organizationId)
  ) {
    return [before.organizationId, after.organizationId];
  }
  return [before.organizationId];
}

/**
 * An entry under its org's Organization Id, its alias kept beside, when it
 * names its org by an alias and the org is told; as it is otherwise.
 */
export function underItsOrg(entry: AuditLogEntry, seen: readonly AliasSeen[]): AuditLogEntry {
  if (entry.orgId === undefined || !namesNoOrgId(entry)) return entry;
  const [org, other] = orgsOfRun(entry, seen);
  if (org === undefined || other !== undefined) return entry;
  // Named by a username, it is named by its id alone: a username is a person's login.
  const alias = entry.orgAlias ?? (isOwnAlias(entry.orgId, undefined) ? entry.orgId : undefined);
  return { ...entry, orgId: org, ...(alias !== undefined ? { orgAlias: alias } : {}) };
}

/**
 * Whether an entry's run wrote to an org, or may have: filed under one of its
 * ids, told to be its by what aliases were seen to name, or told by nothing. A
 * sweep holds back what may be another run's, so one that cannot be told
 * counts: missed, it had a person's record deleted.
 *
 * @param organizationIds - The ids the org goes by (`auditOrgKeysOf`).
 */
export function mayBeOfOrg(
  entry: OrgOfEntry,
  organizationIds: readonly string[],
  seen: readonly AliasSeen[],
): boolean {
  if (!namesNoOrgId(entry)) return isOfOrg(entry.orgId, organizationIds);
  const orgs = orgsOfRun(entry, seen);
  return orgs.length === 0 || orgs.some((org) => isOfOrg(org, organizationIds));
}
