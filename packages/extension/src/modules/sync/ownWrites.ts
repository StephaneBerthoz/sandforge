/**
 * What tells a run settled by "newest wins" that the target's date is its own
 * doing: the last writes of a saved configuration, each kept as the span of
 * the target's `LastModifiedDate` it left and the user it wrote as, with the
 * newest `LastModifiedDate` its read of the source had seen.
 *
 * A record edited in the source while a run was going — after its read, before
 * the write — was older there than the run's own write in the target. Every
 * later run took that write for an edit made in the target, kept the target's
 * value and wrote the record once more, newer still: the edit reached the
 * target only once the source was edited again. The target last changed by such
 * a write was changed by nobody, and the source by an edit the run never saw:
 * the source is the newest.
 *
 * Every date is the orgs' own, read back from them: this machine's clock says
 * nothing here. A configuration that is not saved keeps none, and compares the
 * two dates alone.
 */

import * as z from 'zod';
import type { SyncConfig, SyncObjectConfig } from '@sandforge/shared';
import { sanitizeSoqlObjectName } from '@sandforge/shared';
import { readKept } from '../../core/storage/unreadKept.js';
import { isRecordId } from '../dataops/RecordRemoval.js';
import type { OperationOutcome } from './DataSync.js';
import { organizationIdsShape } from './replacedOrgs.js';
import { betweenSameOrgs } from './runOrganization.js';
import { orgDateTime } from './SyncDelta.js';

type Row = Record<string, unknown>;

/** Most writes kept per object: a run that leaves records unwritten leaves the one before it to say theirs. */
const KEPT_PER_OBJECT = 10;

/** Most objects a configuration keeps writes of. */
const KEPT_PER_CONFIG = 5_000;

/** Most of the records an object's write answered for whose dates are read back: one statement's. */
const SAMPLED = 200;

const orgIdSchema = z.string().min(1).max(200);

/** One write of an object by a configuration's run. */
export const ownWriteSchema = z.object({
  sourceOrgId: orgIdSchema,
  targetOrgId: orgIdSchema,
  ...organizationIdsShape,
  objectApiName: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,79}$/),
  /** The newest `LastModifiedDate` of the source records it wrote, as it read them. */
  readUpTo: z.iso.datetime(),
  /** The span of the target's `LastModifiedDate` its writes left, both ends in it. */
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  /** The user the target says made them. */
  userId: z.string().refine((value) => isRecordId(value), 'not a user id'),
});

export type OwnWrite = z.infer<typeof ownWriteSchema>;

const ownWritesSchema = z.object({
  version: z.literal(1),
  entries: z.array(ownWriteSchema).max(KEPT_PER_CONFIG),
});

/** What the store keeps under `key`, as a line about it names it. */
export const ownWritesNamed = (key: string): string => `What the runs of a sync wrote, ${key},`;

/** Whether what a store holds reads as a configuration's writes. */
export const areOwnWrites = (raw: unknown): boolean => ownWritesSchema.safeParse(raw).success;

/**
 * What a store holds, read as a configuration's writes; anything else is none, and is said.
 *
 * @param key - What the store keeps them under.
 */
export function readOwnWrites(raw: unknown, key: string): OwnWrite[] {
  return readKept(ownWritesSchema, raw, ownWritesNamed(key))?.entries ?? [];
}

/** `entries` with `write` added, the oldest of its object dropped past what is kept. */
export function withOwnWrite(
  entries: readonly OwnWrite[],
  write: OwnWrite,
): { version: 1; entries: OwnWrite[] } {
  const same = (entry: OwnWrite): boolean =>
    betweenSameOrgs(entry, write) && entry.objectApiName === write.objectApiName;
  const others = entries.filter((entry) => !same(entry));
  const kept = [...entries.filter(same), write].slice(-KEPT_PER_OBJECT);
  return { version: 1, entries: [...others, ...kept].slice(-KEPT_PER_CONFIG) };
}

/** Where a saved configuration's writes are kept: see `SyncConfigStore`. */
export interface SyncOwnWritesStore {
  /** The writes kept, or `null` when no configuration is saved under that id. */
  load(configId: string): OwnWrite[] | null;
  record(configId: string, write: OwnWrite): void;
}

/** Whether a run of `config` settles by date what the target holds. */
export function settlesByDate(config: Pick<SyncConfig, 'direction' | 'conflictStrategy'>): boolean {
  return config.direction === 'bidirectional' && config.conflictStrategy === 'newest_wins';
}

/** Whether an object's write goes over records the target holds. */
export function writesOverHeld(object: Pick<SyncObjectConfig, 'operation'>): boolean {
  return object.operation === 'upsert' || object.operation === 'update';
}

/** The writes a store keeps of one object between a configuration's two orgs. */
export function ownWritesOf(
  store: Pick<SyncOwnWritesStore, 'load'> | undefined,
  config: Pick<SyncConfig, 'id' | 'sourceOrgId' | 'targetOrgId'>,
  objectApiName: string,
): OwnWrite[] {
  return (store?.load(config.id) ?? []).filter(
    (write) =>
      write.sourceOrgId === config.sourceOrgId &&
      write.targetOrgId === config.targetOrgId &&
      write.objectApiName === objectApiName,
  );
}

/**
 * Whether the target's record was last changed by one of `writes`, and the
 * source's since that write read it. A record the write kept as the target
 * held it, its source unchanged since, is not: the target's value stays.
 */
export function overtakenByOwnWrite(
  source: { modifiedAt: unknown },
  target: { modifiedAt: unknown; modifiedBy: unknown },
  writes: readonly OwnWrite[],
): boolean {
  const [read, held] = [orgDateTime(source.modifiedAt), orgDateTime(target.modifiedAt)];
  const user = typeof target.modifiedBy === 'string' ? target.modifiedBy.slice(0, 15) : undefined;
  if (read === null || held === null || user === undefined) return false;
  // Every one of them is `toISOString`'s, which sorts as time does.
  return writes.some(
    (write) =>
      write.userId.slice(0, 15) === user &&
      write.from <= held &&
      held <= write.to &&
      read > write.readUpTo,
  );
}

/** `ids`, or as many of them as one statement names, spread over them, both ends in. */
function sampleOf(ids: readonly string[]): string[] {
  if (ids.length <= SAMPLED) return [...ids];
  const step = (ids.length - 1) / (SAMPLED - 1);
  return Array.from({ length: SAMPLED }, (_, at) => ids[Math.round(at * step)]);
}

/** The writes of one run, noted as it goes and kept once they are through. */
export class OwnWritesOfRun {
  private readonly readUpTo = new Map<string, string>();
  private readonly written = new Map<string, string[]>();

  constructor(
    private readonly config: SyncConfig,
    private readonly store: SyncOwnWritesStore,
    private readonly query: (soql: string) => Promise<readonly unknown[]>,
  ) {}

  /**
   * What a run of `config` notes its writes with: nothing for one that does
   * not settle by date, is not saved, or has no way to read the target.
   */
  static of(
    config: SyncConfig,
    store: SyncOwnWritesStore | undefined,
    query: ((soql: string) => Promise<readonly unknown[]>) | undefined,
  ): OwnWritesOfRun | undefined {
    if (!store || !query || !settlesByDate(config) || store.load(config.id) === null) {
      return undefined;
    }
    return new OwnWritesOfRun(config, store, query);
  }

  /** The source records an object's write is about to carry, as they were read. */
  read(objectApiName: string, sources: readonly Row[]): void {
    let newest = this.readUpTo.get(objectApiName);
    for (const source of sources) {
      const at = orgDateTime(source.LastModifiedDate);
      if (at !== null && (newest === undefined || at > newest)) newest = at;
    }
    if (newest !== undefined) this.readUpTo.set(objectApiName, newest);
  }

  /** What an object's write answered. */
  wrote(objectApiName: string, outcomes: readonly OperationOutcome[]): void {
    const ids = this.written.get(objectApiName) ?? [];
    for (const { success, id } of outcomes) if (success && id && isRecordId(id)) ids.push(id);
    this.written.set(objectApiName, ids);
  }

  /**
   * Keep the writes, once the last is through: for each object, the dates and
   * the user the target gives a sample of the records written, one statement.
   * Another user's are left out — an automation's, a person's. Answers what
   * could not be kept, by object: it fails no run, and the next compares the
   * dates alone.
   */
  async keep(): Promise<Map<string, string>> {
    const unkept = new Map<string, string>();
    for (const [objectApiName, ids] of this.written) {
      const readUpTo = this.readUpTo.get(objectApiName);
      if (readUpTo === undefined || ids.length === 0) continue;
      try {
        const list = sampleOf(ids)
          .map((id) => `'${id}'`)
          .join(', ');
        const rows = await this.query(
          `SELECT LastModifiedDate, LastModifiedById FROM ${sanitizeSoqlObjectName(objectApiName)} ` +
            `WHERE Id IN (${list})`,
        );
        const span = spanOf(rows as readonly Row[]);
        if (!span) continue;
        const { sourceOrgId, targetOrgId } = this.config;
        this.store.record(this.config.id, {
          sourceOrgId,
          targetOrgId,
          objectApiName,
          readUpTo,
          ...span,
        });
      } catch (err: unknown) {
        unkept.set(objectApiName, err instanceof Error ? err.message : String(err));
      }
    }
    this.written.clear();
    return unkept;
  }
}

/** The span of the dates of the user most of `rows` were last changed by; none where no row says both. */
function spanOf(rows: readonly Row[]): Pick<OwnWrite, 'from' | 'to' | 'userId'> | undefined {
  const byUser = new Map<string, string[]>();
  for (const row of rows) {
    const at = orgDateTime(row.LastModifiedDate);
    const user = row.LastModifiedById;
    if (at === null || typeof user !== 'string' || !isRecordId(user)) continue;
    byUser.set(user, [...(byUser.get(user) ?? []), at]);
  }
  const [most] = [...byUser].sort(([, a], [, b]) => b.length - a.length);
  if (!most) return undefined;
  const dates = most[1].sort();
  return { from: dates[0], to: dates[dates.length - 1], userId: most[0] };
}
