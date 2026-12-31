/**
 * Delta runs of a saved Sync configuration: each object reads only the
 * records its source changed since the object's last good run.
 *
 * The point a delta read starts from is a watermark: the source's latest
 * `SystemModstamp` for the object, read from the org before the run read the
 * object — the org's own time, never this machine's, whose clock can stand
 * minutes away from the org's. It is recorded once the object's run has
 * finished cleanly, and kept as it was when the run failed, stopped, was cut
 * short by a read bound, or could not carry a deletion: the next run then
 * reads from the same point and writes again what it reaches.
 *
 * A read starts five minutes before the org's time when the watermark was
 * read, or at the watermark itself when it is earlier. A record saved in a
 * transaction that had not committed when the watermark was read carries a
 * stamp below it, though no more than five minutes before that read; the
 * overlap reads it next time. A source nothing changed in since reads
 * nothing again: anchored on the watermark alone, a calm source read the five
 * minutes of changes before its last stamp again, and wrote them again, run
 * after run, hours later. A watermark recorded before the time of its read was
 * kept reads from five minutes before it. What the overlap reads twice is
 * written twice, which only a write that finds its record can do without
 * making a second copy: an upsert on an External ID, or an update by Id. The
 * bridge refuses a delta configuration holding any other operation.
 *
 * A watermark belongs to one scope. Recorded beside it is a fingerprint of
 * what decides which records the object reads and what it writes of them —
 * its filter, operation, key, mappings, transforms and add-ons, the run's
 * direction and conflict strategy, and whether it copies the files of its
 * records. A change to any of them reads the object whole once: the records
 * the target holds were written under another scope — with files turned on,
 * the records a delta read would pass over have files that were never copied.
 * So does a change of what the run anonymizes with, recorded apart for the
 * run to say it: anonymization turned on, the records a delta read would pass
 * over keep in the target the personal data an earlier run wrote as it read
 * it; turned off, or keyed by another salt, they keep pseudonyms the run no
 * longer writes.
 */

import { createHash } from 'node:crypto';
import * as z from 'zod';
import type {
  SyncConfig,
  SyncDeltaOutcome,
  SyncFieldsSince,
  SyncTextsOwed,
  SyncFullReadReason,
  SyncObjectConfig,
} from '@sandforge/shared';
import { sanitizeSoqlObjectName, syncMatchKeyOf } from '@sandforge/shared';
import { articleReads } from '../../core/common/articleReads.js';
import { assertSoqlIdentifier, assertSoqlWhere } from '../../core/common/soqlValidator.js';
import { queryAllPages, type PagedQuerySource, type QueryPage } from '../forge/queryAllPages.js';
import { keyBatches, simulationKey, soqlLiteral } from './SyncSimulation.js';
import { notSentAsRead } from './FieldMapping.js';
import { ORGANIZATION_ID, organizationIdsShape, type OrganizationIds } from './replacedOrgs.js';

/** How far before its watermark a delta read starts. */
export const DELTA_OVERLAP_MS = 5 * 60_000;

/** Most watermarks one configuration keeps: one per object, and a run takes at most this many. */
const MAX_WATERMARKS = 500;

/** Most fields of an object a watermark keeps: past what an object can have. */
const MAX_FIELDS = 2_000;
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,99}$/;

/** One object's watermark, as stored beside its configuration. */
export const syncWatermarkSchema = z.object({
  sourceOrgId: z.string().min(1).max(200),
  targetOrgId: z.string().min(1).max(200),
  objectApiName: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,79}$/),
  /** The source's latest `SystemModstamp` for the object before the run read it. */
  watermark: z.iso.datetime(),
  /** {@link scopeFingerprint} of the object as the run that recorded it ran it. */
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  /** When it was recorded, by this machine's clock: said, never read from. */
  recordedAt: z.iso.datetime(),
  /**
   * On a configuration that copies files: the newest stamp of a file link, a
   * file version or an attachment the run's lookups for files gained since
   * looked at, by the org's clock. The next run looks only past it, so files
   * already looked at are not found again run after run while the records do
   * not change and the watermark stays put.
   */
  filesSeen: z.iso.datetime().optional(),
  /**
   * When a removal took back records or files a run had created for the
   * object: the next run reads it whole, since the copies the watermark counted
   * on are gone. A clean run records over it.
   */
  removedAt: z.iso.datetime().optional(),
  /**
   * When a run found the target without any record of the object, before it
   * wrote one: the next run reads it whole too, until one ends clean and
   * records over it. Asked of the target alone, a refill cut short left it
   * holding some, and the next run read from the watermark of before.
   */
  emptiedAt: z.iso.datetime().optional(),
  /**
   * When a sandbox refresh was noticed to have replaced the target: the org
   * that answers now holds none of what the runs wrote, so the next run reads
   * the object whole. The watermark stays for what the source deleted since: a
   * sandbox refreshed from the source holds it still. A clean run records over
   * it.
   */
  refreshedAt: z.iso.datetime().optional(),
  /**
   * When a sandbox refresh was noticed to have replaced the source: its
   * records are another org's, stamped before the watermark among them, so the
   * next run reads the object whole. What the source deleted is not looked for
   * from the watermark, which dates from the org replaced.
   */
  sourceRefreshedAt: z.iso.datetime().optional(),
  ...organizationIdsShape,
  /**
   * The org's time, read before the watermark was: the next read starts five
   * minutes before it, or at the watermark when that is earlier. Absent from a
   * watermark recorded before it was kept, which reads from five minutes
   * before the watermark.
   */
  readAt: z.iso.datetime().optional(),
  /**
   * What the run that recorded it anonymized with ({@link anonymizedWithOf}):
   * the fingerprint of the salt kept where it ran, never the salt, or `run`,
   * then the rule it anonymized by. Absent when it wrote the personal data as
   * read.
   */
  anonymizedWith: z
    .string()
    .regex(/^(?:run|[0-9a-f]{12})(?:\+[a-z]+)?$/)
    .optional(),
  /**
   * The fields the object was last read whole with, for the next runs to name
   * those that came since (`fieldsSince`). Absent from a watermark recorded
   * before 1.96.0: the next run records those it writes.
   */
  fields: z.array(z.string().regex(FIELD_NAME)).max(MAX_FIELDS).optional(),
  /**
   * The texts runs left out of the object's records, the watermark moved past
   * them, since when and for the names of which objects: see `textsOwed`. A
   * run that reads the object whole and leaves none out records over it.
   */
  textsOwed: z
    .object({
      since: z.iso.datetime(),
      names: z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,79}$/)).max(MAX_WATERMARKS),
    })
    .optional(),
});

/** The fields as a watermark keeps them: names it reads back, and no more than it takes. */
export function fieldsKept(fields: readonly string[]): string[] {
  return fields.filter((name) => FIELD_NAME.test(name)).slice(0, MAX_FIELDS);
}

/** The objects whose names the next run between two orgs is awaited to read. */
const awaitedNamesSchema = z.object({
  sourceOrgId: z.string().min(1).max(200),
  targetOrgId: z.string().min(1).max(200),
  ...organizationIdsShape,
  objects: z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,79}$/)).max(MAX_WATERMARKS),
});

/** Every watermark of one configuration. */
export const syncDeltaStateSchema = z.object({
  version: z.literal(1),
  entries: z.array(syncWatermarkSchema).max(MAX_WATERMARKS),
  /** When "Run full next time" cleared them, so the next full read says why. */
  resetAt: z.iso.datetime().optional(),
  /**
   * The objects whose names a run that anonymizes could not read, for a
   * reason that may pass, and whose watermarks it left where they were for
   * the next run to read the same records again. Once each: a run that finds
   * the same object unread again records its watermarks, or a failure that
   * comes back would have every record written at every run. A run that reads
   * every name clears them. One entry for each pair of orgs: kept for the
   * last run alone, two sandboxes synced in turn each made the other's be
   * forgotten, and had every record written at every run.
   */
  awaitedNames: z.array(awaitedNamesSchema).max(MAX_WATERMARKS).optional(),
  /** Those of the last run alone, as versions up to 1.95.1 kept them: read with the others. */
  namesAwaited: awaitedNamesSchema.optional(),
});

export type SyncWatermark = z.infer<typeof syncWatermarkSchema>;
export type SyncDeltaState = z.infer<typeof syncDeltaStateSchema>;
/** See {@link SyncDeltaState.awaitedNames}. */
export type SyncAwaitedNames = z.infer<typeof awaitedNamesSchema>;

/** What the store holds for a configuration. */
export type SyncDeltaLoad =
  | { kind: 'none' }
  | { kind: 'stored'; state: SyncDeltaState }
  | { kind: 'unreadable'; issue: string };

/**
 * What a store holds, read as watermarks or not at all. Stored data that does
 * not read is never half used: every object of the run reads whole, says why,
 * and the first clean run records over it.
 */
export function readDeltaState(raw: unknown): SyncDeltaLoad {
  if (raw === undefined || raw === null) return { kind: 'none' };
  const parsed = syncDeltaStateSchema.safeParse(raw);
  if (parsed.success) return { kind: 'stored', state: parsed.data };
  const issue = parsed.error.issues[0];
  return { kind: 'unreadable', issue: `${issue.path.join('.') || 'state'}: ${issue.message}` };
}

/**
 * Where the watermarks of the run's configuration are kept: see
 * `SyncConfigStore`.
 */
export interface SyncDeltaStore {
  /**
   * The watermarks of a configuration, or `null` when no configuration is
   * saved under that id: a watermark is kept for a saved configuration only,
   * since nothing else is ever run again under the same id.
   */
  load(configId: string): SyncDeltaLoad | null;
  /** Record one object's watermark, replacing the one it had. */
  record(configId: string, watermark: SyncWatermark): void;
  /**
   * Keep the objects whose names the next run between two orgs is awaited to
   * read, or, given none, that there is none. A run leaves no watermark where
   * it was for them without it.
   */
  awaitNames?(configId: string, awaited: SyncAwaitedNames): void;
  /**
   * Mark the watermarks between two orgs one of which another org answers for
   * now, and forget what the configuration wrote in a target replaced: see
   * `replacedOrgs`.
   */
  meetOrgs?(
    configId: string,
    orgs: Pick<SyncWatermark, 'sourceOrgId' | 'targetOrgId'>,
    now: OrganizationIds,
  ): void;
  /** Mark the watermarks of the objects a run found the target without any record of. */
  markEmptied?(
    configId: string,
    orgs: Pick<SyncWatermark, 'sourceOrgId' | 'targetOrgId'>,
    objects: readonly string[],
    at: string,
  ): void;
  /** The texts of an object that runs left out were written, by a run that keeps no watermark. */
  settleTexts?(
    configId: string,
    orgs: Pick<SyncWatermark, 'sourceOrgId' | 'targetOrgId'>,
    objectApiName: string,
  ): void;
}

/** JSON with the keys of every object sorted and `undefined` left out. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** An empty box is no value: the bridge reads an empty External ID box that way. */
function blankToNull(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/**
 * What decides which records of an object a run reads and what it writes of
 * them, as one hash. Its read order is left out: it changes neither.
 */
export function scopeFingerprint(
  config: Pick<SyncConfig, 'direction' | 'conflictStrategy' | 'files'>,
  objectConfig: SyncObjectConfig,
): string {
  const scope = {
    direction: config.direction,
    conflictStrategy: config.conflictStrategy,
    // Left out when off, so a watermark recorded before files could be copied
    // still reads as the scope it was recorded under. The caps are not in it:
    // a file past them is read again, and copied, by a later run.
    copiesFiles: config.files ? true : undefined,
    objectApiName: objectConfig.objectApiName,
    operation: objectConfig.operation,
    externalIdField: blankToNull(objectConfig.externalIdField),
    // Left out without one, so a watermark recorded before keys still reads.
    matchKey: syncMatchKeyOf(objectConfig),
    where: blankToNull(objectConfig.where),
    // Left out when off: a watermark recorded before it could be asked reads.
    relatedOnly: objectConfig.relatedOnly ? true : undefined,
    fieldMappings: objectConfig.fieldMappings ?? [],
    // A mapping renames its field and the others go as read: an object's
    // write carried its mapped fields alone. Its watermark, recorded then,
    // reads as another scope, so the next run reads it in full and writes
    // what the runs before left out of the records it does not read again.
    // Left out without a mapping, so that watermark still reads.
    unmappedSentAsRead: (objectConfig.fieldMappings ?? []).length > 0 ? true : undefined,
    transformRules: objectConfig.transformRules ?? [],
    excludedFields: objectConfig.excludedFields ?? [],
    addOnFields: objectConfig.addOnFields ?? [],
  };
  return createHash('sha256').update(canonicalJson(scope)).digest('hex');
}

/** How a run reads one object of a delta configuration. */
export type ObjectReadPlan =
  | {
      read: 'delta';
      since: string;
      fingerprint: string;
      filesSeen?: string;
      readAt?: string;
      /** The texts earlier runs left out, which this read passes over (`SyncDeltaOutcome.textsOwed`). */
      textsOwed?: SyncTextsOwed;
      /** What the object's filter reads that this read does not follow (`filterNotFollowed`). */
      notFollowed?: string[];
      /** The fields the object was last read whole with, and what this read leaves of the others. */
      fields?: readonly string[];
      fieldsSince?: SyncFieldsSince;
    }
  | {
      read: 'full';
      reason: SyncFullReadReason;
      /** The other reasons that hold, where the object had a watermark (`SyncDeltaOutcome.otherReasons`). */
      otherReasons?: SyncFullReadReason[];
      fingerprint: string;
      /**
       * The watermark the object had, where it is read whole for another
       * reason than having none, and the org's time it was read at: what the
       * source deleted since is looked for from there ({@link deletionsFrom}).
       */
      had?: { watermark: string; readAt?: string };
    };

/**
 * The rules a run anonymizes by, those of the version that wrote its rows,
 * recorded beside its salt: which fields it takes, and what it replaces in
 * the short texts no rule names (`shortTextsOf`). A watermark recorded by a
 * run that copied those as read, that of SandForge 1.88.0, names no rule; one
 * of 1.89.0 or 1.90.0 names `texts`, whose short texts kept a card in groups
 * of mixed signs or beside a date, took "Inconnu" for a name and a first name
 * alone for the record's, and whose runs drew a last name for a `Prenom__c`;
 * one of 1.91.0 to 1.94.1 names `shorttexts`, whose runs copied as read a
 * quote's names, an address an admin added, a website and a phone number
 * dialled at home in a subject, and whose texts kept the names of the run's
 * other records; one of 1.95.0 or 1.95.1 names `morefields`, whose texts kept
 * the first name or the last name alone of whoever a record is about,
 * "Rappeler Marie demain" or "Mme Dupont rappelle", and a card run into
 * letters, and whose runs copied as read any name an upsert may match on, an
 * opportunity's, whatever they matched on, and the letters outside A to Z of
 * a field whose shape is kept. The records
 * a delta read would pass over keep in the target what that run wrote: the
 * object is read whole once. Letters only, as a watermark reads it back.
 */
const ANONYMIZATION_RULE = 'firstnames';

/**
 * What a run anonymizes with, as a watermark records it: the fingerprint of
 * the salt kept where it runs, or `run` for a salt drawn for it alone, whose
 * pseudonyms change from one run to the next whatever the watermark says,
 * then the rule it anonymizes by ({@link ANONYMIZATION_RULE}). `undefined`
 * for a run that writes the personal data as read.
 */
export function anonymizedWithOf(
  salt: { saltFingerprint: string; saltSource: string } | undefined,
): string | undefined {
  if (!salt) return undefined;
  return `${salt.saltSource === 'run' ? 'run' : salt.saltFingerprint}+${ANONYMIZATION_RULE}`;
}

/**
 * The salt of what a watermark records it was anonymized with
 * ({@link anonymizedWithOf}), its rule left out: a kept salt's fingerprint,
 * or `run` for a salt drawn for each run, which nothing keeps.
 */
function saltOf(anonymizedWith: string): string {
  return anonymizedWith.split('+')[0];
}

/**
 * How a run reads `objectConfig`: from its watermark, when the store holds one
 * for this pair of orgs recorded under the same scope and anonymized with the
 * same salt by the same rule, or whole, with the reason. Under the same kept
 * salt, or a salt drawn for each run both times, by another rule, the reason
 * says the rule changed: the first run after an update said "anonymization
 * turned on or off, or another salt", and neither had happened. A whole read
 * of an object that has a watermark keeps it at hand (`had`): the new one is
 * recorded past what the source deleted since the last, which no later run
 * looked for. It says every reason that holds, the first apart
 * (`otherReasons`): a refresh of the target alone was said when the
 * anonymization had changed too, and with it went the warning on the personal
 * values the target keeps.
 *
 * @param load - What the store holds, or `null` when the configuration is not saved.
 * @param anonymizedWith - What the run anonymizes with ({@link anonymizedWithOf}).
 */
export function planObjectRead(
  config: Pick<
    SyncConfig,
    'sourceOrgId' | 'targetOrgId' | 'direction' | 'conflictStrategy' | 'files'
  >,
  objectConfig: SyncObjectConfig,
  load: SyncDeltaLoad | null,
  anonymizedWith?: string,
): ObjectReadPlan {
  const fingerprint = scopeFingerprint(config, objectConfig);
  // A record edited on another object can make one of this object related:
  // read whole by its next runs too, whatever has this one read it so.
  const related: SyncFullReadReason[] = objectConfig.relatedOnly ? ['related_only'] : [];
  const whole = {
    fingerprint,
    ...(related.length > 0 ? { otherReasons: related } : {}),
  };
  if (load === null) return { read: 'full', reason: 'not_saved', ...whole };
  if (load.kind === 'unreadable') return { read: 'full', reason: 'unreadable', ...whole };
  if (load.kind === 'none') return { read: 'full', reason: 'first_run', ...whole };
  const entry = load.state.entries.find(
    (e) =>
      e.sourceOrgId === config.sourceOrgId &&
      e.targetOrgId === config.targetOrgId &&
      e.objectApiName === objectConfig.objectApiName,
  );
  if (!entry) {
    return { read: 'full', reason: load.state.resetAt ? 'reset' : 'first_run', ...whole };
  }
  // A refresh first: none of what an earlier run wrote under another scope,
  // or was taken back, is in the org that answers now.
  const reasons: SyncFullReadReason[] = [];
  if (entry.refreshedAt !== undefined) reasons.push('target_refreshed');
  if (entry.sourceRefreshedAt !== undefined) reasons.push('source_refreshed');
  if (entry.fingerprint !== fingerprint) reasons.push('scope_changed');
  if (entry.anonymizedWith !== anonymizedWith) {
    const sameSalt =
      entry.anonymizedWith !== undefined &&
      anonymizedWith !== undefined &&
      saltOf(entry.anonymizedWith) === saltOf(anonymizedWith);
    reasons.push(sameSalt ? 'anonymization_rule_changed' : 'anonymization_changed');
  }
  if (entry.removedAt !== undefined) reasons.push('removed');
  if (entry.emptiedAt !== undefined) reasons.push('target_emptied');
  reasons.push(...related);
  const [reason, ...otherReasons] = reasons;
  if (reason !== undefined) {
    return {
      read: 'full',
      reason,
      ...(otherReasons.length > 0 ? { otherReasons } : {}),
      fingerprint,
      // Of a source refreshed, the watermark is another org's: what this one
      // deleted since cannot be looked for from it.
      ...(entry.sourceRefreshedAt === undefined
        ? {
            had: {
              watermark: entry.watermark,
              ...(entry.readAt !== undefined ? { readAt: entry.readAt } : {}),
            },
          }
        : {}),
    };
  }
  return {
    read: 'delta',
    since: entry.watermark,
    fingerprint,
    ...(entry.filesSeen !== undefined ? { filesSeen: entry.filesSeen } : {}),
    ...(entry.readAt !== undefined ? { readAt: entry.readAt } : {}),
    ...(entry.textsOwed !== undefined ? { textsOwed: entry.textsOwed } : {}),
    ...(entry.fields !== undefined ? { fields: entry.fields } : {}),
  };
}

/** The reasons a watermark keeps until a clean run records over it, however the configuration changes. */
const KEPT_REASONS: ReadonlySet<SyncFullReadReason> = new Set([
  'target_refreshed',
  'removed',
  'target_emptied',
]);

/**
 * Whether the target is worth asking if it still holds a record of an object
 * planned so: it has a watermark, which a later run may read from, and
 * nothing kept on it has the object read whole until a run ends clean.
 */
export function emptiedUntold(plan: ObjectReadPlan): boolean {
  if (plan.read === 'delta') return true;
  const reasons = [plan.reason, ...(plan.otherReasons ?? [])];
  return plan.had !== undefined && !reasons.some((reason) => KEPT_REASONS.has(reason));
}

/**
 * A read from the watermark made whole, where the target holds no record of
 * the object: emptied since, by whoever, it would get the records the source
 * changed since the last run and none of the others.
 */
export function wholeWhereEmptied(plan: ObjectReadPlan & { read: 'delta' }): ObjectReadPlan {
  return {
    read: 'full',
    reason: 'target_emptied',
    fingerprint: plan.fingerprint,
    had: {
      watermark: plan.since,
      ...(plan.readAt !== undefined ? { readAt: plan.readAt } : {}),
    },
  };
}

/** A SOQL datetime literal, to the second, in UTC. */
const SOQL_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/**
 * The point a delta read starts from, as SOQL writes a datetime: the overlap
 * before the org's time when the watermark was read, or the watermark itself
 * when it is earlier. What had committed by that read with a stamp at or
 * below the watermark was read then, and what was in flight carries a stamp
 * no earlier than the overlap before it. Without that time — a watermark
 * recorded before it was kept —, the overlap before the watermark. Rounded
 * down to the second: SOQL's literal has no fraction, and rounding down reads
 * a little more, never less.
 *
 * @param readAt - The org's time read before the watermark was.
 */
export function changedSinceLiteral(watermark: string, readAt?: string): string {
  const at = Date.parse(watermark);
  if (!Number.isFinite(at)) throw new Error(`Not a watermark: "${watermark}".`);
  const read = readAt === undefined ? Number.NaN : Date.parse(readAt);
  const from = Number.isFinite(read)
    ? Math.min(at, read - DELTA_OVERLAP_MS)
    : at - DELTA_OVERLAP_MS;
  return new Date(Math.floor(from / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * The point the source's deletions are looked for from, as a SOQL literal: the
 * one a delta read starts from, or, for an object read whole that had a
 * watermark, the one its next delta read would have. `undefined` where no
 * earlier run says since when: the whole recycle bin would name records no run
 * copied.
 */
export function deletionsFrom(plan: ObjectReadPlan): string | undefined {
  if (plan.read === 'delta') return changedSinceLiteral(plan.since, plan.readAt);
  return plan.had ? changedSinceLiteral(plan.had.watermark, plan.had.readAt) : undefined;
}

/**
 * A date the org wrote, as a SOQL literal to the second: the org stamps its
 * records to the second, so the literal of a stamp is that stamp, and a read
 * of what is after it leaves the stamp itself out.
 */
export function soqlDateTimeOf(iso: string): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) throw new Error(`Not a date: "${iso}".`);
  return new Date(Math.floor(at / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** A SOQL datetime literal as {@link changedSinceLiteral} writes one, or an error. */
export function assertSoqlDateTime(literal: string): string {
  if (!SOQL_DATETIME.test(literal) || !Number.isFinite(Date.parse(literal))) {
    throw new Error(`Not a SOQL datetime: "${literal}".`);
  }
  return literal;
}

/**
 * The WHERE a source read runs: the object's own filter, on a delta read only
 * the records changed after `changedSince`, and of an object read for its
 * related records only those `among`. The filter is checked where it becomes
 * query text and kept whole inside parentheses, so an `OR` of its own cannot
 * reach past the bound.
 *
 * @param among - The ids a statement reads, quoted and joined (`idLists`).
 */
export function sourceReadWhere(
  where: string | undefined,
  changedSince: string | undefined,
  among?: string,
): string | undefined {
  const own = where?.trim() ? assertSoqlWhere(where) : undefined;
  const bounds = [
    ...(changedSince === undefined ? [] : [`SystemModstamp > ${assertSoqlDateTime(changedSince)}`]),
    ...(among === undefined ? [] : [`Id IN (${among})`]),
  ];
  if (bounds.length === 0) return own;
  return [...bounds, ...(own ? [`(${own})`] : [])].join(' AND ');
}

/**
 * A datetime as the org writes it (`2026-10-13T09:41:07.000+0000`) as an ISO
 * string, or `null` when it is none.
 */
export function orgDateTime(value: unknown): string | null {
  if (typeof value !== 'string' || value === '') return null;
  const at = Date.parse(value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
}

/** What a delta run asks the two orgs, beside the reads and writes every run makes. */
export interface SyncDeltaReads {
  /**
   * The source org's time, as an ISO string: read by a run once, before the
   * first watermark it takes, and recorded with each. Absent, or failing,
   * the watermarks are recorded without it.
   */
  serverTime?(): Promise<string>;
  /**
   * The Organization Ids of both orgs, read by a run before its watermarks:
   * one that does not answer is left out, and nothing is told of it.
   */
  organizationIds?(): Promise<OrganizationIds>;
  /**
   * The latest `SystemModstamp` of the object's records in the source, as an
   * ISO string, or `null` when it holds none. Asked before the object is read.
   */
  latestModstamp(objectApiName: string): Promise<string | null>;
  /**
   * Whether the target shows no record of the object: asked of one a delta
   * read would write by upsert. Absent, or failing, it is taken to hold some.
   */
  targetHoldsNone?(objectApiName: string): Promise<boolean>;
  /** The source's records of the object under `where`, counted. */
  countInSource?(objectApiName: string, where: string): Promise<number>;
  /**
   * The rows of the object the source deleted that `where` selects — the
   * recycle bin, read with `queryAll` — with their `Id`, `SystemModstamp` and
   * `fields`. `truncated` when a bound stopped the read.
   */
  deletedRows(
    objectApiName: string,
    fields: readonly string[],
    where: string,
  ): Promise<{ records: Record<string, unknown>[]; truncated: boolean }>;
  /**
   * Of `values` of `field`, those a record of the source still holds, by the
   * value as `simulationKey` gives it.
   */
  heldInSource(
    objectApiName: string,
    field: string,
    values: readonly (string | number | boolean)[],
  ): Promise<ReadonlySet<string>>;
  /**
   * The target records holding each of `keys` in `keyField`, by the key as
   * `simulationKey` gives it; a key no record holds is absent.
   */
  targetIdsByKey(
    objectApiName: string,
    keyField: string,
    keys: readonly (string | number | boolean)[],
  ): Promise<ReadonlyMap<string, string[]>>;
}

/** A paged query that can read the recycle bin, as a jsforce connection offers it. */
export interface DeltaQuerySource {
  query(soql: string, options?: { scanAll?: boolean }): Promise<QueryPage<Record<string, unknown>>>;
  queryMore(nextRecordsUrl: string): Promise<QueryPage<Record<string, unknown>>>;
  /** The org's time (`getServerTimestamp`), as the org writes it. */
  serverTime?(): Promise<string>;
}

/**
 * {@link SyncDeltaReads} over the two orgs' connections.
 *
 * @param signal - The run's cancel, honoured between two lookups.
 */
export function orgDeltaReads(
  source: DeltaQuerySource,
  target: PagedQuerySource<Record<string, unknown>>,
  signal?: AbortSignal,
): SyncDeltaReads {
  const live = articleReads<PagedQuerySource<Record<string, unknown>>>({
    query: (q) => source.query(q),
    queryMore: (url) => source.queryMore(url),
  });
  const recycleBin = articleReads<PagedQuerySource<Record<string, unknown>>>({
    query: (q) => source.query(q, { scanAll: true }),
    queryMore: (url) => source.queryMore(url),
  });
  const copies = articleReads(target);
  const stopIfCancelled = (): void => {
    if (signal?.aborted) throw new Error('The run was cancelled.');
  };

  const organizationIdOf = async (
    org: PagedQuerySource<Record<string, unknown>>,
  ): Promise<string | undefined> => {
    try {
      const id = (await org.query('SELECT Id FROM Organization')).records[0]?.Id;
      return typeof id === 'string' && ORGANIZATION_ID.test(id) ? id : undefined;
    } catch {
      return undefined;
    }
  };

  const serverTime = source.serverTime?.bind(source);
  return {
    async organizationIds() {
      const [from, to] = [await organizationIdOf(live), await organizationIdOf(target)];
      return {
        ...(from !== undefined ? { source: from } : {}),
        ...(to !== undefined ? { target: to } : {}),
      };
    },

    ...(serverTime
      ? {
          async serverTime() {
            const at = orgDateTime(await serverTime());
            if (at === null) throw new Error('The source answered a time that is not a date.');
            return at;
          },
        }
      : {}),

    async latestModstamp(objectApiName) {
      const object = sanitizeSoqlObjectName(objectApiName);
      // SystemModstamp is indexed on every object that carries it, so this
      // reads one row however large the object is.
      const page = await live.query(
        `SELECT SystemModstamp FROM ${object} ORDER BY SystemModstamp DESC LIMIT 1`,
      );
      const row = page.records[0];
      if (!row) return null;
      const stamp = orgDateTime(row.SystemModstamp);
      if (stamp === null) {
        throw new Error(`${object} answered a SystemModstamp that is not a date.`);
      }
      return stamp;
    },

    async countInSource(objectApiName, where) {
      const object = sanitizeSoqlObjectName(objectApiName);
      const page: QueryPage<Record<string, unknown>> & { totalSize?: number } = await live.query(
        `SELECT COUNT() FROM ${object} WHERE ${assertSoqlWhere(where)}`,
      );
      if (typeof page.totalSize !== 'number') {
        throw new Error(`The source answered no count of ${object}.`);
      }
      return page.totalSize;
    },

    async targetHoldsNone(objectApiName) {
      const object = sanitizeSoqlObjectName(objectApiName);
      return (await copies.query(`SELECT Id FROM ${object} LIMIT 1`)).records.length === 0;
    },

    async deletedRows(objectApiName, fields, where) {
      const object = sanitizeSoqlObjectName(objectApiName);
      const selected = new Set(['Id', 'SystemModstamp', ...fields.map(assertSoqlIdentifier)]);
      const { records, truncated } = await queryAllPages(
        recycleBin,
        `SELECT ${[...selected].join(', ')} FROM ${object} ` +
          `WHERE IsDeleted = true AND (${assertSoqlWhere(where)})`,
      );
      return { records, truncated };
    },

    async heldInSource(objectApiName, field, values) {
      const object = sanitizeSoqlObjectName(objectApiName);
      const column = assertSoqlIdentifier(field);
      const held = new Set<string>();
      for (const batch of keyBatches(values)) {
        stopIfCancelled();
        const { records } = await queryAllPages(
          live,
          `SELECT ${column} FROM ${object} WHERE ${column} IN (${batch.map(soqlLiteral).join(', ')})`,
        );
        for (const row of records) {
          const key = simulationKey(row[column]);
          if (key !== null) held.add(key);
        }
      }
      return held;
    },

    async targetIdsByKey(objectApiName, keyField, keys) {
      const object = sanitizeSoqlObjectName(objectApiName);
      const column = assertSoqlIdentifier(keyField);
      const selected = column === 'Id' ? 'Id' : `Id, ${column}`;
      const ids = new Map<string, string[]>();
      for (const batch of keyBatches(keys)) {
        stopIfCancelled();
        const { records } = await queryAllPages(
          copies,
          `SELECT ${selected} FROM ${object} WHERE ${column} IN (${batch.map(soqlLiteral).join(', ')})`,
        );
        for (const row of records) {
          const key = simulationKey(row[column]);
          if (key === null || typeof row.Id !== 'string') continue;
          ids.set(key, [...(ids.get(key) ?? []), row.Id]);
        }
      }
      return ids;
    },
  };
}

/** The mapping types that carry a source field's value onto the target field. */
const KEY_CARRYING_MAPPINGS: ReadonlySet<string> = new Set(['direct', 'rename', 'transform']);

/**
 * The source field a delete ties a deleted source record to its target record
 * by, or why there is none.
 *
 * An update finds its record by `Id`, which two orgs share only when one was
 * copied from the other, so the deleted record's own Id is the target's. An
 * upsert finds it by its External ID field, written from the source field a
 * mapping carries onto it — the same-named field, as read, when no mapping
 * writes it and none takes that field elsewhere or the object excludes it: a
 * mapping renames its field, and the others go as read (`mapFields`). A key
 * a constant, a formula or an add-on writes is the same for
 * every record, or not the source's at all: it ties no deleted record to one
 * target record, and deletions are not carried for that object.
 */
export function deletionKeyOf(
  objectConfig: Pick<
    SyncObjectConfig,
    | 'objectApiName'
    | 'operation'
    | 'externalIdField'
    | 'matchKey'
    | 'fieldMappings'
    | 'addOnFields'
    | 'excludedFields'
  >,
): { sourceField: string; keyField: string } | { refused: string } {
  const name = objectConfig.objectApiName;
  // A key of fields is read from the rows as the run writes them, and a
  // deleted record is never read again to give its own: no deletion of it
  // could be tied to one target record.
  if (syncMatchKeyOf(objectConfig) !== undefined) {
    return {
      refused:
        `${name} is matched on fields, and deletions are not carried for an object matched on ` +
        `fields: a deleted source record is not read again to find its key.`,
    };
  }
  if (objectConfig.operation === 'insert' || objectConfig.operation === 'delete') {
    return {
      refused:
        `${name} is written by ${objectConfig.operation}, which finds no record by a key: ` +
        `a deleted source record cannot be tied to a target record.`,
    };
  }
  if (objectConfig.operation === 'update') return { sourceField: 'Id', keyField: 'Id' };
  // As the writer sends an upsert: on its External ID field.
  const keyField = blankToNull(objectConfig.externalIdField) ?? 'Id';
  if ((objectConfig.addOnFields ?? []).some((addOn) => addOn.fieldApiName === keyField)) {
    return {
      refused:
        `${name}: an add-on writes ${keyField}, the key the upsert matches on, so it ties ` +
        `no deleted source record to one target record.`,
    };
  }
  const mappings = objectConfig.fieldMappings ?? [];
  const carrying = mappings.find((m) => m.targetField.toLowerCase() === keyField.toLowerCase());
  if (
    !carrying &&
    !notSentAsRead(mappings, objectConfig.excludedFields ?? []).has(keyField.toLowerCase())
  ) {
    return { sourceField: keyField, keyField };
  }
  if (!carrying || !KEY_CARRYING_MAPPINGS.has(carrying.type)) {
    return {
      refused:
        `${name}: no source field is carried onto ${keyField}, the key the upsert matches on, ` +
        `so no deleted source record can be tied to a target record.`,
    };
  }
  return { sourceField: carrying.sourceField, keyField };
}

/**
 * Why a run carried none of the source's deletions of an object: it could not
 * read them, or was given nothing to read them with.
 *
 * @param err - What the read ended on; absent when none was made.
 */
export function deletionsUnreadWords(err?: unknown): string {
  if (err === undefined) return `Deletions need the source's recycle bin, and none was given.`;
  return (
    `The source's deletions could not be read, so none was carried; the next run ` +
    `looks for them again: ${err instanceof Error ? err.message : String(err)}`
  );
}

/** Rows a deletion pass left alone, and why. */
export interface DeletionTally {
  /** Target ids to delete: each the only target record holding a deleted source record's key. */
  ids: string[];
  /** Deleted source rows read. */
  read: number;
  /** Rows whose key a source record still holds: deleted and created again, or merged. */
  stillInSource: number;
  /** Rows whose key more than one target record holds. */
  ambiguous: number;
  /** Rows carrying no key. */
  noKey: number;
  /** Of an object read for its related records alone, the rows related to none: never tied to a target record. */
  unrelated: number;
  /** Whether a bound stopped the read of the deleted rows. */
  truncated: boolean;
}

/**
 * What a deletion pass would delete in the target: the deleted source rows
 * `where` selects, each tied to its target record by `keyOf`, which computes
 * the key exactly as the write computed it. A row is tied only when its key
 * is held by no record the source still has and by exactly one target record.
 *
 * @param related - Of an object read for its related records alone, the fields
 *   its rows are read with and which of them are related (`RelatedDeletions`).
 */
export async function tallyDeletions(
  reads: SyncDeltaReads,
  objectConfig: SyncObjectConfig,
  key: { sourceField: string; keyField: string },
  where: string,
  keyOf: (row: Record<string, unknown>) => unknown,
  related?: {
    fields: readonly string[];
    among: (rows: Record<string, unknown>[]) => Promise<Record<string, unknown>[]>;
  },
): Promise<DeletionTally> {
  const name = objectConfig.objectApiName;
  const { records: read, truncated } = await reads.deletedRows(
    name,
    [key.sourceField, ...(related?.fields ?? [])],
    where,
  );
  const records = related ? await related.among(read) : read;
  const tally: DeletionTally = {
    ids: [],
    read: read.length,
    stillInSource: 0,
    ambiguous: 0,
    noKey: 0,
    unrelated: read.length - records.length,
    truncated,
  };
  if (records.length === 0) return tally;

  const rows: Array<{ raw: string | number | boolean; key: string | number | boolean }> = [];
  for (const record of records) {
    const raw = record[key.sourceField];
    const written = keyOf(record);
    if (simulationKey(raw) === null || simulationKey(written) === null) {
      tally.noKey++;
      continue;
    }
    rows.push({
      raw: raw as string | number | boolean,
      key: written as string | number | boolean,
    });
  }
  if (rows.length === 0) return tally;

  // An Id is never deleted and live at once; an External ID can be.
  const live =
    key.sourceField === 'Id'
      ? new Set<string>()
      : await reads.heldInSource(
          name,
          key.sourceField,
          rows.map((r) => r.raw),
        );
  const candidates = rows.filter((row) => {
    if (!live.has(simulationKey(row.raw) as string)) return true;
    tally.stillInSource++;
    return false;
  });
  if (candidates.length === 0) return tally;

  const held = await reads.targetIdsByKey(
    name,
    key.keyField,
    candidates.map((r) => r.key),
  );
  const seen = new Set<string>();
  for (const row of candidates) {
    const ids = held.get(simulationKey(row.key) as string) ?? [];
    if (ids.length > 1) {
      tally.ambiguous++;
    } else if (ids.length === 1 && !seen.has(ids[0])) {
      seen.add(ids[0]);
      tally.ids.push(ids[0]);
    }
  }
  return tally;
}

/** What a deletion pass left alone, in words, for the object's result. */
export function deletionNotes(tally: DeletionTally, keyField: string): string[] {
  const notes: string[] = [];
  if (tally.stillInSource > 0) {
    notes.push(
      `${tally.stillInSource} record(s) deleted in the source share their ${keyField} with a ` +
        `record the source still holds: their target record was kept.`,
    );
  }
  if (tally.ambiguous > 0) {
    notes.push(
      `${tally.ambiguous} record(s) deleted in the source match more than one target record on ` +
        `${keyField}: none of those target records was deleted.`,
    );
  }
  if (tally.noKey > 0) {
    notes.push(
      `${tally.noKey} record(s) deleted in the source carry no ${keyField}: no target record ` +
        `is tied to them.`,
    );
  }
  if (tally.unrelated > 0) {
    notes.push(
      `${tally.unrelated} record(s) deleted in the source are related to none of the records ` +
        `this run reads, and no earlier run of this configuration copied them: what the target ` +
        `holds under their ${keyField} was kept.`,
    );
  }
  if (tally.truncated) {
    notes.push(
      `The source's deleted records were read up to a bound: the rest are read by the next ` +
        `run, from the same watermark.`,
    );
  }
  return notes;
}

/**
 * The outcome an object of a delta configuration reports, from what its run did.
 *
 * @param propagates - Whether the configuration carries deletions: an outcome
 *   that looked for none then says why (`deletionsNotLooked`).
 */
export function deltaOutcomeOf(
  plan: ObjectReadPlan,
  changed: number,
  deletions?: {
    deleted: number;
    deleteFailed: number;
    error?: string;
    notComingBack?: number;
    relationsNotComingBack?: number;
    goneAlong?: Pick<SyncDeltaOutcome, 'goneAlong' | 'goneAlongUnread'>;
  },
  recorded?: string,
  lookupsOwed = 0,
  propagates = false,
): SyncDeltaOutcome {
  return {
    read: plan.read,
    // The watermark, and the point the read started from: the line said the
    // watermark alone, and counted as changed after it a record saved before.
    ...(plan.read === 'delta'
      ? {
          since: plan.since,
          readFrom: changedSinceLiteral(plan.since, plan.readAt),
          ...(plan.notFollowed && plan.notFollowed.length > 0
            ? { filterNotFollowed: plan.notFollowed }
            : {}),
          ...(plan.fieldsSince ? { fieldsSince: plan.fieldsSince } : {}),
          ...(plan.textsOwed ? { textsOwed: plan.textsOwed } : {}),
        }
      : {
          reason: plan.reason,
          ...(plan.otherReasons ? { otherReasons: plan.otherReasons } : {}),
        }),
    changed,
    deletionsChecked: deletions !== undefined,
    ...(propagates && deletions === undefined
      ? { deletionsNotLooked: deletionsFrom(plan) === undefined ? 'noPoint' : 'notReached' }
      : {}),
    deleted: deletions?.deleted ?? 0,
    deleteFailed: deletions?.deleteFailed ?? 0,
    ...(deletions?.notComingBack ? { notComingBack: deletions.notComingBack } : {}),
    ...(deletions?.relationsNotComingBack
      ? { relationsNotComingBack: deletions.relationsNotComingBack }
      : {}),
    ...deletions?.goneAlong,
    ...(deletions?.error !== undefined ? { deletionError: deletions.error } : {}),
    ...(recorded !== undefined ? { recorded } : {}),
    ...(lookupsOwed > 0 ? { lookupsOwed } : {}),
  };
}
