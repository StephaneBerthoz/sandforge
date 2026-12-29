/**
 * The records of the target a write matched on fields finds
 * (`SyncObjectConfig.matchKey`): the one place the run and its simulation ask,
 * so a dry run counts what the run then does.
 *
 * Between two orgs that share no ids, and a target with no External ID, an
 * upsert had nothing to find a record by: re-synced, a catalogue went in a
 * second time. The key is read from each row as the run writes it — mapped,
 * transformed, its lookups pointed at their copies, its prices settled — so a
 * price matched on its product, its price book and its currency compares the
 * target's ids. The target is read by the key's values, a few hundred at a
 * time, and the tuples compared here: text in any case, as the org compares
 * it, a lookup by its 18-character id, a number, a checkbox and a date by
 * value.
 *
 * A row the target holds once is found; none, not found; twice or more, or a
 * key another row of the write holds too, or a key field left empty, is
 * refused, with a code and a sentence that names the fields and counts, never
 * a value.
 */

import { sanitizeSoqlObjectName, type SyncSimulatedRefusal } from '@sandforge/shared';
import {
  assertSoqlIdentifier,
  sanitizeSoqlValue,
  soqlNumber,
} from '../../core/common/soqlValidator.js';
import { to18 } from '../../core/common/salesforceId.js';
import { MAX_STATEMENT_URI_CHARS, uriLength } from '../../core/common/wideRead.js';
import {
  keyForKind,
  keylessKindNote,
  keylessKindReason,
  kindWithoutField,
  type KeylessKind,
} from './accountKindKey.js';
import { keyBatches } from './SyncSimulation.js';
import type { MatchKeyField, MatchKeyKind } from './targetWriteFields.js';

/** The codes a row matched on fields is refused with. */
export type MatchKeyRefusalCode =
  | 'MATCH_KEY_AMBIGUOUS'
  | 'MATCH_KEY_REPEATED'
  | 'MATCH_KEY_EMPTY'
  | 'MATCH_KEY_NOT_FOUND'
  | 'MATCH_KEY_PARENT_NOT_FOUND';

/** What the read of its key found of one row. */
export type MatchKeyRowOutcome =
  | { found: string }
  | { notFound: true }
  | {
      refused: MatchKeyRefusalCode;
      message: string;
      /** The kind of account that holds no value of the key, when that is why it is empty. */
      keylessKind?: KeylessKind;
      /** Of a parent the target does not hold, the lookup that names it. */
      field?: string;
      /** Whether that lookup may name a record of the row's own object. */
      ofItself?: true;
    };

/** The rows of each outcome, counted. */
export interface MatchKeyCounts {
  found: number;
  notFound: number;
  ambiguous: number;
  repeated: number;
  empty: number;
  /** Those `refuseParentsNotHeld` refused; absent when none. */
  parentNotFound?: number;
}

/** What {@link resolveMatchKeys} answers. */
export interface MatchKeyResolution {
  /** One outcome per row, in their order. */
  rows: MatchKeyRowOutcome[];
  counts: MatchKeyCounts;
  /** The statements sent to the target: what the run's API budget counts. */
  requests: number;
  /** The rows not found whose parent the target could not be asked about; absent when none. */
  parentsNotAsked?: readonly ParentsNotAsked[];
}

/** The rows a lookup of whose key names a record the target would not be read for. */
export interface ParentsNotAsked {
  field: string;
  rows: number;
  /** What the target answered the read with, no id in it. */
  why: string;
}

/** Thrown when the run's cancel came between two reads of a key. */
export class MatchKeyReadCancelled extends Error {
  constructor(objectApiName: string) {
    super(`The run was cancelled while the target was read for the key of ${objectApiName}.`);
    this.name = 'MatchKeyReadCancelled';
  }
}

/** Most values of the fields beside the first in one statement: past it, those are compared here alone. */
const SIDE_VALUES = 200;
const SIDE_CHARACTERS = 4_000;

/** A record id, in either form: its first fifteen characters name it, in their case. */
const RECORD_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/** A date as SOQL takes it, bare. */
const DATE_LITERAL = /^\d{4}-\d{2}-\d{2}$/;

/** One value of a key field as compared, and as a statement writes it. */
interface KeyPart {
  compared: string;
  literal: string;
}

/**
 * A key field's value as compared and as a statement writes it, or `null`
 * when the row holds none that a record could be found by.
 *
 * Text is compared in any case, as the org compares it, and without the
 * spaces it may end in: two target records that differ by those alone are
 * then both found, and the row refused, rather than a second record created.
 */
export function keyPartOf(kind: MatchKeyKind, value: unknown): KeyPart | null {
  if (value === null || value === undefined) return null;
  switch (kind) {
    case 'text': {
      if (typeof value !== 'string' && typeof value !== 'number') return null;
      const text = String(value);
      const compared = text.trimEnd().toLowerCase();
      return compared === '' ? null : { compared, literal: `'${sanitizeSoqlValue(text)}'` };
    }
    case 'reference': {
      if (typeof value !== 'string' || !RECORD_ID.test(value)) return null;
      return { compared: to18(value.slice(0, 15)), literal: `'${value}'` };
    }
    case 'number': {
      const number = typeof value === 'number' ? value : Number(value);
      if (typeof value === 'boolean' || value === '' || !Number.isFinite(number)) return null;
      const literal = soqlNumber(typeof value === 'number' ? value : String(value));
      return literal === undefined ? null : { compared: String(number), literal };
    }
    case 'boolean': {
      const flag =
        value === true || value === 'true'
          ? true
          : value === false || value === 'false'
            ? false
            : null;
      return flag === null ? null : { compared: String(flag), literal: String(flag) };
    }
    case 'date':
      return typeof value === 'string' && DATE_LITERAL.test(value)
        ? { compared: value, literal: value }
        : null;
  }
}

/** A tuple of compared parts as one key. */
function tupleOf(parts: readonly KeyPart[]): string {
  return parts.map((part) => part.compared).join('\u0000');
}

/**
 * A key field as a statement names it, each of its names checked: a field of
 * the object, or a parent's one lookup away for an object matched and never
 * written (`matchedParents`).
 */
function keyColumn(name: string): string {
  return name.split('.').map(assertSoqlIdentifier).join('.');
}

/** `1 Product2 record`, `2 Product2 records`. */
function recordsOf(count: number, objectApiName: string): string {
  return `${count} ${objectApiName} record${count === 1 ? '' : 's'}`;
}

/**
 * Find, for each row about to be written to `objectApiName`, the record of
 * the target its key of `fields` names.
 *
 * The target is read `SELECT Id, <fields> FROM <object> WHERE <first> IN (…)
 * [AND <next> IN (…)]`: the first field is the one whose values differ the
 * most among the rows, in batches of at most two hundred values and four
 * thousand characters (`keyBatches`), every page read; the others narrow it
 * when their values fit as many, and the address of the statement holds them:
 * what is left out of it is compared here. A row whose key another row holds too is
 * refused before any read: which of them the record is cannot be told.
 *
 * @param query - The target's statement, every page of it.
 * @param cancelled - The run's cancel, asked before each read.
 * @throws {@link MatchKeyReadCancelled} when the cancel came; the error of a
 *   read the org refused, as the org said it.
 */
export async function resolveMatchKeys(input: {
  objectApiName: string;
  fields: readonly MatchKeyField[];
  rows: readonly Record<string, unknown>[];
  query: (soql: string) => Promise<readonly unknown[]>;
  cancelled?: () => boolean;
}): Promise<MatchKeyResolution> {
  const { objectApiName, fields, rows } = input;
  const names = fields.map((field) => field.name).join(', ');
  const counts: MatchKeyCounts = { found: 0, notFound: 0, ambiguous: 0, repeated: 0, empty: 0 };
  const outcomes: Array<MatchKeyRowOutcome | undefined> = rows.map(() => undefined);

  /** Each row's parts, or the position of the first field it holds no value of. */
  const parts: Array<KeyPart[] | undefined> = rows.map((row, at) => {
    const held: KeyPart[] = [];
    for (const field of fields) {
      const part = keyPartOf(field.kind, row[field.name]);
      if (part === null) {
        const kind = kindWithoutField(objectApiName, field.name, row);
        outcomes[at] = {
          refused: 'MATCH_KEY_EMPTY',
          message:
            `MATCH_KEY_EMPTY: ${field.name} is empty as the run writes it, so no ` +
            `${objectApiName} record of the target can be found by its key (${names}). Not written.` +
            (kind ? ` ${keylessKindReason(kind)}. ${keyForKind(kind)}` : ''),
          ...(kind ? { keylessKind: kind } : {}),
        };
        counts.empty++;
        return undefined;
      }
      held.push(part);
    }
    return held;
  });

  // A key two rows of the write hold: refused, every one of them.
  const byTuple = new Map<string, number[]>();
  parts.forEach((held, at) => {
    if (!held) return;
    const tuple = tupleOf(held);
    byTuple.set(tuple, [...(byTuple.get(tuple) ?? []), at]);
  });
  for (const positions of byTuple.values()) {
    if (positions.length < 2) continue;
    for (const at of positions) {
      outcomes[at] = {
        refused: 'MATCH_KEY_REPEATED',
        message:
          `MATCH_KEY_REPEATED: ${recordsOf(positions.length, objectApiName)} of the run hold the ` +
          `same key (${names}), so which one a target record stands for cannot be told. Not written.`,
      };
      counts.repeated++;
    }
  }
  const asked = [...byTuple.entries()].filter(([, positions]) => positions.length === 1);

  // The field whose values differ the most drives the read.
  let driver = 0;
  let most = -1;
  fields.forEach((_, index) => {
    const distinct = new Set(asked.map(([, [at]]) => parts[at]?.[index]?.literal)).size;
    if (distinct > most) {
      most = distinct;
      driver = index;
    }
  });

  const object = sanitizeSoqlObjectName(objectApiName);
  const columns = ['Id', ...fields.map((field) => keyColumn(field.name))].join(', ');
  /** The target records found, by tuple. */
  const held = new Map<string, string[]>();
  /** The rows of each value of the driving field, by its literal. */
  const byDriver = new Map<string, number[]>();
  for (const [, [at]] of asked) {
    const literal = parts[at]?.[driver]?.literal;
    if (literal !== undefined) byDriver.set(literal, [...(byDriver.get(literal) ?? []), at]);
  }
  let requests = 0;
  for (const batch of keyBatches([...byDriver.keys()])) {
    if (input.cancelled?.()) throw new MatchKeyReadCancelled(objectApiName);
    const atOf = batch.flatMap((literal) => byDriver.get(literal) ?? []);
    let statement =
      `SELECT ${columns} FROM ${object} WHERE ` + `${fields[driver].name} IN (${batch.join(', ')})`;
    fields.forEach((field, index) => {
      if (index === driver) return;
      const literals = [...new Set(atOf.map((at) => parts[at]?.[index]?.literal ?? ''))];
      const length = literals.reduce((sum, literal) => sum + literal.length + 2, 0);
      if (literals.length > SIDE_VALUES || length > SIDE_CHARACTERS) return;
      const narrowed = `${statement} AND ${field.name} IN (${literals.join(', ')})`;
      if (uriLength(narrowed) <= MAX_STATEMENT_URI_CHARS) statement = narrowed;
    });
    const answered = await input.query(statement);
    requests++;
    for (const raw of answered) {
      const record = raw as Record<string, unknown>;
      if (typeof record.Id !== 'string') continue;
      const recordParts = fields.map((field) => keyPartOf(field.kind, record[field.name]));
      if (recordParts.some((part) => part === null)) continue;
      const tuple = tupleOf(recordParts as KeyPart[]);
      const ids = held.get(tuple) ?? [];
      if (!ids.includes(record.Id)) held.set(tuple, [...ids, record.Id]);
    }
  }

  for (const [tuple, [at]] of asked) {
    const ids = held.get(tuple) ?? [];
    if (ids.length === 1) {
      outcomes[at] = { found: ids[0] };
      counts.found++;
    } else if (ids.length === 0) {
      outcomes[at] = { notFound: true };
      counts.notFound++;
    } else {
      outcomes[at] = {
        refused: 'MATCH_KEY_AMBIGUOUS',
        message:
          `MATCH_KEY_AMBIGUOUS: its key (${names}) finds ${recordsOf(ids.length, objectApiName)} ` +
          'in the target org, so none of them was written over. Not written.',
      };
      counts.ambiguous++;
    }
  }
  return {
    rows: outcomes.map((outcome) => outcome ?? { notFound: true }),
    counts,
    requests,
  };
}

/**
 * The sentence an update matched on fields is refused with for a row whose
 * key no target record holds: an update creates none.
 */
export function matchKeyNotFoundMessage(
  objectApiName: string,
  fields: readonly MatchKeyField[],
): string {
  return (
    `MATCH_KEY_NOT_FOUND: no ${objectApiName} record of the target holds its key ` +
    `(${fields.map((field) => field.name).join(', ')}), and an update creates none. Not written.`
  );
}

/**
 * The sentence every record of an object matched on fields is refused with
 * when no read of the target can find them: the describe was not read, or
 * the write has no statement over the target.
 */
export function matchKeyNotReadMessage(objectApiName: string, fields: readonly string[]): string {
  return (
    `${objectApiName} is matched on ${fields.join(', ')}, and the target org could not be read ` +
    'for its key: none of its records were sent.'
  );
}

/**
 * The sentence every record of an object matched on fields is refused with
 * when the org refused the read of its key — a field it cannot filter, a
 * read too long on an object too large —, in the org's words. An External ID
 * is advised only for a key that holds none.
 *
 * @param externalIds - The target's External ID fields of the object, in lower case.
 */
export function matchKeyRefusedReadMessage(
  objectApiName: string,
  fields: readonly MatchKeyField[],
  err: unknown,
  externalIds?: ReadonlySet<string>,
): string {
  const indexed = fields.find((field) => externalIds?.has(field.name.toLowerCase()));
  return (
    `${objectApiName} is matched on ${fields.map((field) => field.name).join(', ')}, and the ` +
    `target org refused the read of its key (${err instanceof Error ? err.message : String(err)}). ` +
    (indexed
      ? `${indexed.name} is an External ID field already: run it again once the org answers, or ` +
        'match it on another field.'
      : 'Match it on an External ID field, which the org indexes.') +
    ' None of its records were sent.'
  );
}

/** The rows refused for one cause: their code, and what tells it apart. */
interface RefusedForTheirKey {
  code: MatchKeyRefusalCode;
  keylessKind?: KeylessKind;
  field?: string;
  ofItself?: true;
  rows: number;
}

/**
 * Of the rows of a simulation matched on fields, those a run would refuse
 * for their key, and what the simulation says of them by code: what a dry
 * run names beside its counts, as the run names them.
 */
export function matchKeySimulatedRefusals(
  objectApiName: string,
  fields: readonly MatchKeyField[],
  rows: readonly MatchKeyRowOutcome[],
  operation: string,
): { refusedAt: Set<number>; notes: string[]; refusedFor: SyncSimulatedRefusal[] } {
  const names = fields.map((field) => field.name).join(', ');
  /**
   * The rows of each code, by the lookup it names when it names one, and the
   * accounts whose kind leaves the key empty apart: another key finds those.
   */
  const byCause = new Map<string, RefusedForTheirKey>();
  const refusedAt = new Set<number>();
  rows.forEach((row, at) => {
    const code =
      'refused' in row
        ? row.refused
        : 'notFound' in row && operation !== 'upsert'
          ? 'MATCH_KEY_NOT_FOUND'
          : undefined;
    if (code === undefined) return;
    refusedAt.add(at);
    const { keylessKind, field, ofItself }: Partial<RefusedForTheirKey> =
      'refused' in row ? row : {};
    const cause = `${code}:${keylessKind ?? field}`;
    const group = byCause.get(cause) ?? {
      code,
      ...(keylessKind ? { keylessKind } : {}),
      ...(field ? { field } : {}),
      ...(ofItself ? { ofItself } : {}),
      rows: 0,
    };
    group.rows++;
    byCause.set(cause, group);
  });
  const said: Record<MatchKeyRefusalCode, (n: number, field: string, ofItself?: true) => string> = {
    MATCH_KEY_AMBIGUOUS: (n) =>
      `${n} record(s) match more than one ${objectApiName} record of the target on their key ` +
      `(${names}): MATCH_KEY_AMBIGUOUS, the run writes over none of them.`,
    MATCH_KEY_REPEATED: (n) =>
      `${n} record(s) hold a key (${names}) another record of the run holds too: ` +
      'MATCH_KEY_REPEATED, the run writes none of them.',
    MATCH_KEY_EMPTY: (n) =>
      `${n} record(s) hold an empty field of their key (${names}) as the run writes them: ` +
      'MATCH_KEY_EMPTY, no record of the target can be found by it.',
    MATCH_KEY_NOT_FOUND: (n) =>
      `${n} record(s) hold a key (${names}) no ${objectApiName} record of the target holds: ` +
      'MATCH_KEY_NOT_FOUND, an update creates none.',
    MATCH_KEY_PARENT_NOT_FOUND: (n, field, ofItself) =>
      `${n} record(s) hold a key (${names}) whose ${field} names a record the target does not ` +
      'hold: MATCH_KEY_PARENT_NOT_FOUND, the run writes none of them, which each later run would ' +
      'create again. ' +
      (ofItself
        ? `Take ${field} out of the key, or match ${objectApiName} on an External ID field.`
        : `Copy the record ${field} names in the same run, or take ${field} out of the key.`),
  };
  const refusedFor = [...byCause.values()].map(({ code, keylessKind, field, ofItself, rows }) => ({
    code,
    rows,
    note: keylessKind
      ? keylessKindNote(keylessKind, rows, names)
      : said[code](rows, field ?? '', ofItself),
  }));
  return { refusedAt, notes: refusedFor.map(({ note }) => note), refusedFor };
}
