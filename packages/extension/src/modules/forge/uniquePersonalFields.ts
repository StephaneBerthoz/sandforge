/**
 * What a run does with a personal field that is a key: one the target holds
 * unique, or an External ID an upsert matches its records on.
 *
 * Forge wrote the same constant, `[REDACTED]`, in a personal identifier on
 * every row. In a field the target holds unique, it refuses each row after the
 * first as a duplicate and names the record that holds the value, and the
 * writer links the row to it: the people of the source became one record of
 * the target, with their children. An upsert chose its key among the values
 * already anonymized: a repeated constant inserted the page, a value drawn
 * with the run's own key matched nothing the next run wrote, and a single row
 * keyed by the constant wrote over the copy of another record.
 *
 * - A personal field the target holds unique gets a pseudonym of its own per
 *   value, derived from the value read, the same throughout the run and never
 *   the same for two values (`DistinctPseudonyms`); emptied when its method
 *   empties it, as an empty value repeats without a refusal.
 * - Under `--upsert`, the key of a page is chosen on its rows as read, before
 *   the anonymization, an External ID that is not personal first (`KeysAsRead`). A
 *   personal one goes as read on the rows it keys, and on those alone: every
 *   personal External ID went as read, the key or not, and on rows inserted
 *   for want of a key. Named before the run, and in its summary.
 * - A row the target refuses as a duplicate is linked to the record the
 *   refusal names only by a field the run writes as read
 *   (`refusedOnAValueWritten`): a pseudonym that meets a value the target
 *   holds names another person, even one that fell on the value read.
 * - The detector, told which fields are keys, sets some aside (the words of
 *   their name alone, a name in another language, a French social security
 *   number). Forge names them all the same (`personalFieldsWithKeys`): copied
 *   as read, they went to the target unsaid.
 */

import { createHmac } from 'node:crypto';

import {
  ALREADY_EXISTS_ERROR,
  type ForgeFieldsAnonymized,
  type ForgeGraphNode,
  type NumberRoom,
} from '@sandforge/shared';

import type { ForgeProgressEvent } from './ForgeExecutor.js';
import { uniqueCollisionGapOf, type FoundGap } from './stages/SimulationGaps.js';
import type { BatchWriteResult, TableUpsertKeys } from './stages/BatchWriter.js';
import type { CleanedRecord } from './stages/RecordCleaner.js';
import { keyShortAddressOf } from './stages/contactPointForms.js';
import {
  fictionalNumberNote,
  nameReplaced,
  numberKeptAsRead,
  type RowOfANumber,
} from './fictionalNumberLink.js';
import { isFictionalNumber } from './stages/ContactPointNeutralizer.js';
import {
  checkboxLabelOf,
  numberRoomOf,
  uniqueValueKey,
  type FieldBounds,
} from './describeBounds.js';
import { namedFields, waysOut, waysToWriteApart, type WaysOutFacts } from './refusalWaysOut.js';
import { namesTheField } from './uniqueRefusal.js';

/** A field as a describe gives it, with whether it is a key, and the digits it takes where it holds numbers. */
export interface KeyedField extends NumberRoom {
  name: string;
  type: string;
  externalId?: boolean;
  unique?: boolean;
  /** The compound it is a part of, by which the mode `everything` tells the part of an address. */
  compoundFieldName?: string;
  /** A checkbox's label, by which the mode `everything` tells one that is about a person. */
  label?: string;
  /** The most characters a text takes, by which the mode tells an Italian postal code. */
  length?: number;
}

/**
 * The personal fields of an object, keys included: those the detector names
 * once told which fields are keys, and the keys it names only when it is not
 * told, in the describe's order. An object with no key is asked once, and
 * gets what the detector names.
 *
 * @param detect - The detector, as discovery runs it (`personalFieldsByApiName`).
 */
export function personalFieldsWithKeys(
  detect: (fields: ReadonlyArray<KeyedField>) => string[],
  fields: ReadonlyArray<KeyedField>,
): string[] {
  const named = detect(fields);
  const keys = fields.filter((field) => field.externalId === true || field.unique === true);
  if (keys.length === 0) return named;
  const all = new Set([...named, ...detect(keys.map(({ name, type }) => ({ name, type })))]);
  return fields.filter((field) => all.has(field.name)).map((field) => field.name);
}

/**
 * What of a field's describe, besides its name and its type, says whether it
 * is personal: whether it is a key, which the detector is told of
 * ({@link personalFieldsWithKeys}), the compound it is a part of, the label
 * of a checkbox, the characters a text takes, and the digits a field of
 * numbers takes.
 */
export function personalFactsOf(
  field: {
    externalId?: boolean | null;
    unique?: boolean | null;
    compoundFieldName?: string | null;
    label?: string | null;
    length?: number | null;
  } & Parameters<typeof numberRoomOf>[0],
): Omit<KeyedField, 'name' | 'type'> {
  return {
    ...(field.externalId === true ? { externalId: true } : {}),
    ...(field.unique === true ? { unique: true } : {}),
    ...(field.compoundFieldName ? { compoundFieldName: field.compoundFieldName } : {}),
    ...checkboxLabelOf(field),
    ...(field.length ? { length: field.length } : {}),
    ...numberRoomOf(field),
  };
}

/** A field as the detector and the mode are told of it: its name, its type, {@link personalFactsOf}. */
export function keyedFieldOf(
  field: { name: string; type?: string } & Parameters<typeof personalFactsOf>[0],
): KeyedField {
  return { name: field.name, type: field.type ?? '', ...personalFactsOf(field) };
}

/** A field of the source's describe, as much as an upsert key is chosen by. */
export interface UpsertCandidate {
  name: string;
  type?: string;
  externalId?: boolean;
  createable?: boolean;
}

/** The describe types whose values are numbers. */
const NUMBER_TYPES: ReadonlySet<string> = new Set(['double', 'int', 'long', 'currency', 'percent']);

/** Whether a field holds numbers, as its describe types it. */
export function holdsNumbers(type: string | undefined): boolean {
  return type !== undefined && NUMBER_TYPES.has(type.toLowerCase());
}

/**
 * The External IDs an upsert may go by, in the order it tries them: the
 * personal ones after every other, a number after a text one, then by name.
 *
 * A number was no key for long, and an object of both went by its text one.
 * Tried by name alone, a number that comes first matched none of the records
 * the target holds under the text one, and the run created each a second time.
 */
export function upsertKeyNames(
  candidates: readonly Pick<UpsertCandidate, 'name' | 'type'>[],
  personal: ReadonlySet<string> = new Set(),
): string[] {
  const rank = ({ name, type }: Pick<UpsertCandidate, 'name' | 'type'>): number =>
    (personal.has(name) ? 2 : 0) + (holdsNumbers(type) ? 1 : 0);
  return [...candidates]
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
    .map(({ name }) => name);
}

/**
 * Of the personal fields a run anonymizes on an object, the External IDs the
 * writer may upsert by (`BatchWriter.pickUpsertField`): createable, and
 * written under their own name — a renamed one is no key. Each goes as read
 * on the rows an upsert matches by it, and on those alone (`KeysAsRead`).
 *
 * @param selected - The personal fields the run anonymizes, by source name.
 * @param fields - The object's fields, as the source describes them.
 * @param rename - Source to target field names.
 */
export function personalExternalIds(
  selected: readonly string[],
  fields: readonly UpsertCandidate[],
  rename: Readonly<Record<string, string>> = {},
): string[] {
  const keys = new Set(
    fields
      .filter(
        (f) => f.externalId === true && f.createable !== false && rename[f.name] === undefined,
      )
      .map((f) => f.name),
  );
  return selected.filter((name) => keys.has(name));
}

/** A personal External ID a run that upserts may write as read, by object. */
export interface PersonalUpsertKey {
  objectApiName: string;
  field: string;
}

/**
 * The personal External IDs a run that upserts may write as read, of each
 * object it writes: what it names before it writes. An object whose fields
 * cannot be read names none.
 *
 * @param graph - The graph the run executes, each node with its fields to anonymize.
 * @param fieldsOf - An object's fields, as the source describes them.
 * @param rename - Per object, source to target field names (`--map`).
 */
export async function personalUpsertKeysOf(
  graph: { readonly nodes: readonly ForgeGraphNode[] },
  fieldsOf: (objectApiName: string) => Promise<readonly UpsertCandidate[]>,
  rename: Readonly<Record<string, Readonly<Record<string, string>>>> = {},
): Promise<PersonalUpsertKey[]> {
  const nodes = graph.nodes.filter((node) => node.included && node.anonymizeFields.length > 0);
  const keys = await Promise.all(
    nodes.map(async ({ objectApiName, anonymizeFields }) => {
      const fields = await fieldsOf(objectApiName).catch(() => []);
      return personalExternalIds(anonymizeFields, fields, rename[objectApiName]).map((field) => ({
        objectApiName,
        field,
      }));
    }),
  );
  return keys.flat();
}

/**
 * The graph with the keys a run wrote as read out of each node's fields to
 * anonymize (`ExecutionSummary.keysAsRead`): what the run says it anonymized
 * (`anonymizedFields`), and what a verification of its values compares.
 */
export function graphWithoutUpsertKeys<G extends { nodes: readonly ForgeGraphNode[] }>(
  graph: G,
  keys: readonly ForgeFieldsAnonymized[] = [],
): G {
  if (keys.length === 0) return graph;
  const isKey = (object: string, name: string): boolean =>
    keys.some((key) => key.objectApiName === object && key.fields.includes(name));
  return {
    ...graph,
    nodes: graph.nodes.map((node) =>
      node.anonymizeFields.some((name) => isKey(node.objectApiName, name))
        ? {
            ...node,
            anonymizeFields: node.anonymizeFields.filter(
              (name) => !isKey(node.objectApiName, name),
            ),
          }
        : node,
    ),
  };
}

/** Per object, the keys a run wrote as read: the `keysAsRead` of its summary, when it wrote any. */
export function keysAsReadOf(keys: readonly ForgeFieldsAnonymized[] | undefined): {
  keysAsRead?: Record<string, string[]>;
} {
  if (keys === undefined || keys.length === 0) return {};
  return {
    keysAsRead: Object.fromEntries(
      keys.map(({ objectApiName, fields }) => [objectApiName, fields]),
    ),
  };
}

/**
 * What a run that upserts says before it writes of the personal External IDs
 * it may write as read: on the rows the upsert sends by one of them, new to
 * the target or not, no External ID that is not personal keying them, and on
 * no other row.
 */
export function upsertKeysAsReadLines(
  keys: readonly PersonalUpsertKey[],
  target: string,
): string[] {
  if (keys.length === 0) return [];
  return [
    `anonymize: ${keys.map((key) => `${key.objectApiName}.${key.field}`).join(', ')}: personal, ` +
      `${keys.length === 1 ? '' : 'each '}written as read on every row --upsert sends by it, ` +
      `those ${target} does not hold yet among them — when no External ID that is not personal ` +
      'keys them —, anonymized on the rest',
  ];
}

/** What a run's summary says of the personal keys it wrote as read (`ExecutionSummary.keysAsRead`). */
export function keysAsReadSummaryLines(
  keys: readonly ForgeFieldsAnonymized[] | undefined,
  dryRun = false,
): string[] {
  const named = (keys ?? []).flatMap(({ objectApiName, fields }) =>
    fields.map((field) => `${objectApiName}.${field}`),
  );
  if (named.length === 0) return [];
  return [
    `${dryRun ? 'would be written as read' : 'written as read'}: ${named.join(', ')} ` +
      `(personal: the key${named.length === 1 ? '' : 's'} the upsert ` +
      `${dryRun ? 'would match' : 'matched'} the target's records by)`,
  ];
}

/**
 * A row's value of an External ID as an upsert matches a record by it, as
 * text: a number as much as a text, which an org keeps a legacy id in as
 * often, 0 among them, which each call boxes for jsforce
 * (`withZeroKeysTaken`). Nothing for a value that is none — empty, or of
 * another kind.
 */
export function upsertKeyValue(value: unknown): string | undefined {
  if (typeof value === 'string') return value === '' ? undefined : value;
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : undefined;
}

/** Why a page of an upsert goes by no key: see {@link upsertKeyOfRows}. */
export type NoUpsertKey =
  | { key?: undefined; why: 'no-candidate' | 'none-unique' | 'none-unique-over-the-table' }
  | { key?: undefined; why: 'empty-or-repeated' | 'sent-before'; field: string };

/**
 * The key a page of an upsert is matched by, of `candidates` in the order
 * given: the first whose value every row holds, none of them twice. Of a node
 * written a page at a time (`table`), the first unique over every row the run
 * reads of it, as long as the page's rows each hold a value of it neither
 * another row of the page nor an earlier page sent; the page is inserted
 * otherwise. What the writer picks its key by, and what a run that
 * anonymizes picks it by before it anonymizes, on the rows as read.
 */
export function upsertKeyOfRows(
  candidates: readonly string[],
  rows: ReadonlyArray<Record<string, unknown>>,
  table?: Pick<TableUpsertKeys, 'unique' | 'sent'>,
): { key: string } | NoUpsertKey {
  if (table) {
    const key = candidates.find((name) => table.unique.has(name));
    if (key === undefined) {
      return { why: candidates.length > 0 ? 'none-unique-over-the-table' : 'no-candidate' };
    }
    const values = new Set<string>();
    for (const row of rows) {
      const value = upsertKeyValue(row[key]);
      if (value === undefined || values.has(value)) {
        return { why: 'empty-or-repeated', field: key };
      }
      if (table.sent.has(value)) return { why: 'sent-before', field: key };
      values.add(value);
    }
    return { key };
  }
  if (candidates.length === 0) return { why: 'no-candidate' };
  const key = candidates.find((name) => {
    const seen = new Set<string>();
    return rows.every((row) => {
      const value = upsertKeyValue(row[name]);
      if (value === undefined || seen.has(value)) return false;
      seen.add(value);
      return true;
    });
  });
  return key === undefined ? { why: 'none-unique' } : { key };
}

/** What one page of an object goes with under `--upsert`: see {@link KeysAsRead.page}. */
export interface UpsertOfThePage {
  /**
   * Of the personal fields the run anonymizes on the object, the key the page
   * is upserted by when it is one of them: written as read, on this page
   * alone, and noted so. Chosen on `rows` as read — before the anonymization
   * — as the writer chooses it, an External ID that is not personal first. None when
   * the page goes by a key that is not personal, or by none: every personal field is
   * then anonymized.
   *
   * @param personal - The personal fields the run anonymizes, by source name.
   * @param fields - The object's fields, as the source describes them.
   * @param rename - Source to target field names: a renamed field is no key.
   */
  keyAsRead(
    personal: readonly string[],
    rows: ReadonlyArray<Record<string, unknown>>,
    fields: readonly UpsertCandidate[],
    rename: Readonly<Record<string, string>>,
  ): string | undefined;
  /** What the writer is told: the personal key it upserts the page by, when one was chosen. */
  writes(): { upsertKey?: string };
  /**
   * The key the writer upserts the page by (`BatchWriter.pickUpsertField`):
   * of the External IDs the target lets the write set and the rows hold as
   * read, the first ({@link upsertKeyNames}) whose value each row holds once — the
   * personal key chosen, alone, when one was. None when the run does not
   * upsert, or no key holds: the page is inserted. What a simulation, which
   * sends nothing, tells the rows an upsert would write over by.
   *
   * @param rows - The rows as sent.
   * @param read - The rows as read and cleaned, index-aligned with `rows`.
   */
  writerKey(
    fields: readonly UpsertCandidate[],
    rows: ReadonlyArray<Record<string, unknown>>,
    read: ReadonlyArray<Pick<CleanedRecord, 'cleaned'>>,
  ): string | undefined;
}

/**
 * The personal keys a run that upserts writes as read, per object, and the
 * key each page goes by. One per run.
 *
 * Every personal External ID went as read under `--upsert`, the key or not:
 * one whose values repeated, or that came after another in the alphabet, was
 * no key, and the copies held the social security numbers of the source. The
 * key is chosen on the rows as read, before the anonymization, as the writer
 * chooses it, an External ID that is not personal first; a personal one is written as
 * read on the page it keys, and the writer is told to upsert by it.
 */
export class KeysAsRead {
  /** Per object, the personal keys written as read. */
  private readonly written = new Map<string, Set<string>>();

  /**
   * What one page of `objectApiName` goes with.
   *
   * @param options.upserts - Whether the run upserts: no key goes as read otherwise.
   * @param options.creatable - The fields the target lets the write set.
   * @param options.cut - The fields the run cuts to the target's length: none is a key.
   * @param options.table - Of a node read a page at a time, the keys judged on every row read.
   */
  page(
    objectApiName: string,
    options: {
      upserts: boolean;
      creatable: ReadonlySet<string>;
      cut?: ReadonlySet<string>;
      table?: Pick<TableUpsertKeys, 'unique' | 'sent'>;
    },
  ): UpsertOfThePage {
    let chosen: string | undefined;
    return {
      keyAsRead: (personal, rows, fields, rename) => {
        if (!options.upserts) return undefined;
        const mine = new Set(personal);
        const candidates = upsertKeyNames(
          fields.filter(
            (f) =>
              f.externalId === true &&
              f.createable !== false &&
              options.creatable.has(f.name) &&
              rename[f.name] === undefined &&
              options.cut?.has(f.name) !== true,
          ),
          mine,
        );
        const { key } = upsertKeyOfRows(candidates, rows, options.table);
        if (key === undefined || !mine.has(key)) return undefined;
        chosen = key;
        if (rows.length > 0) {
          const kept = this.written.get(objectApiName) ?? new Set<string>();
          this.written.set(objectApiName, kept.add(key));
        }
        return key;
      },
      writes: () => (chosen === undefined ? {} : { upsertKey: chosen }),
      writerKey: (fields, rows, read) => {
        if (!options.upserts) return undefined;
        const candidates = upsertKeyNames(
          fields.filter(
            (f) =>
              f.externalId === true &&
              options.creatable.has(f.name) &&
              (chosen === undefined || f.name === chosen) &&
              rows.every((row, i) => row[f.name] === read[i]?.cleaned[f.name]),
          ),
        );
        return upsertKeyOfRows(candidates, rows, options.table).key;
      },
    };
  }

  /** What the run's summary says of them: nothing when it wrote none as read. */
  report(): { keysAsRead?: ForgeFieldsAnonymized[] } {
    if (this.written.size === 0) return {};
    return {
      keysAsRead: [...this.written].map(([objectApiName, fields]) => ({
        objectApiName,
        fields: [...fields].sort(),
      })),
    };
  }
}

/** The longest pseudonym written in a unique field: 20 characters of 36, over 100 bits. */
const PSEUDONYM_LENGTH = 20;

/** What a pseudonym is written with: lower case, as a target that tells values apart by case or not compares them. */
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** The domain a pseudonym in an email field is put under: no mail is ever delivered there. */
const UNDELIVERABLE_DOMAIN = '@example.invalid';

/** How many draws a value is given before its field is left empty: the field is full. */
const DRAWS = 64;

/**
 * From how many characters a pseudonym is drawn once, and no value of its
 * field remembered: two of 36^16 (over 82 bits) meet among ten million values
 * with a chance under one in 10^11, and a meeting is a row the target refuses,
 * never one linked to another's record (`refusedOnAValueWritten`). Remembered,
 * each value cost its field some 130 bytes for the whole run.
 */
const DRAWN_ONCE_FROM = 16;

/**
 * The most values of one field whose pseudonyms a run remembers, when they
 * are shorter: what the values of a run past it are drawn against without
 * being remembered, two of them free to meet. A field of 15 characters or
 * fewer holding over a million values in one run is rare; a map of more than
 * 2^24 entries throws.
 */
const REMEMBERED = 1 << 20;

/**
 * Pseudonyms for the values of fields a target holds unique: derived from the
 * value read and the run's key, the same for the same value throughout the
 * run, and never the same for two values of one field — a draw that meets
 * another value's pseudonym is drawn again —, nor the value it replaces,
 * whatever its case. Held to the field's length; under `.invalid` in an email
 * field. One per run.
 *
 * A short pseudonym meets another often — some seven pairs among 5 000 values
 * at four characters — and its field's values are remembered, up to
 * {@link REMEMBERED} of them; a
 * pseudonym of {@link DRAWN_ONCE_FROM} characters or more is drawn once, its
 * field's values never remembered.
 */
export class DistinctPseudonyms {
  /** Per object and field, the pseudonym each value was given. */
  private readonly given = new Map<string, Map<string, string | null>>();

  /** Per object and field, the pseudonyms given. */
  private readonly taken = new Map<string, Set<string>>();

  /**
   * @param key - The key the pseudonyms are drawn with: the run's.
   * @param most - The most values of one field remembered.
   */
  constructor(
    private readonly key: string,
    private readonly most = REMEMBERED,
  ) {}

  /**
   * The pseudonym of `value` in the field. Null when no form of one fits the
   * field, or every draw meets another value's: an empty value repeats
   * without a refusal.
   *
   * @param length - The most characters the field takes, when the describe says.
   * @param type - The field's Salesforce type: an email field takes an address.
   */
  of(
    objectApiName: string,
    field: string,
    value: string,
    length?: number,
    type?: string,
  ): string | null {
    const scope = `${objectApiName}.${field}`;
    const email = type?.toLowerCase() === 'email';
    const room =
      length !== undefined && length > 0
        ? length - (email ? UNDELIVERABLE_DOMAIN.length : 0)
        : PSEUDONYM_LENGTH;
    const size = Math.min(room, PSEUDONYM_LENGTH);
    if (size <= 0) return null;
    const draw = (n: number): string => {
      const digest = createHmac('sha256', this.key)
        .update(`unique|${scope}|${n}|${value}`)
        .digest();
      let drawn = '';
      for (let i = 0; i < size; i++) drawn += ALPHABET[digest[i] % ALPHABET.length];
      return email ? `${drawn}${UNDELIVERABLE_DOMAIN}` : drawn;
    };
    // A draw that falls on the value read leaves it in the target: drawn
    // again. One of 36 does on a field of one character.
    const replaces = (drawn: string): boolean => drawn.toLowerCase() === value.toLowerCase();
    if (size >= DRAWN_ONCE_FROM) {
      const once = draw(0);
      return replaces(once) ? draw(1) : once;
    }
    const given = this.given.get(scope) ?? new Map<string, string | null>();
    this.given.set(scope, given);
    const known = given.get(value);
    if (known !== undefined) return known;
    const taken = this.taken.get(scope) ?? new Set<string>();
    this.taken.set(scope, taken);
    let pseudonym: string | null = null;
    for (let n = 0; n < DRAWS && pseudonym === null; n++) {
      const written = draw(n);
      if (!taken.has(written) && !replaces(written)) pseudonym = written;
    }
    if (given.size < this.most) {
      if (pseudonym !== null) taken.add(pseudonym);
      given.set(value, pseudonym);
    }
    return pseudonym;
  }

  /** How many values of the field the run remembers the pseudonym of. */
  remembered(objectApiName: string, field: string): number {
    return this.given.get(`${objectApiName}.${field}`)?.size ?? 0;
  }
}

/**
 * What the anonymizer is told of a field besides its name, its type and its
 * length: that the source or the target holds it unique — the target, under
 * the name the field is written by, is the one that refuses a value twice —,
 * that the target may not leave it empty, by its word or, where it is not
 * read, by the source's, the compound it is a part of, and the digits it takes
 * where it holds numbers.
 *
 * @param shown - The target's fields for a parent from outside the scope,
 *   read for what it requires alone.
 */
export function writtenFieldFacts(
  source:
    | ({ unique?: boolean; nillable?: boolean; compoundFieldName?: string } & Parameters<
        typeof numberRoomOf
      >[0])
    | undefined,
  written: string,
  target?: ReadonlyArray<{ name: string; unique?: boolean; nillable?: boolean }>,
  shown: ReadonlyArray<{ name: string; nillable?: boolean }> | undefined = target,
): { unique?: true; required?: true; compoundFieldName?: string } & NumberRoom {
  const inTarget = target?.find((field) => field.name === written);
  const unique = source?.unique === true || inTarget?.unique === true;
  return {
    ...(unique ? { unique: true } : {}),
    ...((shown?.find((field) => field.name === written) ?? source)?.nillable === false
      ? { required: true }
      : {}),
    ...(source?.compoundFieldName ? { compoundFieldName: source.compoundFieldName } : {}),
    ...(source ? numberRoomOf(source) : {}),
  };
}

/** What a simulation does with a row whose unique value the run wrote and another row holds. */
export interface AnonymizedRepeat {
  /**
   * Whether the row meets the value of `field` a row before it holds, or a
   * record the target holds, on a field the run writes itself — anonymized,
   * cut, or drawn by the contact point stage (`CleanedRecord.contactPointsDrawn`) —:
   * then counted refused, as the writer leaves it
   * (`refusedOnAValueWritten`), never linked to the record that holds it.
   * So is one that went, as read, with a number kept for fiction in a field
   * the run anonymizes, when it writes another name on the row than the one
   * read (`fictionalNumberLink.ts`). False for a field written as read, which meets another as it did without
   * anonymization, and when there is no field.
   *
   * @param written - The fields the run writes itself on the node
   *   (`writtenByTheRun`), whatever value they hold; without them, a field
   *   whose value is not the one read.
   */
  refused(
    payload: Record<string, unknown>,
    built: Pick<CleanedRecord, 'cleaned' | 'contactPointsDrawn'>,
    field: string | undefined,
    written?: ReadonlySet<string>,
  ): boolean;
  /** The step a simulation says of the rows it counted refused so, when there were any. */
  say(
    tell: (
      event: Pick<ForgeProgressEvent, 'objectName' | 'status' | 'progress' | 'message'>,
    ) => void,
  ): void;
}

/**
 * What a simulation does with a row whose unique value, as the run wrote it,
 * meets another's: a dry run counted the second of two rows given
 * `[REDACTED]` linked to the first's record, as the writer linked a row the
 * target refused as a duplicate: two people merged into one record, said
 * "linked". The writer links no such row now, and the dry run counts it
 * refused, as the run leaves it.
 *
 * @param objectApiName - The object.
 * @param tally - Where the refusal is counted, with a sample.
 * @param summarize - What a sample says of the row.
 * @param waysOut - What tells the ways out a sample names, as the run's own does.
 */
export function anonymizedRepeat(options: {
  objectApiName: string;
  tally: Pick<BatchWriteResult, 'failureCount' | 'errorSamples'>;
  summarize: (payload: Record<string, unknown>) => string;
  waysOut?: Omit<WaysOutFacts, 'byRule' | 'drawn'>;
}): AnonymizedRepeat {
  const under = new Map<string, number>();
  /** Of them, the contact points the run drew, the field not anonymized. */
  const drew = new Map<string, number>();
  /** The numbers kept for fiction written as read, on the rows whose name the run replaces. */
  const asRead = new Map<string, number>();
  return {
    refused: (payload, built, field, written) => {
      if (field === undefined) return false;
      const drawn = built.contactPointsDrawn?.includes(field) === true && !written?.has(field);
      if (!drawn && !writtenItself(field, payload[field], built.cleaned, written)) return false;
      const row = { payload, read: built.cleaned };
      const kept = numberKeptAsRead(field, row, built.contactPointsDrawn);
      if (kept && !nameReplaced(row)) return false;
      const counted = kept ? asRead : drawn ? drew : under;
      counted.set(field, (counted.get(field) ?? 0) + 1);
      const { tally } = options;
      tally.failureCount++;
      if (tally.errorSamples.length < 3) {
        tally.errorSamples.push({
          recordSummary: options.summarize(payload),
          messages: kept
            ? [
                `DUPLICATE_VALUE: the phone number kept for fiction in ${field}, written as read, ` +
                  'meets one the target would hold, and the target holds the field unique',
                `${fictionalNumberNote([field], 'replaced')} ` +
                  waysToWriteApart(options.objectApiName, [field], {
                    byRule: false,
                    nameReplaced: true,
                    ...options.waysOut,
                  }),
              ]
            : drawn
              ? [
                  `DUPLICATE_VALUE: the contact point the run drew in ${field} meets one the ` +
                    'target would hold, and the target holds the field unique',
                  notLinkedNote(field, 'contact-point'),
                ]
              : [
                  `DUPLICATE_VALUE: the value the run wrote in ${field}, anonymized or cut, meets ` +
                    'one the target would hold, and the target holds the field unique',
                  notLinkedNote(field),
                ],
        });
      }
      return true;
    },
    say: (tell) => {
      const line = (
        counted: ReadonlyMap<string, number>,
        what: (fields: string) => string,
        why = 'a row is linked to the record holding its value only by a field written as read',
      ) => {
        if (counted.size === 0) return;
        const rows = [...counted.values()].reduce((sum, n) => sum + n, 0);
        tell({
          objectName: options.objectApiName,
          status: 'running',
          progress: 0,
          message:
            `[dry-run] ${options.objectApiName}: ${rows} would be refused, ` +
            `${what([...counted.keys()].join(', '))}, meeting one the target would hold in a ` +
            `field it keeps unique: ${why}`,
        });
      };
      line(under, (fields) => `the value the run wrote in ${fields}, anonymized or cut`);
      line(drew, (fields) => `the contact point the run drew in ${fields}`);
      line(
        asRead,
        (fields) => `the phone number kept for fiction in ${fields}, written as read`,
        'the run replaces the names, so nothing tells whether the record holding it is the same ' +
          'person’s',
      );
    },
  };
}

/**
 * What a row the target refused on a field the run writes itself, and the
 * writer did not link, says of it: true whatever the value, a pseudonym that
 * fell on the value read, or a text the cut left whole, included.
 */
export function notLinkedNote(
  field: string,
  wrote: 'anonymized' | 'contact-point' = 'anonymized',
): string {
  const what =
    wrote === 'contact-point'
      ? `${field} holds a contact point the run replaced with one of its own, which reaches no one`
      : `${field} is a field the run anonymizes or cuts`;
  return (
    `Not linked to the record the target names: ${what}, and a row is linked only by a field ` +
    'written as read, whatever value the run wrote in it.'
  );
}

/** What the contact point stage writes after an address read, the address itself untouched. */
const UNREACHABLE_SUFFIXES: readonly string[] = ['.invalid', '.test'];

/**
 * The fields of a row whose value the contact point stage drew itself, from
 * the row before it and after it: a fictional number, a short address under
 * `example.invalid`, a number or an address within a text — or removed, no
 * form of it fitting the field or no fictional number left. A refusal as a
 * duplicate on one of them names, by chance, the record a run before gave the
 * same draw: run by default, without anonymization, a clone linked a parent
 * by the fictional number of a text key to the account of another person.
 *
 * An address given `.invalid` or `.test` after it, as read before the suffix,
 * is not one: the suffix is the same for every address and leaves two
 * addresses two, so the record the target holds under it is the copy of the
 * same address, which a second clone links its parent to.
 */
export function contactPointsDrawn(
  before: Readonly<Record<string, unknown>>,
  after: Readonly<Record<string, unknown>>,
): Set<string> {
  const drawn = new Set<string>();
  for (const [field, read] of Object.entries(before)) {
    // Removed: no form of it that reaches no one fits the field, or the run's
    // fictional numbers are all taken. The row goes without it.
    if (typeof read === 'string' && read !== '' && isEmpty(after[field])) drawn.add(field);
  }
  for (const [field, value] of Object.entries(after)) {
    const read = before[field];
    if (typeof value !== 'string' || value === read) continue;
    const asRead =
      typeof read === 'string' &&
      (UNREACHABLE_SUFFIXES.some((suffix) => value === `${read.trim()}${suffix}`) ||
        value === keyShortAddressOf(read));
    if (!asRead) drawn.add(field);
  }
  return drawn;
}

/**
 * The gap of the rows that hold, in a field the target holds unique, a value
 * it holds already (`uniqueCollisionGapOf`). Of a field the run writes itself
 * (`written`), without its word that a real run links each row to the record
 * the target holds: the writer leaves such a row refused, never linked, and
 * the simulation counts it so. Said linked beside a count of refused rows, a
 * dry run's gap printed "a real run links each row to the record the target
 * holds" of rows it had just counted refused.
 *
 * Such a gap will refuse rows, and the run does not go on through it unasked:
 * blocking, with no decision of its own, as every gap whose rows the target
 * refuses. A warning the run went on through by default (`ignore`) said of
 * rows it lost, and their children with them, that nothing changed. A field
 * the target lets a record leave empty may be left out, which saves the rows:
 * offered, never chosen for the user.
 *
 * A fictional number the source held already is written as read, in a field
 * the run anonymizes too: the writer links its row only to a record of the
 * same name (`fictionalNumberLink.ts`), which the gap says. Where the run
 * replaces the name, it will refuse the row, but for one an earlier run copied
 * with its name as read: said for that (`nameReplaced`), and not as a value
 * the run wrote.
 *
 * @param target - The target's field, or its name alone, which offers no
 *   leaving it out.
 */
export function collisionGapOf(
  objectApiName: string,
  target: string | ({ name: string; nillable?: boolean } & Pick<FieldBounds, 'caseSensitive'>),
  found: { rows: number; colliding: number } & Partial<RowsHeld>,
  written?: ReadonlySet<string>,
): FoundGap {
  const field = typeof target === 'string' ? target : target.name;
  const optional = typeof target !== 'string' && target.nillable === true;
  const gap = uniqueCollisionGapOf(objectApiName, field, found.rows, found.colliding, optional);
  const drew =
    written?.has(field) !== true &&
    found.held !== undefined &&
    drawnWhereHeld(typeof target === 'string' ? { name: target } : target, {
      held: found.held,
      payloads: found.payloads ?? [],
      built: found.built,
    });
  const rows = rowsHolding(typeof target === 'string' ? { name: target } : target, found);
  const kept =
    rows.length > 0 && rows.every(({ row, drawn }) => numberKeptAsRead(field, row, drawn));
  const replaced =
    kept && written?.has(field) === true && rows.some(({ row }) => nameReplaced(row));
  if ((written?.has(field) !== true && !drew) || (kept && !replaced)) {
    const numberRead = rows.some(({ row }) => isFictionalNumber(String(row.payload[field])));
    return numberRead ? { ...gap, detail: { ...gap.detail, linkedIfSameName: true } } : gap;
  }
  return {
    kind: gap.kind,
    severity: 'blocking',
    objectApiName,
    field,
    rows: found.rows,
    detail: {
      colliding: found.colliding,
      ...(replaced ? { nameReplaced: true } : { notLinked: true }),
      ...(drew ? { contactPointDrawn: true } : {}),
    },
    decisions: gap.decisions,
  };
}

/** The rows of a collision, and the values of its field the target holds. */
export interface RowsHeld {
  /** The values the target holds, keyed as `uniqueValueKey` keys them. */
  held: ReadonlySet<string>;
  /** The rows as sent. */
  payloads: readonly Readonly<Record<string, unknown>>[];
  /** The rows as built, index-aligned with `payloads`. */
  built?: readonly (CleanedRecord | undefined)[];
}

/** The rows of a collision that hold a value of `field` the target holds, each as read too, with what it drew. */
function rowsHolding(
  field: Pick<FieldBounds, 'caseSensitive'> & { name: string },
  { held, payloads = [], built = [] }: Partial<RowsHeld>,
): Array<{ row: RowOfANumber; drawn?: readonly string[] }> {
  return payloads.flatMap((payload, index) => {
    const value = payload[field.name];
    if (typeof value !== 'string' || !held?.has(uniqueValueKey(field, value))) return [];
    const { cleaned = {}, contactPointsDrawn: drawn } = built[index] ?? {};
    return [{ row: { payload, read: cleaned }, ...(drawn ? { drawn } : {}) }];
  });
}

/**
 * Whether a row holding a value of `field` the target holds drew it: a number
 * the contact point stage gave the row, which the writer refuses as it
 * refuses a pseudonym, never linked (`anonymizedRepeat`). Left out of the
 * gap, a dry run said in Review that each row would be linked, and in its
 * samples that the same rows would be refused.
 */
export function drawnWhereHeld(
  field: Pick<FieldBounds, 'caseSensitive'> & { name: string },
  { held, payloads, built = [] }: RowsHeld,
): boolean {
  return payloads.some((payload, index) => {
    const value = payload[field.name];
    return (
      typeof value === 'string' &&
      held.has(uniqueValueKey(field, value)) &&
      built[index]?.contactPointsDrawn?.includes(field.name) === true
    );
  });
}

/**
 * Whether the run wrote the value of `field` itself: a field of `written`,
 * whatever it holds, or, outside it or without it, one whose value is not the
 * one read.
 */
function writtenItself(
  field: string,
  value: unknown,
  read: Readonly<Record<string, unknown>>,
  written: ReadonlySet<string> | undefined,
): boolean {
  return written?.has(field) === true || value !== read[field];
}

/**
 * The fields of one page of `objectApiName` whose value the run writes
 * itself, under the names its rows go under (`WriteNodeInput.writtenByTheRun`):
 * those a method anonymizes, the personal key the page is upserted by aside —
 * written as read, the one field such a row is linked by —, and those the
 * user has the run cut. Not the short texts of the mode `everything`, which
 * change only where personal data is found, and none of which is a key of
 * the target (`ForgeRunAnonymization.shortTextsOf`).
 *
 * A pseudonym of a field of one character fell on the value read: taken for
 * a value written as read, the row the target refused on it was linked to
 * the copy of another person.
 *
 * @param run - What the run anonymized, by source names (`AnonymizedAsWritten`),
 *   and its field maps and decisions.
 * @param page - The upsert of the page (`KeysAsRead.page`).
 */
export function writtenByTheRun(
  run: {
    readonly anonymizedAsWritten: { fieldsOf(objectApiName: string): ReadonlySet<string> };
    readonly config: {
      readonly fieldMappings: Readonly<Record<string, Readonly<Record<string, string>>>>;
      readonly decisions: { truncatedFieldsOf(objectApiName: string): ReadonlySet<string> };
    };
  },
  objectApiName: string,
  page: Pick<UpsertOfThePage, 'writes'>,
): ReadonlySet<string> {
  const { config } = run;
  const key = page.writes().upsertKey;
  const rename = config.fieldMappings[objectApiName] ?? {};
  const written = new Set(config.decisions.truncatedFieldsOf(objectApiName));
  for (const name of run.anonymizedAsWritten.fieldsOf(objectApiName)) {
    if (name !== key) written.add(rename[name] ?? name);
  }
  return written;
}

/**
 * The field of a row whose value the target refused as a duplicate and the
 * run did not write as read — anonymized, or cut —, when its refusal names
 * one: by the fields it lists, or by the API name its message quotes.
 * Undefined when it names none such, and the row is linked as before.
 *
 * A field the run writes itself (`written`) is one whatever it holds: a
 * pseudonym that fell on the value read linked the row to the copy of
 * another person. Outside it, or without it, a value not the one read.
 *
 * The writer linked every row refused `DUPLICATE_VALUE` to the record the
 * refusal names. A pseudonym that met a value the target held — a run before
 * this one drew it with another key, or a short field holds few — linked one
 * person to another's record, children and all: 22 of 150 rows of a field of
 * two characters, on a second run. A value the run wrote names no one.
 *
 * @param errors - The row's errors, as the writers format them.
 * @param payload - The row as sent.
 * @param read - The row as read and cleaned, before the anonymization.
 * @param written - The fields the run writes itself on the node (`writtenByTheRun`).
 */
export function refusedOnAValueWritten(
  errors: readonly string[],
  payload: Readonly<Record<string, unknown>>,
  read: Readonly<Record<string, unknown>> | undefined,
  written?: ReadonlySet<string>,
): string | undefined {
  if (read === undefined) return undefined;
  const refusals = errors.filter((error) => error.includes(ALREADY_EXISTS_ERROR));
  if (refusals.length === 0) return undefined;
  return Object.keys(payload).find((field) => {
    const value = payload[field];
    if (typeof value !== 'string' && typeof value !== 'number') return false;
    if (value === '' || !writtenItself(field, value, read, written)) return false;
    return namesTheField(refusals, field);
  });
}

/**
 * The fields of a row whose value the run wrote itself — anonymized, cut or
 * drawn (`written`), or not the value read —, or left empty where it read
 * one — emptied, or no longer sent —, when the target refused it as
 * a duplicate without naming any field it was sent with: a duplicate rule,
 * which names the record it matched in a part the run reads, and the fields
 * it matched on in one it does not read (`fieldDiffs`), or a unique index
 * whose message names a field the row did not hold, or `<unknown>`. The
 * record named may hold one of those values by chance: another person's.
 * Undefined when the refusal names a field the row was sent with — read by
 * {@link refusedOnAValueWritten} —, or when the run wrote none: the row was
 * sent as read, and the record named is its copy.
 *
 * A blocking rule matched a parent whose personal number the run had
 * redacted on every row to the account of another person a clone before had
 * redacted the same, and the child went under it.
 *
 * @param errors - The row's errors, as the writers format them: duplicates.
 * @param payload - The row as last sent.
 * @param read - The row as read and cleaned, before the run wrote its values.
 * @param written - The fields the run writes itself, whatever value they hold.
 */
export function writtenUnderAnUnnamedRefusal(
  errors: readonly string[],
  payload: Readonly<Record<string, unknown>>,
  read: Readonly<Record<string, unknown>>,
  written?: ReadonlySet<string>,
): string[] | undefined {
  if (errors.length === 0) return undefined;
  const unique = errors.filter((error) => error.includes(ALREADY_EXISTS_ERROR));
  const named =
    unique.length === errors.length &&
    Object.keys(payload).some((field) => namesTheField(unique, field));
  if (named) return undefined;
  const fields = new Set([...Object.keys(read), ...Object.keys(payload)]);
  const mine = [...fields].filter((field) => {
    const value = payload[field];
    // Emptied by the run, or no longer sent — a method that empties it, a
    // field the row went again without —: a rule that matches blank fields
    // finds the record of another person who holds none.
    if (isEmpty(value)) return !isEmpty(read[field]);
    return writtenItself(field, value, read, written);
  });
  return mine.length > 0 ? mine : undefined;
}

/** Whether a row holds no value in a field: absent, null or an empty text. */
function isEmpty(value: unknown): boolean {
  return value === undefined || value === null || value === '';
}

/**
 * What a row the target refused as a duplicate without naming a field of it,
 * and the writer did not link, says of it: the fields the run wrote itself,
 * and the ways to have it linked or written that work (`waysOut`). By default
 * the run draws a number for every phone: refused, a parent a rule matched
 * by its name said nothing of what would link it.
 */
export function unnamedRefusalNote(
  objectApiName: string,
  fields: readonly string[],
  facts: WaysOutFacts,
): string {
  return (
    'Not linked to the record the target names: the refusal names no field the row was sent ' +
    `with, and the run wrote ${namedFields(fields)} itself, a value of its own or none, which ` +
    'that record may hold by chance; a row is linked only by a field written as read. ' +
    waysOut(objectApiName, fields, facts)
  );
}
