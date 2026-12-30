/**
 * What the backups kept on this machine hold of the rows a masking would
 * write over, as the page says it before the run.
 *
 * A backup taken under a filter counts what it holds and says the filter: it
 * was counted as holding nothing, so the page said 0 rows, and masked for
 * good, of a backup its own list gave 8 records. And an object the latest
 * backup lacks may be in one before it, or in a set of slices, which no
 * masking puts out of reach.
 */
import type { AnonymizeCoverageObject, BackupObjectHeld } from '@sandforge/shared';
import { filterInWords } from '@sandforge/shared';
import type { BackupSet } from './slices/backupSet.js';

/** A backup kept on this machine, as its metadata records it. */
export interface KeptBackup {
  operationId: string;
  timestamp: string;
  /** Per object, the rows it holds, and whether, and why, it stopped with the object holding more. */
  objects: BackupObjectHeld[];
  /** Of one a masking took, its template: it keeps the fields that one masks, and no others. */
  maskedWith?: string;
}

/** A masking about to be asked for, as far as one object of it goes. */
export interface ObjectToMask {
  objectApiName: string;
  /** The filter the run holds its rows to; every row when absent. */
  where: string | undefined;
  /** The rows it would mask, as the org counts them; null when it would not. */
  rows: number | null;
  templateId: string;
}

/** The store of the backups' metadata, as far as this reads it. */
interface MetadataStore {
  getKeysByPrefix(prefix: string): string[];
  get<T>(key: string): T | undefined;
}

/** What a coverage says of one object's backups. */
export type HeldOfObject = Pick<
  AnonymizeCoverageObject,
  | 'backedUp'
  | 'truncated'
  | 'stoppedAt'
  | 'notWritable'
  | 'filtered'
  | 'underFilter'
  | 'otherFields'
  | 'rowsCut'
  | 'elsewhere'
>;

/** The backups of an org, the newest first; a slice is its set's, and is not one. */
export function backupsKeptOf(store: MetadataStore, orgId: string): KeptBackup[] {
  const kept: KeptBackup[] = [];
  for (const key of store.getKeysByPrefix('backup:')) {
    const operationId = key.slice('backup:'.length);
    if (operationId.includes(':')) continue;
    const meta = store.get<
      Partial<KeptBackup> & { orgId?: string; origin?: string; masking?: { templateId?: string } }
    >(key);
    if (meta?.orgId !== orgId || meta.origin === 'slice') continue;
    const maskedWith = meta.masking?.templateId;
    kept.push({
      operationId,
      timestamp: meta.timestamp ?? '',
      objects: meta.objects ?? [],
      ...(maskedWith !== undefined ? { maskedWith } : {}),
    });
  }
  return kept.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
}

/** The sets of slices that are over, each as the one backup its slices make: an open one says itself. */
export function setsAsBackups(sets: readonly BackupSet[]): KeptBackup[] {
  return sets
    .filter((set) => set.state !== 'open')
    .map((set) => ({
      operationId: set.setId,
      timestamp: set.lastActivityAt,
      objects: set.objects.map(({ objectApiName, where, slices }) => ({
        objectApiName,
        recordCount: slices.reduce((rows, slice) => rows + slice.rows, 0),
        ...(where !== undefined ? { where } : {}),
      })),
      ...(set.templateId !== undefined ? { maskedWith: set.templateId } : {}),
    }));
}

const objectIn = (backup: KeptBackup, objectApiName: string): BackupObjectHeld | undefined =>
  backup.objects.find((o) => o.objectApiName.toLowerCase() === objectApiName.toLowerCase());

/**
 * What the backups hold of an object a masking is about to write over.
 *
 * @param backups - The org's, the newest first: the first is the one the page names.
 * @param sets - The org's sets of slices, as backups.
 */
export function heldByBackups(
  backups: readonly KeptBackup[],
  sets: readonly KeptBackup[],
  { objectApiName, where, rows, templateId }: ObjectToMask,
): HeldOfObject {
  // Rows under a filter are among those of the whole object, unless the read
  // of it stopped before its end; under another filter than the run's, which
  // of the run's rows they are is not known.
  const told = (held: BackupObjectHeld): boolean =>
    where === undefined ||
    held.where === where ||
    (held.where === undefined && held.truncated !== true);

  // What another template masked says nothing of the fields this one does.
  const ofItsFields = ({ maskedWith }: KeptBackup): boolean =>
    maskedWith === undefined || maskedWith === templateId;

  const latest = backups[0];
  const held = latest && objectIn(latest, objectApiName);
  const filter = held?.where === where ? undefined : held?.where;
  const sure = held && told(held) && ofItsFields(latest) ? held.recordCount : 0;

  let best: { timestamp: string; held: BackupObjectHeld } | undefined;
  if (rows === null || rows > sure || held?.truncated === true) {
    for (const backup of [...backups.slice(1), ...sets]) {
      const other = objectIn(backup, objectApiName);
      if (!other || !told(other) || !ofItsFields(backup)) continue;
      if (other.recordCount <= (best?.held.recordCount ?? sure)) continue;
      best = { timestamp: backup.timestamp, held: other };
    }
  }
  return {
    backedUp: held?.recordCount ?? 0,
    truncated: held?.truncated === true,
    ...(held?.stoppedAt ? { stoppedAt: held.stoppedAt } : {}),
    ...(held?.notWritable ? { notWritable: held.notWritable } : {}),
    ...(held && filter !== undefined
      ? {
          filtered: true as const,
          underFilter: {
            condition: filterInWords(filter),
            ...(told(held) ? {} : { otherRows: true as const }),
          },
        }
      : {}),
    ...(held && !ofItsFields(latest) ? { otherFields: true as const } : {}),
    ...(held && held.where === undefined && !told(held) ? { rowsCut: true as const } : {}),
    ...(best ? { elsewhere: { timestamp: best.timestamp, backedUp: best.held.recordCount } } : {}),
  };
}
