/**
 * The verification of what a Sync run wrote, from what its file keeps:
 * Forge's verification of a run (`RunVerifier`) over the records the run
 * created and those of the target it wrote over, and two checks of Sync's
 * own. READ-ONLY: it never writes to either org, and it keeps no value.
 *
 *   - **what the run wrote**: the records it created, less what its removals
 *     took, and those it wrote over — an update, an upsert that found its
 *     record —, less those a removal gave their values back: read back,
 *     recycle bin included; the lookups of a sample checked against the
 *     source records they were written from, which the run's file names
 *     (`SyncRunKept.copies`) — a record updated by its id was written from
 *     the source record of the same id —, or, for a file kept before files
 *     named them, the pairs the configuration keeps between its runs
 *     (`SyncIdMap`); the records changed since the run; what the run's user
 *     created besides in its window; read until two readings agree.
 *   - **what the target rewrote**: a sample of each object's records read in
 *     both orgs once the target has settled, the source's put through the
 *     run's mappings, transformations and add-ons as the run wrote them, and
 *     compared field by field. A field the target holds otherwise was
 *     rewritten as the run wrote it: by a flow, a trigger, a value the target
 *     sets itself. A record changed in the target since the run, or in the
 *     source since the run began, is not compared: the difference would be
 *     that change's. Nor is a field the run left empty — the target gives a
 *     record it creates its default values —, a lookup, which the links
 *     check, a contact point, which the next check counts, nor an amount the
 *     run wrote in another currency than it read. The source is read again,
 *     never a value kept from the run: with its salt kept beside it, a salted
 *     hash of a picklist value or of a phone number is found back by trying
 *     them all. What is said is the field and how many records. A file is
 *     read back, never compared.
 *   - **names left**: a field the run anonymized holds its pseudonym, and is
 *     not compared; its texts are read, on the same sample, for the names the
 *     source's text held and half of one, "Bonjour Isaure" before a made-up
 *     last name (`NamesASyncLeft`). None is expected.
 *   - **contact points**: in every record of the run, the email addresses and
 *     phone numbers of the fields it wrote that someone can be reached at —
 *     none expected, the run writing each under `.invalid` or as a fictional
 *     number, unless it kept them as the source holds them.
 */

import * as z from 'zod';
import type {
  ForgeContactPointKind,
  ForgeRunObjectRecords,
  ForgeRunVerification,
  SyncContactPointsVerified,
  SyncLookupsLeftOut,
  SyncObjectConfig,
  SyncReachableField,
  SyncRewrittenObject,
  SyncRunVerification,
  SyncVerifiedWrites,
} from '@sandforge/shared';
import { forgeRemovalPlanLeft, syncMatchKeyOf } from '@sandforge/shared';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { contactPointOf } from '../../core/precheck/PIIDetector.js';
import { mayPassByTheNextRun } from '../../core/common/passingFailure.js';
import { readColumnsApart } from '../../core/common/wideRead.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { byIdReadsOf } from '../dataops/archivedActivities.js';
import { idLists, readRecordsById } from '../dataops/RecordRemoval.js';
import { CLOCK_LEEWAY_MS } from '../forge/ForgeRunRemoval.js';
import {
  DEFAULT_LINK_SAMPLE,
  RunVerifier,
  linkSampleOf,
  verificationTotals,
  writtenWithoutByObject,
  type LeftEmptyCount,
  type RunToVerify,
  type RunVerifierDeps,
  type RunVerifyOptions,
  type SourceOrg,
  type VerifiedOrg,
} from '../forge/RunVerifier.js';
import { contactPointsInText } from '../forge/stages/ContactPointNeutralizer.js';
import { drawnContactPointOf } from '../forge/stages/contactPointForms.js';
import { aheadAt } from './clockReadings.js';
import { FieldMappingService, MOVES_ITS_SOURCE } from './FieldMapping.js';
import { NamesASyncLeft, type RecordOfTheRun } from './namesASyncLeft.js';
import { runAsLanded } from './landedLate.js';
import {
  SYNC_FILE_OBJECTS,
  matchedFieldsOf,
  syncRestorePlan,
  type SyncRunKept,
} from './SyncRunCreations.js';
import { withFieldsOfItsQuery } from './targetWriteFields.js';
import { TransformPipeline } from './TransformPipeline.js';

/** Records of each object compared with their source records. */
export const DEFAULT_COMPARE_SAMPLE = DEFAULT_LINK_SAMPLE;

/** The most fields named per object as rewritten: the count says how many there were. */
export const NAMED_REWRITTEN_FIELDS = 50;

/** What a verification of a Sync run is told of it. */
export interface SyncRunToVerify {
  /** The run, as its file keeps it, with what its removals did. */
  run: SyncRunKept;
  /**
   * The objects of the configuration it ran: their mappings, transformations,
   * add-ons, exclusions and the field an upsert matched on — the run's file
   * says that field first (`SyncRunKept.matchFields`). Absent — a run of
   * objects named on a command line — each object is written as read, but
   * for the field its file says it matched on.
   */
  objects?: readonly SyncObjectConfig[];
  /**
   * The pairs the run's saved configuration keeps between its runs
   * (`SyncIdMap`), by source id: what a file kept before files named their
   * copies falls back on, and what a lookup at a copy an earlier run wrote
   * is checked against. The run's own copies win.
   */
  earlierCopies?: Readonly<Record<string, string>>;
  /**
   * Per object, the fields the run wrote rows again without, the target having
   * refused them, and on how many ({@link writtenWithoutOf}).
   */
  writtenWithout?: NonNullable<RunToVerify['writtenWithout']>;
  /**
   * Per object, the lookups the run said it could not set though it had
   * copied the record they name, and on how many records
   * (`lookupsLeftOutByObject`, `RunToVerify.leftEmptyOnSome`). Absent when
   * nothing read of the run says it: a lookup found empty may then be one of
   * them.
   */
  lookupsLeftOut?: LookupsNotSet;
  /**
   * Per object, the fields the run anonymized before it wrote them, by the
   * target's names (`SyncAnonymizationReport.fields`): left out of the
   * comparison, where each would read as a field the target rewrote.
   */
  anonymized?: Readonly<Record<string, readonly string[]>>;
  /**
   * Set when nothing says which fields the run anonymized (`toldByTheRunFile`):
   * a field the target holds otherwise is then not said to be the target's doing.
   */
  anonymizationUnknown?: true;
  /** Whether the run kept the emails and phone numbers as the source holds them. */
  keepContactPoints?: boolean;
  /**
   * Why the configuration the run ran is not known, when it is not: a saved
   * one whose store was not given, or no longer holds it. Its fields are then
   * not compared: put through no mapping, a renamed field would read as one
   * the target rewrote.
   */
  configurationUnknown?: string;
}

/** How a verification of a Sync run goes: a Forge verification's, with the sample compared. */
export interface SyncRunVerifyOptions extends RunVerifyOptions {
  /** Records per object compared with their source. Default {@link DEFAULT_COMPARE_SAMPLE}. */
  compareSample?: number;
}

/** A record by its first fifteen characters: the same record, whichever length its id is written in. */
function recordKey(id: string): string {
  return id.slice(0, 15);
}

/** An API name as Salesforce matches one, whatever its case. */
function nameKey(name: string): string {
  return name.toLowerCase();
}

/** The fields of a describe a verification reads. */
const describedFieldsSchema = z
  .object({
    fields: z.array(
      z
        .object({
          name: z.string(),
          type: z.string(),
          createable: z.boolean().optional(),
          updateable: z.boolean().optional(),
          calculated: z.boolean().optional(),
          autoNumber: z.boolean().optional(),
          scale: z.number().nullish(),
          length: z.number().nullish(),
          extraTypeInfo: z.string().nullish(),
        })
        .loose(),
    ),
  })
  .loose();

/** A field of a describe, as a verification reads it. */
type DescribedField = z.infer<typeof describedFieldsSchema>['fields'][number];

/** The types of a field that holds a text. */
const TEXT_TYPES: ReadonlySet<string> = new Set(['string', 'textarea']);

/**
 * The types a field's value is compared under: a text, a choice, a number, a
 * date. A lookup is checked by the links, a compound by its parts, a file's
 * body and an encrypted field not at all.
 */
const COMPARED_TYPES: ReadonlySet<string> = new Set([
  'string',
  'textarea',
  'picklist',
  'multipicklist',
  'combobox',
  'url',
  'boolean',
  'int',
  'double',
  'currency',
  'percent',
  'date',
  'datetime',
  'time',
]);

/** The types a query of many records cannot name. */
const UNREAD_TYPES: ReadonlySet<string> = new Set(['address', 'location', 'base64']);

/** The field a record's currency is in: an amount in another was converted by the run. */
const CURRENCY_FIELD = 'CurrencyIsoCode';

/** When a record was last modified, by the org's clock. */
const MODIFIED = 'LastModifiedDate';

/** One object's records of the run, by what the run did to each. */
interface ObjectWrites {
  objectApiName: string;
  created: string[];
  updated: string[];
}

/**
 * What the run wrote, per object in the order it first wrote each: the
 * records it created less what its removals took, and those it wrote over
 * less those a removal gave their values back. A record it created and then
 * found again is counted once, as created.
 */
export function syncRunWrites(
  run: Pick<SyncRunKept, 'created' | 'overwritten' | 'removal'>,
): ObjectWrites[] {
  const created = forgeRemovalPlanLeft({
    objects: run.created,
    undo: run.removal?.undo,
    removalLeft: run.removal?.removalLeft,
  });
  const byObject = new Map<string, ObjectWrites>();
  const of = (objectApiName: string): ObjectWrites => {
    let writes = byObject.get(objectApiName);
    if (!writes) {
      writes = { objectApiName, created: [], updated: [] };
      byObject.set(objectApiName, writes);
    }
    return writes;
  };
  // The order first written, whatever a removal took of it.
  for (const { objectApiName } of [...run.created, ...(run.overwritten ?? [])]) of(objectApiName);
  const seen = new Set<string>();
  for (const { objectApiName, ids } of created) {
    for (const id of ids) {
      if (seen.has(recordKey(id))) continue;
      seen.add(recordKey(id));
      of(objectApiName).created.push(id);
    }
  }
  for (const { objectApiName, ids } of syncRestorePlan(run)) {
    for (const id of ids) {
      if (seen.has(recordKey(id))) continue;
      seen.add(recordKey(id));
      of(objectApiName).updated.push(id);
    }
  }
  return [...byObject.values()].filter((w) => w.created.length + w.updated.length > 0);
}

/**
 * Source id to target id, for every record the run wrote: the pairs its
 * configuration keeps, then the run's own copies over them, then, for a
 * record it wrote over that neither names, its own id — an update finds its
 * record by the source's id, which names it in both orgs.
 */
export function syncRemapTable(
  run: Pick<SyncRunKept, 'copies'>,
  writes: readonly ObjectWrites[],
  earlierCopies: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const remap: Record<string, string> = { ...earlierCopies, ...(run.copies ?? {}) };
  const named = new Set(Object.values(remap).map(recordKey));
  for (const { updated } of writes) {
    for (const id of updated) if (!named.has(recordKey(id))) remap[id] = id;
  }
  return remap;
}

/**
 * What the verification of the links reads of a configuration's object: the
 * target field each source field is written under, and the fields it never
 * writes.
 */
function linkMapping(objectConfig: SyncObjectConfig | undefined): {
  renamed: Record<string, string>;
  excluded: string[];
} {
  const renamed: Record<string, string> = {};
  const excluded = [...(objectConfig?.excludedFields ?? [])];
  for (const mapping of objectConfig?.fieldMappings ?? []) {
    if (mapping.type === 'exclude') excluded.push(mapping.sourceField);
    else if (MOVES_ITS_SOURCE.has(mapping.type) && mapping.sourceField !== mapping.targetField) {
      renamed[mapping.sourceField] = mapping.targetField;
    }
  }
  return { renamed, excluded };
}

/** What an object's result says of the lookups its records were written without. */
interface LookupsLeftOutOf {
  objectApiName: string;
  lookupsLeftOut?: ReadonlyArray<{ records: number; fields: readonly string[]; reason?: string }>;
}

/** Per object and lookup, on how many records a run left it empty: `RunToVerify.leftEmptyOnSome`. */
type LookupsNotSet = Readonly<Record<string, Readonly<Record<string, LeftEmptyCount>>>>;

/**
 * Why a run leaves empty a lookup whose parent it copied. For any other
 * reason the parent has no copy, and the verification judges no such lookup:
 * their count said nothing of those it finds empty, and took in as many.
 */
const PARENT_COPIED: ReadonlySet<string> = new Set<SyncLookupsLeftOut['reason']>([
  'notSet',
  'notReached',
]);

/**
 * Per object and lookup, on how many records the run said it could not set it
 * though it had copied the record it names: what
 * {@link SyncRunToVerify.lookupsLeftOut} takes, from the run's results. An
 * entry of several lookups counts the records of them all, and says of none
 * how many are its own.
 */
export function lookupsLeftOutByObject(results: readonly LookupsLeftOutOf[]): LookupsNotSet {
  const byObject: Record<string, Record<string, LeftEmptyCount>> = {};
  for (const { objectApiName, lookupsLeftOut } of results) {
    for (const { records, fields, reason } of lookupsLeftOut ?? []) {
      if (reason === undefined || !PARENT_COPIED.has(reason)) continue;
      const counts = (byObject[objectApiName] ??= {});
      for (const field of fields) {
        const before = counts[field] ?? 0;
        counts[field] = before === 'some' || fields.length > 1 ? 'some' : before + records;
      }
    }
  }
  return byObject;
}

/**
 * Per object, the fields the run wrote rows again without and on how many of
 * those it wrote: what {@link SyncRunToVerify.writtenWithout} takes, from the
 * run's results.
 */
export function writtenWithoutOf(
  results: ReadonlyArray<{
    objectApiName: string;
    success?: number | undefined;
    writtenWithoutFields?:
      | { fields: ReadonlyArray<{ field: string; rows?: number | undefined }> }
      | undefined;
  }>,
): NonNullable<SyncRunToVerify['writtenWithout']> {
  const written = new Map<string, number>();
  for (const { objectApiName, success = Infinity } of results) {
    written.set(objectApiName, (written.get(objectApiName) ?? 0) + success);
  }
  return writtenWithoutByObject(
    results.flatMap(({ objectApiName, writtenWithoutFields }) =>
      writtenWithoutFields && writtenWithoutFields.fields.length > 0
        ? [{ objectApiName, fields: writtenWithoutFields.fields }]
        : [],
    ),
    written,
  );
}

/**
 * The same once a removal of the run ran: the records it took may be among
 * those counted, and no count says how many are left.
 */
function onSome(notSet: LookupsNotSet): LookupsNotSet {
  return Object.fromEntries(
    Object.entries(notSet).map(([objectApiName, counts]) => [
      objectApiName,
      Object.fromEntries(Object.keys(counts).map((field) => [field, 'some' as const])),
    ]),
  );
}

/**
 * How far the org's clock is ahead of this machine's, in milliseconds: none
 * when it will not say. The run's file dates its writes on this machine's
 * clock, the org dates its records on its own.
 */
async function orgAhead(target: VerifiedOrg): Promise<number> {
  const clock = target.serverTime;
  if (!clock) return 0;
  const before = Date.now();
  try {
    const orgNow = Date.parse(await clock.call(target));
    return Number.isFinite(orgNow) ? orgNow - (before + Date.now()) / 2 : 0;
  } catch {
    return 0;
  }
}

/**
 * How far the org's clock stood ahead of this machine's at a date of a run's
 * file: as the file kept it as the run wrote, or, of a file that says none, as
 * the two stand apart now.
 */
export async function runAhead(
  target: VerifiedOrg,
  clock: SyncRunKept['clock'],
): Promise<(at: number) => number> {
  if (aheadAt(clock, 0) !== undefined) return (at) => aheadAt(clock, at) ?? 0;
  const now = await orgAhead(target);
  return () => now;
}

/** A value the run wrote nothing in: none, or an empty text. */
function isEmpty(value: unknown): boolean {
  return value === null || value === undefined || value === '';
}

/** A text as Salesforce keeps it: its spaces at either end dropped, its line ends as `\n`. */
function asKept(value: unknown): string {
  return String(value).replace(/\r\n?/g, '\n').trim();
}

/** A date-time to the second, as the org compares two. */
function toSecond(value: unknown): number {
  const at = Date.parse(String(value));
  return Number.isFinite(at) ? Math.floor(at / 1_000) : Number.NaN;
}

/**
 * Whether the target holds `found` as the run wrote `sent` in `field`: by
 * the field's type, as the org keeps a value — a number to its scale, a date
 * to the day, a date-time to the second, a multi-select's values in any
 * order, a text without its spaces at either end and cut to the field's
 * length. Undefined when the value sent is none the field takes: the target
 * refused or converted it, and the run said so.
 */
export function heldAsWritten(
  field: DescribedField,
  sent: unknown,
  found: unknown,
): boolean | undefined {
  const type = field.type.toLowerCase();
  if (type === 'boolean') {
    const truth = (value: unknown): boolean =>
      value === true || String(value).toLowerCase() === 'true';
    return truth(sent) === truth(found);
  }
  if (isEmpty(found)) return false;
  switch (type) {
    case 'int':
    case 'double':
    case 'currency':
    case 'percent': {
      const a = Number(sent);
      const b = Number(found);
      if (!Number.isFinite(a)) return undefined;
      if (!Number.isFinite(b)) return false;
      const scale = field.scale ?? 0;
      return Math.abs(a - b) <= 0.5 * 10 ** -scale + 1e-9;
    }
    case 'date':
      return String(sent).slice(0, 10) === String(found).slice(0, 10);
    case 'datetime': {
      const a = toSecond(sent);
      return Number.isFinite(a) ? a === toSecond(found) : undefined;
    }
    case 'time':
      return String(sent).slice(0, 8) === String(found).slice(0, 8);
    case 'multipicklist': {
      const values = (value: unknown): string =>
        String(value)
          .split(';')
          .map((part) => part.trim())
          .filter((part) => part !== '')
          .sort()
          .join(';');
      return values(sent) === values(found);
    }
    default: {
      const length = field.length ?? 0;
      const kept = asKept(sent);
      return (length > 0 ? kept.slice(0, length) : kept) === asKept(found);
    }
  }
}

/** One object's fields, in the target and in the source, and what the run did of them. */
interface ObjectFields {
  /** The target fields the run wrote, compared, by {@link nameKey}: those of a record it created, and of one it wrote over. */
  compared: { created: Map<string, DescribedField>; updated: Map<string, DescribedField> };
  /** The target fields the run wrote that hold an email address or a phone number, and which. */
  contactPoints: Array<{ field: string; kind: ForgeContactPointKind; typed: boolean }>;
  /** The target fields the run wrote that hold a text, a rich one among them. */
  texts: string[];
  /** The object as the source describes it, when it does. */
  sourceDescribed?: unknown;
  /** The source fields a query reads, those a mapping reads among them. */
  sourceRead: string[];
  /** Whether either org keeps a record's currency. */
  currency: { source: boolean; target: boolean };
  /** Whether either org dates when a record was last modified. */
  modified: { source: boolean; target: boolean };
}

/**
 * Verifies what a Sync run wrote in its target, and says what was found:
 * see the module's comment.
 */
export class SyncRunVerifier {
  private readonly fieldMapping = new FieldMappingService();
  private readonly transforms = new TransformPipeline();

  constructor(private readonly deps: RunVerifierDeps) {}

  /** Verify the run and say what was found. */
  async verify(
    input: SyncRunToVerify,
    options: SyncRunVerifyOptions = {},
  ): Promise<SyncRunVerification> {
    const { run, stamps: landed } = await runAsLanded(this.deps.target, input.run);
    const writes = syncRunWrites(run);
    const remapTable = syncRemapTable(run, writes, input.earlierCopies);
    const configOf = await this.asWritten(input.objects ?? [], writes);

    // The run's window, from its file's dates on this machine's clock, read
    // on the org's as the run wrote: its first write, and its last, give or
    // take the verifier's leeway.
    const ahead = await runAhead(this.deps.target, run.clock);
    const firstWrite = Date.parse(run.firstWrittenAt ?? '');
    const lastWrite = Date.parse(run.lastWriteAt ?? run.lastWrittenAt ?? run.end?.at ?? '');
    const runUserId = run.runUserId;
    // Who the run wrote as is read from its first record otherwise: one it
    // wrote over was created by someone else, and the records that user
    // created in the window would be counted against the run's.
    const ordered = runUserId
      ? writes
      : [...writes].sort((a, b) => Number(b.created.length > 0) - Number(a.created.length > 0));
    const userKnown = runUserId !== undefined || (ordered[0]?.created.length ?? 0) > 0;
    const records: ForgeRunObjectRecords[] = ordered.map(({ objectApiName, created, updated }) => ({
      objectApiName,
      ids: [...created, ...updated],
    }));

    const fieldMappings: Record<string, Record<string, string>> = {};
    const fieldExclusions: Record<string, string[]> = {};
    for (const { objectApiName } of writes) {
      const { renamed, excluded } = linkMapping(configOf.get(objectApiName));
      if (Object.keys(renamed).length > 0) fieldMappings[objectApiName] = renamed;
      if (excluded.length > 0) fieldExclusions[objectApiName] = excluded;
    }

    const toVerify: RunToVerify = {
      records,
      remapTable,
      ...(Number.isFinite(firstWrite) && userKnown
        ? { runStartedAt: new Date(firstWrite + ahead(firstWrite)) }
        : {}),
      ...(Number.isFinite(lastWrite)
        ? { runRecordedAt: new Date(lastWrite), runRecordedAheadMs: ahead(lastWrite) }
        : {}),
      removalStamps: { ...run.removal?.removalStamps, ...landed },
      ...(Object.keys(fieldMappings).length > 0 ? { fieldMappings } : {}),
      ...(Object.keys(fieldExclusions).length > 0 ? { fieldExclusions } : {}),
      // A lookup a constant, a rule or an add-on field sets holds what the
      // configuration gave it, not the source's parent.
      ...(configOf.size > 0
        ? {
            writtenAs: (objectApiName, row) => {
              const config = configOf.get(objectApiName);
              return config ? this.sentOf(row, config) : row;
            },
          }
        : {}),
      ...(input.configurationUnknown !== undefined || input.lookupsLeftOut === undefined
        ? { leftOutUnknown: true }
        : {}),
      ...(input.writtenWithout ? { writtenWithout: input.writtenWithout } : {}),
      ...(input.lookupsLeftOut
        ? { leftEmptyOnSome: run.removal ? onSome(input.lookupsLeftOut) : input.lookupsLeftOut }
        : {}),
      ...(runUserId ? { runUserId } : {}),
    };
    const verification: ForgeRunVerification = await new RunVerifier(this.deps).verify(
      toVerify,
      options,
    );

    // Once the target has settled: the sample compared, and the contact
    // points read, each once.
    const runEnd = Number.isFinite(lastWrite)
      ? lastWrite + ahead(lastWrite) + CLOCK_LEEWAY_MS
      : Number.NaN;
    const runBegan = Date.parse(run.startedAt) - CLOCK_LEEWAY_MS;
    const source = this.deps.source;
    const sourceOrg = 'unavailable' in source ? undefined : source;
    const sourceOf = new Map(Object.entries(remapTable).map(([s, t]) => [recordKey(t), s]));
    const names =
      sourceOrg && Object.values(input.anonymized ?? {}).some((fields) => fields.length > 0)
        ? new NamesASyncLeft(sourceOrg, input.anonymized!)
        : undefined;
    const rewritten: SyncRewrittenObject[] = [];
    const reachable: SyncReachableField[] = [];
    let contactRecords = 0;
    let contactUnchecked: string | undefined;
    const sampleSize = options.compareSample ?? DEFAULT_COMPARE_SAMPLE;
    for (const object of writes) {
      // A file's copy is read back with the records; its body is no field to compare.
      if (SYNC_FILE_OBJECTS.includes(object.objectApiName)) continue;
      const objectConfig = configOf.get(object.objectApiName);
      // The fields the run matched on, as its file says them; the
      // configuration's, for a file kept before files said them: its
      // External ID, or each field of its key of fields.
      const matchFields =
        run.matchFields !== undefined
          ? matchedFieldsOf(run.matchFields[object.objectApiName])
          : objectConfig
            ? (syncMatchKeyOf(objectConfig) ?? matchedFieldsOf(objectConfig.externalIdField))
            : [];
      let fields: ObjectFields;
      try {
        fields = await this.objectFields(object, objectConfig, sourceOrg, {
          ...(input.writtenWithout ? { writtenWithout: input.writtenWithout } : {}),
          matchFields,
        });
      } catch (err: unknown) {
        const reason = extractErrorMessage(err);
        contactUnchecked ??= `${object.objectApiName}: ${reason}`;
        rewritten.push(unchecked(object.objectApiName, reason));
        continue;
      }
      if (sourceOrg && input.configurationUnknown === undefined) {
        rewritten.push(
          await this.compare(object, objectConfig, fields, sourceOrg, sourceOf, {
            sampleSize,
            runEnd,
            landed: new Map(
              Object.entries(landed).map(([id, at]) => [recordKey(id), Date.parse(at)]),
            ),
            runBegan,
            anonymized: input.anonymized?.[object.objectApiName] ?? [],
            ...(input.anonymizationUnknown ? { anonymizationUnknown: true } : {}),
            ...(names ? { names } : {}),
          }),
        );
      }
      try {
        const counted = await this.contactPoints(object, fields);
        contactRecords += counted.records;
        reachable.push(...counted.fields);
      } catch (err: unknown) {
        contactUnchecked ??= `${object.objectApiName}: ${extractErrorMessage(err)}`;
      }
    }

    const kept = input.keepContactPoints;
    const contactPoints: SyncContactPointsVerified = {
      ...(kept !== undefined ? { kept } : {}),
      records: contactRecords,
      reachable: reachable.reduce((sum, field) => sum + field.values, 0),
      fields: reachable,
      ...(contactUnchecked !== undefined ? { unchecked: contactUnchecked } : {}),
    };
    // A value someone can be reached at that the run should have written
    // unreachable, or one that could not be read, leaves the run short of
    // what it says: its records are not proven unreachable. So does a name
    // left in a text it anonymized, and a sample, or whom its texts may name,
    // an org did not answer the read of: the next verification may read it.
    const whom = names?.notRead();
    const short =
      (kept !== true && contactPoints.reachable > 0) ||
      contactPoints.unchecked !== undefined ||
      rewritten.some((object) => object.mayPass || object.namesLeft !== undefined) ||
      whom?.peopleNotRead?.some((people) => people.mayPass) === true;
    return {
      ...verification,
      verdict: verification.verdict === 'verified' && short ? 'partial' : verification.verdict,
      recordsVerdict: verification.verdict,
      writes: writes.map(({ objectApiName, created, updated }): SyncVerifiedWrites => ({
        objectApiName,
        created: created.length,
        updated: updated.length,
      })),
      rewritten,
      ...(!sourceOrg
        ? { rewrittenUnchecked: (source as { unavailable: string }).unavailable }
        : input.configurationUnknown !== undefined
          ? { rewrittenUnchecked: input.configurationUnknown }
          : {}),
      ...whom,
      contactPoints,
    };
  }

  /** A source record as the run sent it: through its object's mappings, rules and add-on fields. */
  private sentOf(read: Record<string, unknown>, config: SyncObjectConfig): Record<string, unknown> {
    return this.fieldMapping.applyAddOns(
      this.transforms.transformRecord(
        this.fieldMapping.apply(read, config.fieldMappings, config.excludedFields),
        config,
      ),
      config.addOnFields,
    );
  }

  /**
   * The configuration of each object the run wrote, narrowed as the run
   * narrows it to the fields its query names (`withFieldsOfItsQuery`): of a
   * configuration imported from SFDMU, every field its export does not name
   * was said rewritten by the target, and its lookups said not to hold.
   */
  private async asWritten(
    objects: readonly SyncObjectConfig[],
    writes: readonly ObjectWrites[],
  ): Promise<Map<string, SyncObjectConfig>> {
    const written = new Set(writes.map((object) => object.objectApiName));
    const configOf = new Map<string, SyncObjectConfig>();
    for (const object of objects) {
      const { objectApiName: name, query } = object;
      let narrowed = object;
      if (query !== undefined && written.has(name)) {
        try {
          const { fields } = describedFieldsSchema.parse(await this.deps.target.describe(name));
          narrowed = withFieldsOfItsQuery(object, {
            creatable: new Set(fields.map((f) => f.name)),
          });
        } catch {
          // Not described, the object is said unchecked where its fields are read.
        }
      }
      configOf.set(name, narrowed);
    }
    return configOf;
  }

  /**
   * What the run did of one object's fields: the target fields it wrote,
   * from the source's under its configuration's mappings, exclusions and
   * add-ons — the target's own names where the source cannot be read —, each
   * a record it creates may set, or one it writes over; of them, those
   * compared and those that hold a contact point, but `run.matchFields`, the
   * fields the run matched on, which it writes as read.
   */
  private async objectFields(
    object: ObjectWrites,
    objectConfig: SyncObjectConfig | undefined,
    source: SourceOrg | undefined,
    run: { writtenWithout?: SyncRunToVerify['writtenWithout']; matchFields?: readonly string[] },
  ): Promise<ObjectFields> {
    const name = object.objectApiName;
    const target = describedFieldsSchema.parse(await this.deps.target.describe(name)).fields;
    let read: DescribedField[] | undefined;
    let sourceDescribed: unknown;
    if (source) {
      try {
        sourceDescribed = await source.describe(name);
        read = describedFieldsSchema.parse(sourceDescribed).fields;
      } catch {
        // The source's names stand in for nothing: the target's are taken.
      }
    }
    const config: SyncObjectConfig = objectConfig ?? {
      objectApiName: name,
      operation: 'insert',
      fieldMappings: [],
      transformRules: [],
      excludedFields: [],
      addOnFields: [],
      batchSize: 200,
      insertOrder: 0,
    };
    const blank = Object.fromEntries(
      (read ?? target).filter((f) => !UNREAD_TYPES.has(f.type)).map((f) => [f.name, null]),
    );
    const written = new Set(
      Object.keys(
        this.fieldMapping.applyAddOns(
          this.fieldMapping.apply(blank, config.fieldMappings, config.excludedFields),
          config.addOnFields,
        ),
      ).map(nameKey),
    );
    const leftOut = new Set(Object.keys(run.writtenWithout?.[name] ?? {}).map(nameKey));
    const keys = new Set((run.matchFields ?? []).map(nameKey));
    const writes = (f: DescribedField): boolean =>
      written.has(nameKey(f.name)) &&
      !leftOut.has(nameKey(f.name)) &&
      f.name !== 'Id' &&
      f.calculated !== true &&
      f.autoNumber !== true;
    const compared = (f: DescribedField): boolean =>
      COMPARED_TYPES.has(f.type.toLowerCase()) &&
      f.extraTypeInfo !== 'richtextarea' &&
      f.name !== CURRENCY_FIELD &&
      contactPointOf(f.name, f.type) === undefined;
    const byName = (list: DescribedField[]) => new Map(list.map((f) => [nameKey(f.name), f]));
    const contactPoints = target.flatMap((f) => {
      const kind = contactPointOf(f.name, f.type);
      if (!kind || !writes(f) || keys.has(nameKey(f.name))) return [];
      if (f.createable !== true && f.updateable !== true) return [];
      const type = f.type.toLowerCase();
      return [{ field: f.name, kind, typed: type === 'email' || type === 'phone' }];
    });
    const has = (list: DescribedField[] | undefined, field: string): boolean =>
      (list ?? []).some((f) => f.name === field);
    return {
      compared: {
        created: byName(target.filter((f) => writes(f) && compared(f) && f.createable === true)),
        updated: byName(target.filter((f) => writes(f) && compared(f) && f.updateable === true)),
      },
      contactPoints,
      texts: target
        .filter((f) => writes(f) && TEXT_TYPES.has(f.type.toLowerCase()))
        .map((f) => f.name),
      ...(sourceDescribed !== undefined ? { sourceDescribed } : {}),
      // Nor from an encrypted field: the run leaves it out where its user reads
      // it masked, and so may the user of the verification.
      sourceRead: (read ?? [])
        .filter((f) => !UNREAD_TYPES.has(f.type) && f.type.toLowerCase() !== 'encryptedstring')
        .map((f) => f.name),
      currency: { source: has(read, CURRENCY_FIELD), target: has(target, CURRENCY_FIELD) },
      modified: { source: has(read, MODIFIED), target: has(target, MODIFIED) },
    };
  }

  /**
   * A sample of one object's records compared with the source records they
   * were written from, put through the run's mappings, transformations and
   * add-ons: see the module's comment.
   */
  private async compare(
    object: ObjectWrites,
    objectConfig: SyncObjectConfig | undefined,
    fields: ObjectFields,
    source: SourceOrg,
    sourceOf: ReadonlyMap<string, string>,
    window: {
      sampleSize: number;
      runEnd: number;
      /** When an update of the run that got no answer wrote a record after it, by record. */
      landed: ReadonlyMap<string, number>;
      runBegan: number;
      /** The fields the run anonymized: they hold its pseudonyms, and are not compared. */
      anonymized: readonly string[];
      /** Set when which ones it anonymized is not known. */
      anonymizationUnknown?: true;
      /** What looks in them for a name left, of a run that anonymized. */
      names?: NamesASyncLeft;
    },
  ): Promise<SyncRewrittenObject> {
    const name = object.objectApiName;
    const pseudonyms = new Set(window.anonymized.map(nameKey));
    const createdKeys = new Set(object.created.map(recordKey));
    const tied = (ids: readonly string[]): string[] =>
      ids.filter((id) => sourceOf.has(recordKey(id)));
    const sample = comparedSampleOf(tied(object.created), tied(object.updated), window.sampleSize);
    const result: SyncRewrittenObject = {
      objectApiName: name,
      compared: 0,
      sourceChanged: 0,
      targetChanged: 0,
      notInSource: 0,
      fields: [],
      ...(window.anonymized.length > 0 ? { anonymized: [...window.anonymized] } : {}),
    };
    if (sample.length === 0) {
      return {
        ...result,
        unchecked:
          "the run's file names no source record its records were written from: it was kept " +
          'before files named them',
      };
    }
    if (fields.sourceRead.length === 0) {
      return { ...result, unchecked: `the source org would not describe ${name}` };
    }
    const texts = window.names ? fields.texts.filter((f) => pseudonyms.has(nameKey(f))) : [];
    const targetColumns = [
      ...new Set([
        ...[...fields.compared.created.values(), ...fields.compared.updated.values()].map(
          (f) => f.name,
        ),
        ...texts,
      ]),
      ...(fields.modified.target ? [MODIFIED] : []),
      ...(fields.currency.target ? [CURRENCY_FIELD] : []),
    ];
    let targetRows: Array<Record<string, unknown>>;
    let sourceRows: Array<Record<string, unknown>>;
    try {
      targetRows = await readSample(this.deps.target, name, targetColumns, sample);
      sourceRows = await readSample(
        source,
        name,
        fields.sourceRead,
        sample.map((id) => sourceOf.get(recordKey(id)) as string),
      );
    } catch (err: unknown) {
      return {
        ...result,
        unchecked: extractErrorMessage(err),
        ...(mayPassByTheNextRun(err) ? { mayPass: true as const } : {}),
      };
    }
    const targetById = new Map(targetRows.map((row) => [recordKey(String(row.Id)), row]));
    const sourceById = new Map(sourceRows.map((row) => [recordKey(String(row.Id)), row]));
    const config: SyncObjectConfig = objectConfig ?? {
      objectApiName: name,
      operation: 'insert',
      fieldMappings: [],
      transformRules: [],
      excludedFields: [],
      addOnFields: [],
      batchSize: 200,
      insertOrder: 0,
    };
    const differ = new Map<string, { field: string; records: number }>();
    const ofTheRun: RecordOfTheRun[] = [];
    let notInTarget = 0;
    for (const id of sample) {
      const target = targetById.get(recordKey(id));
      // Not there: the reading of the run's records says so, and this counts
      // it as why it was not compared. Left uncounted, a sample none of whose
      // records the target held read "0 compared, every field as the run
      // wrote it".
      if (!target) {
        notInTarget++;
        continue;
      }
      const modified = Date.parse(String(target[MODIFIED] ?? ''));
      const writtenUntil = Math.max(window.runEnd, window.landed.get(recordKey(id)) ?? -Infinity);
      if (Number.isFinite(writtenUntil) && Number.isFinite(modified) && modified > writtenUntil) {
        result.targetChanged++;
        continue;
      }
      const read = sourceById.get(recordKey(sourceOf.get(recordKey(id)) as string));
      if (!read) {
        result.notInSource++;
        continue;
      }
      const sourceModified = Date.parse(String(read[MODIFIED] ?? ''));
      if (Number.isFinite(sourceModified) && sourceModified > window.runBegan) {
        result.sourceChanged++;
        continue;
      }
      let sent: Record<string, unknown>;
      try {
        sent = this.sentOf(read, config);
      } catch (err: unknown) {
        return { ...result, unchecked: extractErrorMessage(err) };
      }
      const sentByName = new Map(
        Object.entries(sent).map(([field, value]) => [nameKey(field), value]),
      );
      // Written in another currency than it was read in: its amounts were
      // converted by the run, as it said, not rewritten by the target.
      const converted =
        fields.currency.source &&
        fields.currency.target &&
        !isEmpty(read[CURRENCY_FIELD]) &&
        read[CURRENCY_FIELD] !== target[CURRENCY_FIELD];
      result.compared++;
      ofTheRun.push({
        read,
        sent: Object.fromEntries(window.anonymized.map((f) => [f, sentByName.get(nameKey(f))])),
        now: target,
      });
      const written = createdKeys.has(recordKey(id))
        ? fields.compared.created
        : fields.compared.updated;
      for (const [key, field] of written) {
        if (!sentByName.has(key) || pseudonyms.has(key)) continue;
        const value = sentByName.get(key);
        // Left empty, a field takes the target's default value.
        if (isEmpty(value)) continue;
        if (converted && field.type.toLowerCase() === 'currency') continue;
        if (heldAsWritten(field, value, target[field.name]) !== false) continue;
        const counted = differ.get(key) ?? { field: field.name, records: 0 };
        counted.records++;
        differ.set(key, counted);
      }
    }
    result.fields = [...differ.values()]
      .sort((a, b) => b.records - a.records || a.field.localeCompare(b.field))
      .slice(0, NAMED_REWRITTEN_FIELDS);
    if (window.anonymizationUnknown && result.fields.length > 0) result.anonymizationUnknown = true;
    if (window.names && texts.length > 0) {
      const { sourceDescribed: described } = fields;
      const { anonymized } = window;
      Object.assign(
        result,
        await window.names.leftIn({ objectApiName: name, described, anonymized, texts }, ofTheRun),
      );
    }
    return notInTarget > 0 ? { ...result, notInTarget } : result;
  }

  /**
   * The email addresses and phone numbers someone can be reached at in the
   * fields of one object's records the run wrote: every record of the run
   * read, two hundred a query. An address on a reserved domain, a number in
   * a range kept for fiction, reaches nobody (`drawnContactPointOf`).
   */
  private async contactPoints(
    object: ObjectWrites,
    fields: ObjectFields,
  ): Promise<{ records: number; fields: SyncReachableField[] }> {
    const ids = [...object.created, ...object.updated];
    if (fields.contactPoints.length === 0 || ids.length === 0) return { records: 0, fields: [] };
    const rows = await readRecordsById(
      byIdReadsOf(this.deps.target, object.objectApiName),
      object.objectApiName,
      fields.contactPoints.map((point) => point.field),
      ids,
    );
    const counted = new Map<string, number>();
    for (const row of rows) {
      for (const point of fields.contactPoints) {
        const value = row[point.field];
        if (typeof value !== 'string' || value.trim() === '') continue;
        const values = point.typed ? [value] : contactPointsInText(point.kind, value);
        const reachable = values.filter((one) => drawnContactPointOf(one) === undefined).length;
        if (reachable > 0) counted.set(point.field, (counted.get(point.field) ?? 0) + reachable);
      }
    }
    return {
      records: rows.length,
      fields: fields.contactPoints.flatMap(({ field }) => {
        const values = counted.get(field) ?? 0;
        return values > 0 ? [{ objectApiName: object.objectApiName, field, values }] : [];
      }),
    };
  }
}

/**
 * The records of an object compared with their source: half of `size` among
 * those the run created and half among those it wrote over, the one taking the
 * room the other leaves, each from its first to its last at even steps
 * (`linkSampleOf`). The first `size` were the first created alone: what the
 * target had made of a record the run wrote over was never read.
 */
function comparedSampleOf(
  created: readonly string[],
  updated: readonly string[],
  size: number,
): string[] {
  const ofUpdated = Math.min(updated.length, Math.max(Math.floor(size / 2), size - created.length));
  return [...linkSampleOf(created, size - ofUpdated), ...linkSampleOf(updated, ofUpdated)];
}

/** An object's comparison that could not run, and why. */
function unchecked(objectApiName: string, reason: string): SyncRewrittenObject {
  return {
    objectApiName,
    compared: 0,
    sourceChanged: 0,
    targetChanged: 0,
    notInSource: 0,
    fields: [],
    unchecked: reason,
  };
}

/**
 * The records of a sample by id, with every field named: in column groups
 * when they do not fit one query (`readColumnsApart`), as the run read them.
 */
async function readSample(
  org: SourceOrg,
  objectApiName: string,
  fields: readonly string[],
  ids: readonly string[],
): Promise<Array<Record<string, unknown>>> {
  const object = assertSoqlIdentifier(objectApiName);
  const byId = byIdReadsOf(org, objectApiName);
  const columns = [...new Set(['Id', ...fields])].map(assertSoqlIdentifier);
  const rows: Array<Record<string, unknown>> = [];
  for (const list of idLists(ids)) {
    const read = await readColumnsApart<Record<string, unknown>>(
      `SELECT ${columns.join(', ')} FROM ${object} WHERE Id IN (${list})`,
      async (statement) =>
        (await byId.query(statement)).records.flatMap((record) =>
          typeof record === 'object' && record !== null ? [record as Record<string, unknown>] : [],
        ),
    );
    for (const row of read) {
      const values = { ...row };
      delete values.attributes;
      rows.push(values);
    }
  }
  return rows;
}

/**
 * A verification's counts, every object together, as the audit trail keeps
 * them: Forge's (`verificationTotals`), with the fields the target rewrote on
 * the sample and the contact points someone can be reached at. Counts only.
 */
export function syncVerificationTotals(verification: SyncRunVerification): Record<string, number> {
  const sum = <T>(list: readonly T[], pick: (item: T) => number): number =>
    list.reduce((total, item) => total + pick(item), 0);
  return {
    ...verificationTotals(verification),
    created: sum(verification.writes, (w) => w.created),
    updated: sum(verification.writes, (w) => w.updated),
    compared: sum(verification.rewritten, (o) => o.compared),
    fieldsRewritten: sum(verification.rewritten, (o) => o.fields.length),
    ...(verification.rewritten.some((o) => o.namesLeft)
      ? { textsWithNamesLeft: sum(verification.rewritten, (o) => o.namesLeft?.length ?? 0) }
      : {}),
    reachableContactPoints: verification.contactPoints.reachable,
    ...(verification.leftAsRead
      ? { fieldsLeftAsRead: sum(Object.values(verification.leftAsRead), (names) => names.length) }
      : {}),
  };
}
