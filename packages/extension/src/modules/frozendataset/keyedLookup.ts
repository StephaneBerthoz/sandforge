/**
 * The target record each dataset record matches on its identity keys: what a
 * reload, or a load that links by keys, reuses instead of writing again.
 */

import {
  assertSoqlIdentifier,
  sanitizeSoqlValue,
  soqlNumber,
} from '../../core/common/soqlValidator.js';
import { MAX_STATEMENT_URI_CHARS, uriLength } from '../../core/common/wideRead.js';
import type { FrozenKeysShared } from '@sandforge/shared';
import { INVALID_TLD, TEST_TLD } from '../forge/stages/contactPointForms.js';
import type { TargetObjectDescribe } from './loadTypes.js';

/** What {@link findByKeys} reads of the target. */
export interface KeyedLookupReads {
  query(soql: string): Promise<Array<Record<string, unknown>>>;
}

/** A record as the lookup asks about it: its referenceId and the values it writes. */
export interface KeyedRecord {
  referenceId: string;
  fields: Record<string, unknown>;
}

/**
 * What of a record's identity key the dataset holds otherwise than its source
 * did: a replay writes an email made unreachable, a name masked. The target
 * holds the record under the source's value.
 */
export interface KeyAsHeld {
  /** The key fields whose value changed, each with the source's. */
  fields: Readonly<Record<string, unknown>>;
}

/** A record with what the source held of its key, where the dataset holds something else. */
function withKeyAsHeld(
  record: KeyedRecord,
  asHeld: ReadonlyMap<string, KeyAsHeld> | undefined,
): KeyedRecord {
  const held = asHeld?.get(record.referenceId);
  return held === undefined ? record : { ...record, fields: { ...record.fields, ...held.fields } };
}

/**
 * Whether each value of a key the dataset holds otherwise than its source is
 * the source's address with `.invalid` after it: written so by every run, it
 * names in the target the record an earlier one wrote. A phone number, an
 * address too long for `.invalid` and a masked value are drawn with the salt
 * of the run: the number another run or another record was given, and linked
 * by one, a record went to somebody else's.
 */
function writtenAlikeByEveryRun({ fields: made }: KeyedRecord, held: KeyAsHeld): boolean {
  return Object.entries(held.fields).every(
    ([name, value]) => typeof value === 'string' && made[name] === `${value.trim()}${INVALID_TLD}`,
  );
}

/** That record as a target that refused `.invalid` holds it: sent again under `.test`. */
function underTest(record: KeyedRecord, { fields: held }: KeyAsHeld): KeyedRecord {
  const again = Object.entries(held).map(([name, value]) => [
    name,
    `${String(value).trim()}${TEST_TLD}`,
  ]);
  return { ...record, fields: { ...record.fields, ...Object.fromEntries(again) } };
}

/**
 * What `records` are looked up by, one lookup after the other, a record found
 * by one left out of those after it: the value the source held, then the one
 * written, where it is the same in every run ({@link writtenAlikeByEveryRun}),
 * and the form it goes in where the target refused that one. Looked up by what
 * they write alone, a replay linked by email found none of the contacts the
 * target holds, their addresses made unreachable first, and created every one
 * again.
 */
function lookupsOf(
  records: readonly KeyedRecord[],
  asHeld: ReadonlyMap<string, KeyAsHeld> | undefined,
): KeyedRecord[][] {
  const alike = records.flatMap((record) => {
    const held = asHeld?.get(record.referenceId);
    return held && writtenAlikeByEveryRun(record, held) ? [{ record, held }] : [];
  });
  return [
    records.map((record) => withKeyAsHeld(record, asHeld)),
    ...(alike.length > 0
      ? [
          alike.map(({ record }) => record),
          alike.map(({ record, held }) => underTest(record, held)),
        ]
      : []),
  ];
}

/**
 * Of the records of an object a load is about to write, those its lookup by
 * the values the dataset holds did not ask about: each that leaves a key
 * field empty there, as it is written, and each whose key names a record the
 * load had not matched (`by.unasked`), under the key that lookup would have
 * asked. One asked about and not found is not asked about again.
 *
 * @param aligned - The records as the load writes them.
 * @param held - The same as the dataset holds them.
 */
export function leftToAsk(
  aligned: readonly KeyedRecord[],
  held: readonly KeyedRecord[],
  keyFields: readonly string[],
  { unasked, asHeld }: Pick<KeyedLookupBy, 'unasked' | 'asHeld'>,
): KeyedRecord[] {
  const heldBy = new Map(held.map((r) => [r.referenceId, withKeyAsHeld(r, asHeld).fields]));
  return aligned.flatMap((r) => {
    const fields = heldBy.get(r.referenceId) ?? {};
    if (unasked?.has(r.referenceId)) {
      const key = Object.fromEntries(keyFields.map((f) => [f, fields[f]]));
      return [{ ...r, fields: { ...r.fields, ...key } }];
    }
    return keyFields.some((f) => leftEmpty(fields[f])) ? [r] : [];
  });
}

/** Field types whose value no statement compares as the dataset writes it. */
const UNCOMPARABLE: ReadonlySet<string> = new Set([
  'datetime',
  'time',
  'base64',
  'location',
  'address',
]);

/** A key field no statement compares, with the type the target gives it. */
export interface UncomparableKey {
  objectApiName: string;
  field: string;
  type: string;
}

/**
 * What of `keyFields` cannot be an identity key of the object, as the target
 * describes it: the first of them of a type no statement compares a value to
 * as the dataset holds it. Undefined when each can be.
 */
export function uncomparableKey(
  objectApiName: string,
  keyFields: readonly string[],
  described: TargetObjectDescribe | undefined,
): UncomparableKey | undefined {
  for (const field of keyFields) {
    const type = described?.fields.find((f) => f.name === field)?.type;
    if (type !== undefined && UNCOMPARABLE.has(type)) return { objectApiName, field, type };
  }
  return undefined;
}

/** The refusal of a load over a key {@link uncomparableKey} names, and the way out. */
export function uncomparableKeyMessage({ objectApiName, field, type }: UncomparableKey): string {
  return (
    `${objectApiName}.${field} cannot be an identity key: the target types it ${type}, which a ` +
    `reload cannot look a record up by. Nothing was written. Key ${objectApiName} on an ` +
    'external id or on text fields in identityKeys of the configuration, then load again.'
  );
}

/** Records one statement names at most, however short their keys. */
const CLAUSES_PER_STATEMENT = 100;

/**
 * Characters `text` takes on the wire: percent-encoded as jsforce writes it,
 * and each quote as `%27`, as node-fetch writes the URL again after it.
 */
function wireLength(text: string): number {
  return uriLength(text) + 2 * (text.match(/'/g)?.length ?? 0);
}

/**
 * The WHERE of each statement asking for `clauses`, joined by OR: as many as
 * the wire takes behind `select` ({@link MAX_STATEMENT_URI_CHARS}), at most
 * {@link CLAUSES_PER_STATEMENT}. Cut by their count alone, a hundred records
 * of four key fields, or of one name a hundred letters long, went past what
 * an org answers.
 */
function wheresOf(select: string, clauses: readonly string[]): string[] {
  const wheres: string[] = [];
  const separator = wireLength(' OR ');
  let held: string[] = [];
  let length = wireLength(select);
  for (const clause of clauses) {
    const cost = wireLength(clause);
    const full =
      held.length >= CLAUSES_PER_STATEMENT || length + separator + cost > MAX_STATEMENT_URI_CHARS;
    if (held.length > 0 && full) {
      wheres.push(held.join(' OR '));
      held = [];
      length = wireLength(select);
    }
    length += (held.length > 0 ? separator : 0) + cost;
    held.push(clause);
  }
  if (held.length > 0) wheres.push(held.join(' OR '));
  return wheres;
}

/** The field types compared with a number. */
const NUMBER_TYPES: ReadonlySet<string> = new Set(['int', 'long', 'double', 'currency', 'percent']);

/** A record id, 15 or 18 letters and digits. */
const RECORD_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/**
 * The literal of a key value as the target types its field, as
 * `CleanupScanner.soqlLiteral` writes one: a date unquoted, a number or a
 * boolean bare, text quoted. Of a lookup, the id of the record the dataset
 * names, which `mapping` gives once the load matched it, `null` until then:
 * no target record can hold it yet. Untyped — the describe does not name the
 * field —, by the value's own type.
 */
function literalOf(
  type: string | undefined,
  value: unknown,
  mapping: ReadonlyMap<string, string>,
): string | null {
  if (type === 'reference') {
    const id = mapping.get(String(value)) ?? (RECORD_ID.test(String(value)) ? String(value) : '');
    return id === '' ? null : `'${sanitizeSoqlValue(id)}'`;
  }
  if (type === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(String(value))) return String(value);
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  const text = String(value);
  // A number field takes no quotes, whichever way the dataset holds its value.
  const number =
    typeof value === 'number' || (type !== undefined && NUMBER_TYPES.has(type))
      ? soqlNumber(text)
      : undefined;
  return number ?? `'${sanitizeSoqlValue(text)}'`;
}

/**
 * A tuple of key values as one string, as the org compares them: an id by its
 * first fifteen characters, a number by its value though the dataset holds it
 * as text.
 */
function tupleOf(values: readonly unknown[], types: ReadonlyArray<string | undefined>): string {
  return JSON.stringify(
    values.map((v, i) => {
      if (v === undefined) return null;
      const type = types[i];
      if (type === 'reference') return String(v).slice(0, 15);
      const number =
        typeof v === 'string' && type !== undefined && NUMBER_TYPES.has(type) && soqlNumber(v);
      return number ? Number(number) : v;
    }),
  );
}

/**
 * Records of one object that share their identity key with another record of
 * the dataset, under a key the target holds fewer records of, but some: how
 * many, and how many of them go in. Linked to the one record before, those
 * are now inserted, which the load says.
 */
export interface KeysShared {
  objectApiName: string;
  count: number;
  inserted: number;
}

/**
 * The report's or the plan's `keysShared`, `{}` when no record shares its key
 * with another past what the target holds: per object, counts alone.
 */
export function keysSharedOf(
  shared: readonly KeysShared[],
  would = false,
): { keysShared?: FrozenKeysShared[] } {
  if (shared.length === 0) return {};
  return {
    keysShared: merged(shared).map(({ objectApiName, count, inserted }) => ({
      objectApiName,
      count,
      inserted,
      note:
        `${count} records share an identity key the target holds fewer records of: ` +
        `${inserted} ${would ? 'would be inserted' : 'inserted'}`,
    })),
  };
}

/** What a load's line says of `shared`, per object: empty when nothing. */
export function keysSharedSaid(shared: readonly KeysShared[], would = false): string[] {
  return (keysSharedOf(shared, would).keysShared ?? []).map(
    ({ objectApiName, note }) => `${objectApiName}: ${note}`,
  );
}

/** `shared` with one entry per object, in the order they first come. */
function merged(shared: readonly KeysShared[]): KeysShared[] {
  const byObject: KeysShared[] = [];
  for (const { objectApiName, count, inserted } of shared) {
    countShared(byObject, objectApiName, count, inserted);
  }
  return byObject;
}

/** What {@link findByKeys} gives back first, and where it counts the records sharing a key. */
export interface KeyedLookupBy {
  /** The record an earlier load wrote for each record of the dataset, by referenceId. */
  earlier?: ReadonlyMap<string, string>;
  /** Where it adds the records sharing a key the target holds fewer of: see {@link KeysShared}. */
  shared?: KeysShared[];
  /**
   * Where it adds the records it did not look up, by referenceId, a lookup of
   * their key naming a record the load has not matched so far: matched later,
   * from the catalog or by what a default fills, they can be looked up then.
   */
  unasked?: Set<string>;
  /** By referenceId, what the source held of a key the dataset holds otherwise. */
  asHeld?: ReadonlyMap<string, KeyAsHeld>;
}

/** Whether a field of a record holds no value. */
export function leftEmpty(value: unknown): boolean {
  return value === undefined || value === null || value === '';
}

/**
 * The target record each of `records` matches on every one of `keyFields`,
 * by referenceId; a record leaving a key field empty is not looked up, nor one
 * whose lookup names a record the load has not matched (`mapping`): it goes
 * in as written.
 *
 * Each value is written as the target's describe types its field: a lookup by
 * the id of the record it names, a date unquoted. Written as the dataset held
 * them, `AccountId = 'Account-000001'` and `Birthdate = '1980-03-01'`, the org
 * refused the reload's read.
 *
 * Each target record goes to one dataset record at most, and never to one
 * when `mapping` gives it to a record already: two records of the dataset
 * under one key — two accounts of the same name — take two records of the
 * target, the one an earlier load wrote for each first (`by.earlier`), then in
 * referenceId and Id order; those the target holds fewer of go in. Matched
 * on one, the second account was purged, both their contacts went under the
 * first, and the one kept was no longer named as the load's. Linked to that
 * one record before, those now go in: counted in `shared`, per object.
 *
 * A record whose key the dataset holds otherwise than its source did
 * (`by.asHeld`) is asked about under the source's value first: {@link lookupsOf}.
 *
 * @param described - The target's describe of the object; without it, or
 *   where it does not name a field, a value is written by its own type, and
 *   the read says what the target refuses. See {@link uncomparableKey}.
 */
export async function findByKeys(
  reads: KeyedLookupReads,
  described: TargetObjectDescribe | undefined,
  objectApiName: string,
  keyFields: readonly string[],
  records: readonly KeyedRecord[],
  mapping: ReadonlyMap<string, string>,
  by: KeyedLookupBy = {},
): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const asked of lookupsOf(records, by.asHeld)) {
    const matched = await findAsked(
      reads,
      described,
      objectApiName,
      keyFields,
      found.size > 0 ? asked.filter(({ referenceId }) => !found.has(referenceId)) : asked,
      found.size > 0 ? new Map([...mapping, ...found]) : mapping,
      by,
    );
    for (const [referenceId, realId] of matched) found.set(referenceId, realId);
  }
  return found;
}

/** One lookup of {@link findByKeys}: `records` under the values they hold. */
async function findAsked(
  reads: KeyedLookupReads,
  described: TargetObjectDescribe | undefined,
  objectApiName: string,
  keyFields: readonly string[],
  records: readonly KeyedRecord[],
  mapping: ReadonlyMap<string, string>,
  by: KeyedLookupBy,
): Promise<Map<string, string>> {
  const { earlier = new Map<string, string>(), shared, unasked } = by;
  const found = new Map<string, string>();
  const candidates = records.filter((r) => keyFields.every((f) => !leftEmpty(r.fields[f])));
  if (candidates.length === 0) return found;
  const types = keyFields.map((f) => described?.fields.find((d) => d.name === f)?.type);
  const keyed = candidates.flatMap((record) => {
    const literals = keyFields.map((f, i) => literalOf(types[i], record.fields[f], mapping));
    if (literals.every((l): l is string => l !== null)) return [{ record, literals }];
    unasked?.add(record.referenceId);
    return [];
  });
  const select =
    `SELECT ${['Id', ...keyFields].map(assertSoqlIdentifier).join(', ')} ` +
    `FROM ${assertSoqlIdentifier(objectApiName)} WHERE `;
  const taken = new Set([...mapping.values()].map((id) => id.slice(0, 15)));
  const rowsByTuple = new Map<string, string[]>();
  for (const where of wheresOf(
    select,
    keyed.map(
      ({ literals }) =>
        `(${keyFields.map((f, at) => `${assertSoqlIdentifier(f)} = ${literals[at]}`).join(' AND ')})`,
    ),
  )) {
    for (const row of await reads.query(`${select}${where}`)) {
      if (typeof row.Id !== 'string' || taken.has(row.Id.slice(0, 15))) continue;
      const tuple = tupleOf(
        keyFields.map((f) => row[f]),
        types,
      );
      rowsByTuple.set(tuple, [...(rowsByTuple.get(tuple) ?? []), row.Id]);
    }
  }
  const recordsByTuple = new Map<string, KeyedRecord[]>();
  for (const { record } of keyed) {
    const values = keyFields.map((f, i) =>
      types[i] === 'reference'
        ? (mapping.get(String(record.fields[f])) ?? record.fields[f])
        : record.fields[f],
    );
    const tuple = tupleOf(values, types);
    recordsByTuple.set(tuple, [...(recordsByTuple.get(tuple) ?? []), record]);
  }
  for (const [tuple, sharing] of recordsByTuple) {
    const rows = [...new Set(rowsByTuple.get(tuple) ?? [])].sort();
    const left = [...sharing].sort((a, b) => (a.referenceId < b.referenceId ? -1 : 1));
    // The record an earlier load wrote for a record of the dataset goes back to it.
    for (const record of [...left]) {
      const was = earlier.get(record.referenceId)?.slice(0, 15);
      const at = was === undefined ? -1 : rows.findIndex((id) => id.slice(0, 15) === was);
      if (at < 0) continue;
      found.set(record.referenceId, rows[at]);
      rows.splice(at, 1);
      left.splice(left.indexOf(record), 1);
    }
    const held = rows.length + sharing.length - left.length;
    left.forEach((record, i) => {
      if (i < rows.length) found.set(record.referenceId, rows[i]);
    });
    if (shared && held > 0 && held < sharing.length) {
      countShared(shared, objectApiName, sharing.length, sharing.length - held);
    }
  }
  return found;
}

/** Add `count` records sharing a key, `inserted` of them, to the object's entry in `shared`. */
function countShared(
  shared: KeysShared[],
  objectApiName: string,
  count: number,
  inserted: number,
): void {
  const entry = shared.find((s) => s.objectApiName === objectApiName);
  if (entry) {
    entry.count += count;
    entry.inserted += inserted;
  } else shared.push({ objectApiName, count, inserted });
}
