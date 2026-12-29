import type {
  CleanupObjectResult,
  CleanupOrphans,
  CleanupRecommendation,
  CleanupScanResult,
  DataQualityScanTarget,
} from '@sandforge/shared';
import { ORPHAN_FILL_THRESHOLD } from '@sandforge/shared';

import {
  assertSoqlIdentifier,
  sanitizeSoqlValue,
  soqlNumber,
} from '../../core/common/soqlValidator.js';
import { isArticleFilterRefusal } from '../../core/common/articleReads.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import {
  countFills,
  countStale,
  describedObjectSchema,
  DUPLICATE_GROUP_LIMIT,
  DUPLICATE_SAMPLE,
  findDuplicates,
  isDuplicateKey,
  isFilledIn,
  repeatedValues,
  SINGLE_FIELD_QUERIES,
} from './DataQualityScanner.js';
import type { DescribedField, DescribedObject } from './DataQualityScanner.js';
import { ARTICLES_NOT_CLEANED } from '../seed/articleRemoval.js';
import { cleanedRows, type CleanupReads } from './cleanedRows.js';
import { holdersOf } from './fieldHolders.js';
import type { OrgSession } from './RecordRemoval.js';
import { isRecordId } from './RecordRemoval.js';

/** What a cleanup scan is asked to read. */
export interface CleanupScanRequest {
  orgId: string;
  objects: DataQualityScanTarget[];
  /** Records not modified for this many days count as stale. */
  staleDays: number;
}

/**
 * Objects a lookup to which is no parent: the owner, the queue, the record
 * type, the org's own settings. A record whose record type is empty uses the
 * default one; nobody is left without a parent by it.
 */
const NOT_A_PARENT = new Set([
  'User',
  'Group',
  'RecordType',
  'BusinessHours',
  'Profile',
  'UserRole',
]);

/**
 * Whether a lookup can leave a record an orphan: a person fills it, it points
 * at one object that is a parent, and the org lets it be empty. A lookup the
 * org requires — a master-detail — is never empty, and one that may point at
 * several objects says nothing of which one a record should have.
 */
export function isOrphanLookup(field: DescribedField): boolean {
  return (
    field.type === 'reference' &&
    isFilledIn(field) &&
    field.nillable === true &&
    field.filterable === true &&
    field.referenceTo?.length === 1 &&
    !NOT_A_PARENT.has(field.referenceTo[0])
  );
}

/**
 * Whether the business relies on a lookup: at least {@link ORPHAN_FILL_THRESHOLD}
 * of the object's records fill it. Nine records in ten carry it on purpose;
 * the tenth, which leaves it empty, is the orphan a cleanup lists.
 */
export function isReliedOn(filled: number, total: number): boolean {
  return total > 0 && filled / total >= ORPHAN_FILL_THRESHOLD;
}

/** Read one object. A describe or a count the org refuses fails the object, not the scan. */
async function scanObject(
  conn: Pick<OrgSession, 'describe' | 'query'>,
  target: DataQualityScanTarget,
  staleDays: number,
): Promise<CleanupObjectResult> {
  let described: DescribedObject;
  let objectApiName: string;
  let totalRecords: number;
  let rows: CleanupReads;
  try {
    described = describedObjectSchema.parse(
      await conn.describe(assertSoqlIdentifier(target.objectApiName)),
    );
    objectApiName = assertSoqlIdentifier(described.name);
    if (described.queryable === false) throw new Error(`${objectApiName} cannot be queried.`);
    rows = cleanedRows(conn, described);
    totalRecords = (await rows.query(`SELECT COUNT() FROM ${objectApiName}`)).totalSize;
  } catch (err: unknown) {
    return {
      status: 'failed',
      objectApiName: target.objectApiName,
      // An org that counts versions one status at a time alone: a scan would
      // name none, and nothing it found could be deleted.
      message: isArticleFilterRefusal(err) ? ARTICLES_NOT_CLEANED : extractErrorMessage(err),
    };
  }

  const keyFields = described.fields
    .filter(isDuplicateKey)
    .sort((a, b) => a.label.localeCompare(b.label));
  const lookups = described.fields.filter(isOrphanLookup);
  // Every field a person fills in is counted, as Quality counted them: the
  // scan says how filled each one is beside what can be deleted. The lookups
  // come first, so the budget of single-field counts never leaves one an
  // orphan is found by uncounted.
  const filledIn = [
    ...lookups,
    ...described.fields.filter((f) => isFilledIn(f) && !lookups.includes(f)),
  ];

  // Three independent reads, the queries Quality counted with.
  const [fills, duplicates, stale] = await Promise.all([
    countFills(rows, described, filledIn, totalRecords),
    findDuplicates(rows, objectApiName, keyFields, target.duplicateKey, totalRecords),
    countStale(rows, objectApiName, described.fields, staleDays, totalRecords),
  ]);

  const orphans: CleanupOrphans[] = fills.fields
    .filter(
      (f) =>
        lookups.some((l) => l.name === f.fieldApiName) &&
        // Of a lookup only the person accounts hold, a company is no orphan.
        isReliedOn(f.filled, f.outOf ?? totalRecords) &&
        f.filled < (f.outOf ?? totalRecords),
    )
    .map((f) => {
      const lookup = lookups.find((l) => l.name === f.fieldApiName);
      return {
        fieldApiName: f.fieldApiName,
        label: f.label,
        referenceTo: lookup?.referenceTo?.[0] ?? '',
        filled: f.filled,
        empty: (f.outOf ?? totalRecords) - f.filled,
        ...(f.outOf !== undefined ? { outOf: f.outOf } : {}),
      };
    })
    .sort((a, b) => b.empty - a.empty || a.label.localeCompare(b.label));

  return {
    status: 'scanned',
    objectApiName: target.objectApiName,
    label: described.label,
    totalRecords,
    fields: fills.fields,
    unmeasured: fills.unmeasured,
    stale: stale.stale,
    orphans,
    duplicates: duplicates.duplicates,
    keyFields: keyFields.map((f) => ({ fieldApiName: f.name, label: f.label })),
    errors: [...fills.errors, ...duplicates.errors, ...stale.errors],
    // Delete was offered on every object, and refused once its review opened.
    deletable: described.deletable === true,
  };
}

/**
 * Count what a cleanup would look at in the objects asked for: the records
 * nobody has modified for `staleDays`, the orphans of each lookup the business
 * relies on, and the values of a key more than one record carries — and how
 * filled each field a person fills in is, which a Quality tab of its own
 * counted with the same queries.
 *
 * Every figure is a count the org made — `COUNT(field)` for the fields, the
 * duplicate search, the staleness count — so a scan reads no record, and what
 * it costs depends on the fields, not on the records.
 *
 * @param conn - The org.
 * @param request - The org, the objects and the staleness threshold.
 * @param now - When the scan ran (injected by tests).
 */
export async function scanCleanup(
  conn: Pick<OrgSession, 'describe' | 'query'>,
  request: CleanupScanRequest,
  now: () => Date = () => new Date(),
): Promise<CleanupScanResult> {
  if (!Number.isInteger(request.staleDays) || request.staleDays < 1) {
    throw new Error(`A staleness threshold is a whole number of days, not ${request.staleDays}.`);
  }
  const scannedAt = now().toISOString();
  const objects: CleanupObjectResult[] = [];
  for (const target of request.objects) {
    objects.push(await scanObject(conn, target, request.staleDays));
  }
  return {
    orgId: request.orgId,
    staleDays: request.staleDays,
    scannedAt,
    orphanThreshold: ORPHAN_FILL_THRESHOLD,
    bounds: {
      duplicateGroupLimit: DUPLICATE_GROUP_LIMIT,
      duplicateSample: DUPLICATE_SAMPLE,
      singleFieldQueries: SINGLE_FIELD_QUERIES,
    },
    objects,
  };
}

/**
 * Where an export of a recommendation carries on: past the records the
 * exports before it took. `skip` counts them; the stale records are taken
 * past the last one's date of last modification and Id, the orphans past its
 * Id, and the copies of a repeated value past the first `skip` of them.
 */
export interface CleanupCursor {
  skip: number;
  id?: string;
  /** The last stale record's `LastModifiedDate`, as the org gave it. */
  modified?: string;
}

/** The records a recommendation names, as far as one run acts on them. */
export interface ResolvedRecommendation {
  object: DescribedObject;
  /** Records the recommendation names, all told. */
  total: number;
  /** The ones this run acts on: at most the run's limit. */
  ids: string[];
  /** More records are recommended than this run acts on. */
  truncated: boolean;
  /** Where the next export carries on, when there are more. */
  next?: CleanupCursor;
}

/** A date and time as SOQL compares one: to the second, in UTC. */
function soqlDateTime(value: string): string | undefined {
  const at = Date.parse(value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  return Number.isNaN(at) ? undefined : new Date(at).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** Past the records an export before took: none past `cursor`, or more recommended than taken. */
function nextOf(
  cursor: CleanupCursor | undefined,
  taken: number,
  total: number,
  last: Omit<CleanupCursor, 'skip'>,
): CleanupCursor | undefined {
  const skip = (cursor?.skip ?? 0) + taken;
  return taken > 0 && skip < total ? { skip, ...last } : undefined;
}

/** The Ids of an answer's records, those that are Ids. */
function idsOf(records: readonly unknown[]): string[] {
  return records.flatMap((record) => {
    const id =
      typeof record === 'object' && record !== null ? (record as { Id?: unknown }).Id : undefined;
    return isRecordId(id) ? [id] : [];
  });
}

/**
 * A value of a key, written as SOQL writes it for the field's type; undefined
 * for a type whose literals this does not write — a date and time, a time —
 * which the caller refuses rather than guesses at.
 */
export function soqlLiteral(type: string, value: string | number | boolean): string | undefined {
  switch (type) {
    case 'int':
    case 'long':
    case 'double':
    case 'currency':
    case 'percent':
      return typeof value === 'number' ? soqlNumber(value) : undefined;
    case 'boolean':
      return typeof value === 'boolean' ? String(value) : undefined;
    case 'date':
      return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined;
    case 'datetime':
    case 'time':
      return undefined;
    default:
      return typeof value === 'string' ? `'${sanitizeSoqlValue(value)}'` : undefined;
  }
}

/** How the org groups a key's values: text whatever its case. */
function groupKey(type: string, value: unknown): string {
  const text = String(value ?? '');
  return typeof value === 'string' && type !== 'date' ? text.toLowerCase() : text;
}

/** Values of a key one read of their records names. */
const VALUES_PER_QUERY = 100;

/** Rows one read of duplicate copies returns at most: one page. */
const COPIES_PER_QUERY = 2000;

/**
 * The copies of every repeated value of a key, less one per value: the record
 * modified last, which holds the freshest data, is kept. Read value list by
 * value list, until `limit` copies are found.
 */
async function duplicateCopies(
  conn: Pick<OrgSession, 'query'>,
  object: DescribedObject,
  key: DescribedField,
  limit: number,
): Promise<{ total: number; ids: string[] }> {
  const objectApiName = assertSoqlIdentifier(object.name);
  const field = assertSoqlIdentifier(key.name);
  const repeated = await repeatedValues(conn, objectApiName, key.name);
  const total = repeated.rows.reduce((sum, row) => sum + row.count - 1, 0);
  const literals = repeated.rows.map((row) => soqlLiteral(key.type, row.value));
  if (literals.some((l) => l === undefined)) {
    throw new Error(
      `Copies of ${object.label} records cannot be picked out by ${key.label}: its values are ` +
        'dates and times, which this cleanup does not compare.',
    );
  }
  const hasModified = object.fields.some((f) => f.name === 'LastModifiedDate');
  const ids: string[] = [];
  for (let at = 0; at < literals.length && ids.length < limit; at += VALUES_PER_QUERY) {
    const list = literals.slice(at, at + VALUES_PER_QUERY).join(', ');
    const answer = await conn.query(
      `SELECT Id, ${field}${hasModified ? ', LastModifiedDate' : ''} FROM ${objectApiName} ` +
        `WHERE ${field} IN (${list}) ORDER BY Id LIMIT ${COPIES_PER_QUERY}`,
    );
    const groups = new Map<string, Array<{ id: string; modified: string }>>();
    for (const raw of answer.records) {
      if (typeof raw !== 'object' || raw === null) continue;
      const record = raw as Record<string, unknown>;
      if (!isRecordId(record.Id)) continue;
      const bucket = groupKey(key.type, record[key.name]);
      const members = groups.get(bucket) ?? [];
      members.push({
        id: record.Id,
        modified: typeof record.LastModifiedDate === 'string' ? record.LastModifiedDate : '',
      });
      groups.set(bucket, members);
    }
    for (const members of groups.values()) {
      // The latest modification first; between two modified at once, the
      // newer record.
      members.sort((a, b) => b.modified.localeCompare(a.modified) || b.id.localeCompare(a.id));
      for (const copy of members.slice(1)) {
        if (ids.length >= limit) break;
        ids.push(copy.id);
      }
    }
  }
  return { total, ids };
}

/**
 * The records a cleanup recommendation names, oldest or first by Id, at most
 * `limit` of them — checked against the rule that made it, so a request can
 * only ever name what a scan would recommend.
 *
 * - `stale`: not modified in `days` days, the oldest first.
 * - `orphans`: the lookup is one the business relies on (see
 *   {@link isReliedOn}), counted again now, and these records leave it empty:
 *   of a lookup only the person accounts hold, person accounts alone.
 * - `duplicates`: every record but the one modified last, for each value of
 *   the key more than one record carries.
 *
 * @throws When the recommendation does not apply to the object as it is now.
 */
export async function resolveRecommendation(
  org: Pick<OrgSession, 'describe' | 'query'>,
  objectApiName: string,
  recommendation: CleanupRecommendation,
  limit: number,
  after?: CleanupCursor,
): Promise<ResolvedRecommendation> {
  const object = describedObjectSchema.parse(
    await org.describe(assertSoqlIdentifier(objectApiName)),
  );
  const conn = cleanedRows(org, object);
  const name = assertSoqlIdentifier(object.name);
  const fieldOf = (fieldApiName: string): DescribedField | undefined =>
    object.fields.find((f) => f.name.toLowerCase() === fieldApiName.toLowerCase());

  if (recommendation.kind === 'stale') {
    if (!Number.isInteger(recommendation.days) || recommendation.days < 1) {
      throw new Error(
        `A staleness threshold is a whole number of days, not ${recommendation.days}.`,
      );
    }
    if (!fieldOf('LastModifiedDate')) {
      throw new Error(`${object.label} records carry no date of last modification.`);
    }
    const where = `LastModifiedDate < LAST_N_DAYS:${recommendation.days}`;
    const total = (await conn.query(`SELECT COUNT() FROM ${name} WHERE ${where}`)).totalSize;
    const at = after?.modified !== undefined ? soqlDateTime(after.modified) : undefined;
    // Past the last record an export before took, in the same order: run
    // again, an export took the same oldest records again.
    const past =
      at !== undefined && after?.id !== undefined && isRecordId(after.id)
        ? ` AND (LastModifiedDate > ${at} OR (LastModifiedDate = ${at} AND Id > '${after.id}'))`
        : '';
    const answer = await conn.query(
      `SELECT Id, LastModifiedDate FROM ${name} WHERE ${where}${past} ` +
        `ORDER BY LastModifiedDate, Id LIMIT ${limit}`,
    );
    const ids = idsOf(answer.records);
    const last = answer.records.at(-1) as { LastModifiedDate?: unknown } | undefined;
    const next = nextOf(after, ids.length, total, {
      id: ids.at(-1),
      ...(typeof last?.LastModifiedDate === 'string' ? { modified: last.LastModifiedDate } : {}),
    });
    return {
      object,
      total,
      ids,
      truncated: (after?.skip ?? 0) + ids.length < total,
      ...(next ? { next } : {}),
    };
  }

  if (recommendation.kind === 'orphans') {
    const lookup = fieldOf(recommendation.fieldApiName);
    if (!lookup || !isOrphanLookup(lookup)) {
      throw new Error(
        `${recommendation.fieldApiName} is not a lookup of ${object.label} that can leave a record without its parent.`,
      );
    }
    const field = assertSoqlIdentifier(lookup.name);
    const holders = holdersOf(object, lookup.name);
    const empty = `${field} = null${holders !== undefined ? ` AND ${holders}` : ''}`;
    const all = (
      await conn.query(
        `SELECT COUNT() FROM ${name}${holders !== undefined ? ` WHERE ${holders}` : ''}`,
      )
    ).totalSize;
    const total = (await conn.query(`SELECT COUNT() FROM ${name} WHERE ${empty}`)).totalSize;
    if (!isReliedOn(all - total, all)) {
      throw new Error(
        `${lookup.label} is filled on fewer than ${Math.round(ORPHAN_FILL_THRESHOLD * 100)}% of ` +
          `${object.label} records${holders !== undefined ? ' that are person accounts' : ''}: the business does not rely on it, and a record without it is no orphan.`,
      );
    }
    const past = after?.id !== undefined && isRecordId(after.id) ? ` AND Id > '${after.id}'` : '';
    const answer = await conn.query(
      `SELECT Id FROM ${name} WHERE ${empty}${past} ORDER BY Id LIMIT ${limit}`,
    );
    const ids = idsOf(answer.records);
    const next = nextOf(after, ids.length, total, { id: ids.at(-1) });
    return {
      object,
      total,
      ids,
      truncated: (after?.skip ?? 0) + ids.length < total,
      ...(next ? { next } : {}),
    };
  }

  const key = fieldOf(recommendation.keyField);
  if (!key || !isDuplicateKey(key)) {
    throw new Error(
      `${recommendation.keyField} is not a field ${object.label} records can be grouped by.`,
    );
  }
  // The copies come in the same order each time: past the ones an export
  // before took, the next ones.
  const skip = after?.skip ?? 0;
  const copies = await duplicateCopies(conn, object, key, skip + limit);
  const ids = copies.ids.slice(skip);
  const next = nextOf(after, ids.length, copies.total, {});
  return {
    object,
    total: copies.total,
    ids,
    truncated: skip + ids.length < copies.total,
    ...(next ? { next } : {}),
  };
}
