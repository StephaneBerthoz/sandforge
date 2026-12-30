/**
 * The names a DataOps store keeps what it holds of an org under.
 *
 * `sandforge dataops` and `sandforge backup` know an org by the alias their
 * line gives, and keep a snapshot, a set of slices and the place a masking
 * stopped at under it. An org has as many aliases as one gives it: under
 * another one, a masking left stopped was not found, a run masked every record
 * a second time beside it, and a snapshot was refused the very org it was
 * taken from. And an alias may name another org than it did, a sandbox
 * refreshed. A snapshot and a set say the Organization Id they were read from:
 * what is kept of an org is told by it, whatever its name.
 */

import type { ConfigStore } from '../../core/storage/ConfigStore.js';
import type { RunsPutBackDeps } from './restoredRuns.js';
import { BackupSetStore } from './slices/backupSet.js';

/** An org, by the name a line or the registry gives it, and by its Organization Id where known. */
export interface OrgKept {
  alias?: string;
  organizationId: string | undefined;
}

/** What a backup's metadata, or a set of slices, says of its org. */
interface KeptOf {
  orgId?: unknown;
  organizationId?: unknown;
}

/** The key a backup's metadata is kept under, before its id. */
const BACKUP_PREFIX = 'backup:';

/** Whether two Organization Ids, of 15 or 18 characters, are one org's. */
function sameOrg(a: string, b: string): boolean {
  return a.slice(0, 15) === b.slice(0, 15);
}

/** Whether what is kept says it is of the org `organizationId`. */
function isOf(kept: KeptOf | undefined, organizationId: string): boolean {
  return typeof kept?.organizationId === 'string' && sameOrg(kept.organizationId, organizationId);
}

/**
 * The names the store keeps what it holds of an org under, each once: the
 * alias given, its Organization Id, and any other alias a snapshot or a set of
 * it was taken under.
 */
export function namesKeptOf(store: ConfigStore, { alias, organizationId }: OrgKept): string[] {
  const names = new Set(alias !== undefined ? [alias] : []);
  if (organizationId === undefined) return [...names];
  names.add(organizationId);
  const taken = (kept: KeptOf | undefined): void => {
    if (typeof kept?.orgId === 'string' && isOf(kept, organizationId)) names.add(kept.orgId);
  };
  for (const key of store.getKeysByPrefix(BACKUP_PREFIX)) {
    // `backup:<id>` is a snapshot; `backup:<id>:<object>` holds its records.
    if (!key.slice(BACKUP_PREFIX.length).includes(':')) taken(store.get<KeptOf>(key));
  }
  for (const set of new BackupSetStore(store).list()) taken(set);
  return [...names];
}

/**
 * The name the store keeps the backup or the set of slices `id` under, when it
 * says it was taken from this org: the one to ask for it by. The alias given
 * otherwise, and of one that does not say its org.
 */
export function nameTakenUnder(
  store: ConfigStore,
  id: string,
  { alias, organizationId }: OrgKept & { alias: string },
): string {
  if (organizationId === undefined) return alias;
  const kept = store.get<KeptOf>(`${BACKUP_PREFIX}${id}`) ?? new BackupSetStore(store).get(id);
  return typeof kept?.orgId === 'string' && isOf(kept, organizationId) ? kept.orgId : alias;
}

/** A masking a store keeps, as much as says which org it ran in. */
export interface MaskingOfOrg {
  /** Its run, the first of those it carries on, whose snapshot it holds to. */
  id: string;
  set?: { organizationId?: string };
}

/**
 * The Organization Id of the org a masking ran in, as its set of slices or the
 * snapshot of its run says it; undefined when neither does.
 */
export function orgOfMasking(
  store: Pick<ConfigStore, 'get'>,
  { id, set }: MaskingOfOrg,
): string | undefined {
  if (set) return set.organizationId;
  const kept = store.get<KeptOf>(`${BACKUP_PREFIX}${id}-snapshot`);
  return typeof kept?.organizationId === 'string' ? kept.organizationId : undefined;
}

/**
 * The Organization Id a masking ran in and the one of the org now, where they
 * are two orgs: the records it had gone past there hold their values here.
 * Undefined when they are one, or when either is not known. Both are given as
 * long as the shorter, of 15 or 18 characters.
 */
export function ranInAnotherOrg(
  store: Pick<ConfigStore, 'get'>,
  masking: MaskingOfOrg,
  now: string | undefined,
): { was: string; now: string } | undefined {
  const was = orgOfMasking(store, masking);
  if (was === undefined || now === undefined || sameOrg(was, now)) return undefined;
  const long = Math.min(was.length, now.length);
  return { was: was.slice(0, long), now: now.slice(0, long) };
}

/** The other names an org is kept under, and what tells a masking kept under one of them for its own. */
export interface OtherNames {
  names: readonly string[];
  holds: (masking: MaskingOfOrg) => boolean;
}

/**
 * {@link OtherNames} of an org, beside the one it is asked by. A masking kept
 * under one of them is the org's when it says so itself: the alias it was kept
 * under may have named two orgs in turn.
 */
export function otherNamesOf(store: ConfigStore, org: OrgKept & { alias: string }): OtherNames {
  const { alias, organizationId } = org;
  if (organizationId === undefined) return { names: [], holds: () => false };
  return {
    names: namesKeptOf(store, org).filter((name) => name !== alias),
    holds: (masking) => {
      const of = orgOfMasking(store, masking);
      return of !== undefined && sameOrg(of, organizationId);
    },
  };
}

/**
 * The sets of slices a store holds of an org, but for those that say they are
 * of another: an alias may name another org than it did, a sandbox refreshed.
 */
export function setsOfOrg(store: ConfigStore, organizationId: string): RunsPutBackDeps['sets'] {
  const kept = new BackupSetStore(store);
  return {
    list: (orgId) =>
      kept
        .list(orgId)
        .filter((set) => set.organizationId === undefined || isOf(set, organizationId)),
    get: (setId) => kept.get(setId),
    save: (set) => kept.save(set),
  };
}
