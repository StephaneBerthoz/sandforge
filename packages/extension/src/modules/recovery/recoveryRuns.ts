/**
 * The maskings and the frozen loads of a sandbox wherever they ran, read for
 * its way back into service: in the editor, whose audit trail the window
 * keeps; by `sandforge dataops`, in its default store; and by the mask and
 * frozen resources of an environment's apply, each in its own store in the
 * state's folder. Every one of them is a DataOps or a Frozen Dataset handler
 * keeping its runs in an audit trail, read here as the window's is.
 *
 * Those of the command line are filed by the Organization Id of the org they
 * ran on — an environment's folder is the org's, a run's own entry names it,
 * or, of a run recorded before it did, its snapshot or its set of slices —,
 * never by the alias a CI step gave: the recommended
 * recovery is an apply in CI right after the refresh, before any window has
 * noticed it. A masking is counted once, by the id of its run, whichever
 * store holds it.
 *
 * With each masking, the newest verification of the snapshot it took, or of
 * its set of slices, or, of a resume, of the snapshot of the run it carries
 * on, made since it ran: its verdict and counts, as its audit
 * entry keeps them — never a value nor a record Id.
 *
 * ```
 * <journal>/backups/snapshots.json                              sandforge dataops
 * <journal>/env/<organizationId>/<env>/dataops/<r>/snapshots.json   a mask resource
 * <journal>/env/<organizationId>/<env>/frozen/<r>/cli-store.json    a frozen resource
 * ```
 */

import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  AUDIT_TRAIL_LIMIT,
  checkpointOrganizationIdSchema,
  type AuditLogEntry,
  type RecoveryStatus,
} from '@sandforge/shared';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import type { ConfigEntry } from '../../core/storage/ConfigStoreBackend.js';
import { AuditTrailStore } from '../audit/auditTrail.js';
import { organizationKey } from '../checkpoint/OrgCheckpointStore.js';
import { organizationIdsAmong, type DataChangeOrg } from '../dataops/dataChangesKept.js';
import { recognizedSinceKept, type RecognizedSinceKept } from '../dataops/recognizedSince.js';
import { BACKUP_SET_PREFIX } from '../dataops/slices/backupSet.js';

/** A masking as step 3 counts it: when, where it ran, and its verification. */
export type RecoveryMasking = NonNullable<RecoveryStatus['masking']>;

type RecoveryVerification = NonNullable<RecoveryMasking['verification']>;

/** A masking run, by the id its snapshot and its audit entry name it with. */
export type RecoveryMaskingRun = RecoveryMasking & { runId: string };

/** The file `sandforge dataops` keeps its store in, and an environment's mask resource its own. */
const DATAOPS_STORE_FILE = 'snapshots.json';

/** The file `sandforge frozen` keeps its audit trail in, in a frozen resource's sas. */
const FROZEN_STORE_FILE = 'cli-store.json';

/** A verdict, from the outcome its audit entry was recorded with. */
const VERDICT_OF: Readonly<Record<string, RecoveryVerification['verdict']>> = {
  success: 'clean',
  partial: 'incomplete',
  failure: 'left',
};

/** A count of an entry's details, or 0. */
function countOf(details: AuditLogEntry['details'], key: string): number {
  const value = details?.[key];
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;
}

/** What an entry's details say a resume of the masking left: its fields, joined in one text. */
function leftByResumeOf(details: AuditLogEntry['details']): RecognizedSinceKept {
  const fields = details?.['recognizedSince'];
  return recognizedSinceKept({
    ...(typeof fields === 'string'
      ? { recognizedSince: fields.split(', ').filter((field) => field !== '') }
      : {}),
    ...(details?.['recognizedSinceUnread'] === true ? { recognizedSinceUnread: true } : {}),
  });
}

/** A verification, as step 3 says it, from the audit entry its handler recorded. */
function verificationOf(entry: AuditLogEntry): RecoveryVerification | undefined {
  const verdict = VERDICT_OF[entry.outcome ?? ''];
  if (verdict === undefined) return undefined;
  const details = entry.details;
  return {
    verifiedAt: new Date(entry.timestamp).toISOString(),
    verdict,
    verified: countOf(details, 'verified'),
    valuesLeft: countOf(details, 'valuesLeft'),
    foundElsewhere: countOf(details, 'foundElsewhere'),
    ...(typeof details?.['historyLeft'] === 'number'
      ? { historyLeft: countOf(details, 'historyLeft') }
      : {}),
    ...(typeof details?.['feedLeft'] === 'number'
      ? { feedLeft: countOf(details, 'feedLeft') }
      : {}),
    recordsGone: countOf(details, 'recordsGone'),
    recordsNotRead: countOf(details, 'recordsNotRead'),
    ...(typeof details?.['recordsNotKept'] === 'number'
      ? { recordsNotKept: countOf(details, 'recordsNotKept') }
      : {}),
    ...(typeof details?.['tiedHolding'] === 'number'
      ? { tiedHolding: countOf(details, 'tiedHolding') }
      : {}),
    ...leftByResumeOf(details),
  };
}

/**
 * What a masking run's audit entry keeps for the way back into service, read
 * by {@link commandLineMaskingsOf}: the Organization Id of the org it ran on,
 * which the entry of `sandforge dataops` otherwise names by the alias of the
 * line alone, and of a resume of whole objects, the run it carries on — the
 * first of them, whose snapshot keeps what every resume wrote over, and
 * which a resume's verification reads. A run is attributed by its own entry,
 * not by its snapshot's metadata: deleting the snapshot once the
 * verification is clean, as `dataops copies` prints, took the masking out of
 * step 3, and a resume, which takes none, was never counted.
 *
 * @param org - The org's Organization Ids, as its data-change marks are kept by: the newest kept.
 * @param resumes - Of a resume of whole objects, the run it carries on.
 */
export function maskingRunDetails(
  org: DataChangeOrg,
  resumes: string | undefined,
): Record<string, string> {
  const [organizationId] = organizationIdsAmong([org.refreshed, org.registered]);
  return {
    ...(organizationId !== undefined ? { organizationId } : {}),
    ...(resumes !== undefined ? { resumes } : {}),
  };
}

/** What a masking run's verification reads: its snapshot, or its set of slices, or, of a resume, the snapshot of the run it carries on. */
function backupsOf(run: AuditLogEntry): string[] {
  const setId = run.details?.['setId'];
  const resumes = run.details?.['resumes'];
  return [
    ...(run.operationId !== undefined ? [`${run.operationId}-snapshot`] : []),
    ...(typeof setId === 'string' ? [setId] : []),
    ...(typeof resumes === 'string' ? [`${resumes}-snapshot`] : []),
  ];
}

/**
 * The maskings of a trail that ended a success, newest first, of those
 * `keep` keeps: each with the newest verification made since it ran of the
 * snapshot it took, or of its set of slices.
 */
export function maskingsOfTrail(
  store: Pick<ConfigStore, 'get' | 'set'>,
  by: RecoveryMasking['by'],
  keep: (entry: AuditLogEntry) => boolean,
): RecoveryMaskingRun[] {
  const entries = new AuditTrailStore(store).list({ limit: AUDIT_TRAIL_LIMIT }).entries;
  const checks = entries.filter((one) => one.action === 'masking_verify' && keep(one));
  return entries
    .filter((one) => one.action === 'anonymize_execute' && one.outcome === 'success' && keep(one))
    .map((run): RecoveryMaskingRun => {
      const backups = backupsOf(run);
      const ran = Date.parse(run.timestamp);
      // Newest first: the first one of its backups made since it ran.
      const check = checks.find(
        (one) =>
          typeof one.details?.['backup'] === 'string' &&
          backups.includes(one.details['backup']) &&
          Date.parse(one.timestamp) >= ran,
      );
      const verification = check !== undefined ? verificationOf(check) : undefined;
      return {
        // An entry kept before its run's id was recorded is its own.
        runId: run.operationId ?? run.id,
        at: new Date(run.timestamp).toISOString(),
        by,
        ...(run.details?.['keptNoValues'] === true ? { keptNoValues: true as const } : {}),
        ...(verification !== undefined ? { verification } : {}),
      };
    });
}

/** The newest masking of the lists, each run counted once whichever list holds it. */
export function newestMaskingOf(
  ...lists: ReadonlyArray<readonly RecoveryMaskingRun[]>
): RecoveryMasking | undefined {
  const seen = new Set<string>();
  const runs = lists.flat().filter((run) => {
    if (seen.has(run.runId)) return false;
    seen.add(run.runId);
    return true;
  });
  const newest = runs.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  if (newest === undefined) return undefined;
  return {
    at: newest.at,
    by: newest.by,
    ...(newest.keptNoValues === true ? { keptNoValues: true as const } : {}),
    ...(newest.verification !== undefined ? { verification: newest.verification } : {}),
  };
}

/**
 * A store the command line keeps in a JSON file, read once, as a ConfigStore
 * that writes nothing; none when the file is not there or does not read.
 */
async function storeIn(file: string): Promise<ConfigStore | undefined> {
  let data: Record<string, ConfigEntry>;
  try {
    data = JSON.parse(await readFile(file, 'utf8')) as Record<string, ConfigEntry>;
  } catch {
    return undefined;
  }
  if (typeof data !== 'object' || data === null) return undefined;
  const store = new ConfigStore({ getData: () => data, setData: () => undefined });
  store.initialize();
  return store;
}

/** The folders in `dir`, by name; none when it is not there. */
async function foldersIn(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir, { withFileTypes: true }))
      .filter((one) => one.isDirectory())
      .map((one) => one.name);
  } catch {
    return [];
  }
}

/** The key an Organization Id is filed by, or none for what is not one. */
function keyOf(organizationId: string | undefined): string | undefined {
  if (
    organizationId === undefined ||
    !checkpointOrganizationIdSchema.safeParse(organizationId).success
  ) {
    return undefined;
  }
  return organizationKey(organizationId);
}

/** Every store of a kind the environments applied to the org keep: `<env>/<kind>/<resource>/<file>`. */
async function environmentStoresOf(
  journalDir: string,
  key: string,
  kind: 'dataops' | 'frozen',
  file: string,
): Promise<ConfigStore[]> {
  const folder = join(journalDir, 'env', key);
  const stores: ConfigStore[] = [];
  for (const env of await foldersIn(folder)) {
    for (const resource of await foldersIn(join(folder, env, kind))) {
      const store = await storeIn(join(folder, env, kind, resource, file));
      if (store !== undefined) stores.push(store);
    }
  }
  return stores;
}

/**
 * The maskings the command line ran on the org: `sandforge dataops` in its
 * default store, those whose entry names it — or, recorded before an entry
 * did, whose snapshot or set of slices was taken of it —, and the mask
 * resources of every environment applied to it. Newest first.
 */
export async function commandLineMaskingsOf(
  journalDir: string,
  organizationId: string,
): Promise<RecoveryMaskingRun[]> {
  const key = keyOf(organizationId);
  if (key === undefined) return [];
  const runs: RecoveryMaskingRun[] = [];
  const own = await storeIn(join(journalDir, 'backups', DATAOPS_STORE_FILE));
  if (own !== undefined) {
    // Up to 1.95, its entries named the org by the alias of the line. A run
    // names the org it ran on in its own entry (`maskingRunDetails`); one
    // recorded before it did is the org's when its snapshot, or its set, was
    // taken of it.
    const takenOf = (backup: string): boolean => {
      const meta =
        own.get<{ organizationId?: unknown }>(`backup:${backup}`) ??
        own.get<{ organizationId?: unknown }>(`${BACKUP_SET_PREFIX}${backup}`);
      const id = meta?.organizationId;
      return typeof id === 'string' && keyOf(id) === key;
    };
    const ranOn = (run: AuditLogEntry): boolean => {
      const named = run.details?.['organizationId'];
      return typeof named === 'string' ? keyOf(named) === key : backupsOf(run).some(takenOf);
    };
    const theirs = new AuditTrailStore(own)
      .list({ limit: AUDIT_TRAIL_LIMIT })
      .entries.filter((one) => one.action === 'anonymize_execute' && ranOn(one));
    const ofTheOrg = new Set(theirs.map((one) => one.operationId));
    // A verification is of the org when it read what one of its runs kept,
    // whether or not that copy is still on disk.
    const kept = new Set(theirs.flatMap(backupsOf));
    runs.push(
      ...maskingsOfTrail(own, 'dataops', (one) =>
        one.action === 'masking_verify'
          ? typeof one.details?.['backup'] === 'string' && kept.has(one.details['backup'])
          : ofTheOrg.has(one.operationId),
      ),
    );
  }
  for (const store of await environmentStoresOf(journalDir, key, 'dataops', DATAOPS_STORE_FILE)) {
    runs.push(...maskingsOfTrail(store, 'env', () => true));
  }
  return runs.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

/**
 * When the frozen resources of the environments applied to the org loaded it
 * a success, newest first.
 */
export async function commandLineFrozenLoadsOf(
  journalDir: string,
  organizationId: string,
): Promise<string[]> {
  const key = keyOf(organizationId);
  if (key === undefined) return [];
  const loads: string[] = [];
  for (const store of await environmentStoresOf(journalDir, key, 'frozen', FROZEN_STORE_FILE)) {
    loads.push(
      ...new AuditTrailStore(store)
        .list({ limit: AUDIT_TRAIL_LIMIT })
        .entries.filter((one) => one.action === 'frozen_load' && one.outcome === 'success')
        .map((one) => new Date(one.timestamp).toISOString()),
    );
  }
  return loads.sort((a, b) => Date.parse(b) - Date.parse(a));
}
