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
 * says what that alias named then. One before the run holds, an alias naming
 * its org until it is seen to name another; so does one within the hour after
 * it, when none came before. A restore only takes a snapshot of the org that
 * answers it, so the snapshot itself is one of these, until it is deleted.
 * Where one before and one soon after name two orgs, the alias changed hands
 * about then: either may be the run's.
 *
 * What the alias named later, or names now in a window, tells no more than
 * where to look: a scratch org made again bears the name of the one a run of
 * last summer wrote to. Such a run stays under its alias, beside the org it is
 * only thought to be of (`likelyOrgId`): listed with that org and said so,
 * never counted as one that wrote to it. A username is one org's alone, and
 * tells it whenever it is seen.
 *
 * None of it proves that a run wrote nowhere else: when an alias was given to
 * another org is seen by nothing here. A sweep, which deletes on the answer,
 * leaves a run out only when its alias named one same other org before it and
 * after it ({@link mayBeOfOrg}).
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
  /** Seen in what a window holds as it asks, not beside a run: it says nothing of an earlier one. */
  now?: true;
}

/** The org the run of an entry filed under a name is listed with. */
export interface OrgOfRun {
  organizationId: string;
  /** Whether it is only thought to be that one, from what the name named at another time. */
  deduced: boolean;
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
export function seenInEntries(entries: readonly OrgOfEntry[]): AliasSeen[] {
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
 * What the orgs a window holds are named by at this moment, by an alias or a
 * username: what a name no run and no snapshot names is looked for by.
 */
export function namedNow(
  orgs: ReadonlyArray<{ alias?: string; username?: string; orgId?: string }>,
  at: number,
): AliasSeen[] {
  return orgs.flatMap(({ alias, username, orgId }) =>
    orgId !== undefined && isOrganizationId(orgId)
      ? [alias, username]
          .filter((name): name is string => name !== undefined && name !== '')
          .map((name) => ({ alias: name, organizationId: orgId, at, now: true as const }))
      : [],
  );
}

/**
 * The org an entry says its run wrote to, beside the alias it is filed under:
 * a masking says which org answered it, and an org named by a username has its
 * id for name.
 */
function orgSaidBy(entry: OrgOfEntry): string | undefined {
  return [entry.details?.organizationId, entry.orgAlias].find(
    (told): told is string => typeof told === 'string' && isOrganizationId(told),
  );
}

/** What the alias an entry is filed under was last seen to name by its run's end, and first after. */
function seenAround(
  entry: OrgOfEntry,
  seen: readonly AliasSeen[],
): { before?: AliasSeen; after?: AliasSeen } {
  const ended = Date.parse(entry.timestamp);
  let before: AliasSeen | undefined;
  let after: AliasSeen | undefined;
  for (const one of seen) {
    if (one.alias !== entry.orgId) continue;
    if (one.at <= ended) {
      if (before === undefined || one.at >= before.at) before = one;
    } else if (after === undefined || one.at < after.at) after = one;
  }
  return { before, after };
}

/**
 * The org the run of an entry that {@link namesNoOrgId} is listed with: told,
 * by what its name was seen to name before it, or beside it; only deduced,
 * when its alias was given to another org since, or was seen later alone; none
 * when its alias changed hands about then, or when nothing says what it named.
 */
export function orgOfRun(entry: OrgOfEntry, seen: readonly AliasSeen[]): OrgOfRun | undefined {
  const said = orgSaidBy(entry);
  if (said !== undefined) return { organizationId: said, deduced: false };
  const { before, after } = seenAround(entry, seen);
  const nearest = before ?? after;
  if (nearest === undefined) return undefined;
  const { organizationId } = nearest;
  // No two orgs of Salesforce have one username.
  if (!isOwnAlias(entry.orgId, undefined)) return { organizationId, deduced: false };
  if (after === undefined) return { organizationId, deduced: false };
  const soon = after.at - Date.parse(entry.timestamp) <= SOON_AFTER_MS;
  if (before === undefined) return { organizationId, deduced: after.now === true || !soon };
  if (sameAuditOrg(before.organizationId, after.organizationId)) {
    return { organizationId, deduced: false };
  }
  return soon ? undefined : { organizationId, deduced: true };
}

/**
 * An entry that names its org by an alias, as it is listed: under its org's
 * Organization Id, the alias kept beside, when the org is told; under its
 * alias, the org it may be of beside, when that is only deduced; as it is on
 * disk when nothing says.
 */
export function underItsOrg(entry: AuditLogEntry, seen: readonly AliasSeen[]): AuditLogEntry {
  if (entry.orgId === undefined || !namesNoOrgId(entry)) return entry;
  // Said anew each time: what was deduced from less is no evidence.
  const filed = { ...entry };
  delete filed.likelyOrgId;
  const org = orgOfRun(filed, seen);
  if (org === undefined) return filed;
  if (org.deduced) return { ...filed, likelyOrgId: org.organizationId };
  // Named by a username, it is named by its id alone: a username is a person's login.
  const alias = filed.orgAlias ?? (isOwnAlias(entry.orgId, undefined) ? entry.orgId : undefined);
  return {
    ...filed,
    orgId: org.organizationId,
    ...(alias !== undefined ? { orgAlias: alias } : {}),
  };
}

/**
 * Whether an entry's run wrote to an org, or may have. A sweep holds back what
 * may be another run's, so one that cannot be told counts: missed, it had a
 * person's record deleted. Filed under an alias, a run is another org's only
 * when its entry says so, or when its alias was seen to name that org both
 * before it and after: seen on one side alone, or to name two, the alias may
 * have been given to this org before the run, as that of a scratch org made
 * again is.
 *
 * @param entry - As it is on disk, not as {@link underItsOrg} lists it.
 * @param organizationIds - The ids the org goes by (`auditOrgKeysOf`).
 */
export function mayBeOfOrg(
  entry: OrgOfEntry,
  organizationIds: readonly string[],
  seen: readonly AliasSeen[],
): boolean {
  if (!namesNoOrgId(entry)) return isOfOrg(entry.orgId, organizationIds);
  const said = orgSaidBy(entry);
  if (said !== undefined) return isOfOrg(said, organizationIds);
  const { before, after } = seenAround(entry, seen);
  return (
    before === undefined ||
    after === undefined ||
    !sameAuditOrg(before.organizationId, after.organizationId) ||
    isOfOrg(before.organizationId, organizationIds)
  );
}
