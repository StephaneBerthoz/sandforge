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
 * - Under `--upsert`, a personal External ID is written as read, and named
 *   before the run: the writer may match the target's records on it
 *   (`upsertKeysAsRead`).
 * - The detector, told which fields are keys, sets some aside (the words of
 *   their name alone, a name in another language, a French social security
 *   number). Forge names them all the same (`personalFieldsWithKeys`): copied
 *   as read, they went to the target unsaid.
 */

import { createHmac } from 'node:crypto';

import type { ForgeGraphNode } from '@sandforge/shared';

import type { ForgeProgressEvent } from './ForgeExecutor.js';
import type { BatchWriteResult } from './stages/BatchWriter.js';
import type { CleanedRecord } from './stages/RecordCleaner.js';

/** A field as a describe gives it, with whether it is a key. */
export interface KeyedField {
  name: string;
  type: string;
  externalId?: boolean;
  unique?: boolean;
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
 * A field as the detector is told of it: its name, its type, and whether it
 * is an External ID or unique.
 */
export function keyedFieldOf(field: {
  name: string;
  type?: string;
  externalId?: boolean;
  unique?: boolean;
}): KeyedField {
  return {
    name: field.name,
    type: field.type ?? '',
    ...(field.externalId === true ? { externalId: true } : {}),
    ...(field.unique === true ? { unique: true } : {}),
  };
}

/** A field of the source's describe, as much as an upsert key is chosen by. */
export interface UpsertCandidate {
  name: string;
  externalId?: boolean;
  createable?: boolean;
}

/**
 * Of the personal fields a run anonymizes on an object, those it writes as
 * read because it upserts: the External IDs the writer picks its key among
 * (`BatchWriter.pickUpsertField`), createable and written under their own
 * name — a renamed one is no key. None when the run does not upsert.
 *
 * @param selected - The personal fields the run anonymizes, by source name.
 * @param fields - The object's fields, as the source describes them.
 * @param rename - Source to target field names.
 */
export function upsertKeysAsRead(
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

/** A personal field a run writes as read under `--upsert`, by object. */
export interface PersonalUpsertKey {
  objectApiName: string;
  field: string;
}

/**
 * The personal External IDs a run that upserts writes as read, of each object
 * it writes: what it names before it writes. An object whose fields cannot be
 * read names none: its key, if any, is anonymized, and the writer then upserts
 * by no key it did not write as read (`BatchWriter.pickUpsertField`).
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
      return upsertKeysAsRead(anonymizeFields, fields, rename[objectApiName]).map((field) => ({
        objectApiName,
        field,
      }));
    }),
  );
  return keys.flat();
}

/**
 * The graph with the keys a run writes as read out of each node's fields to
 * anonymize: what the run says it anonymized (`anonymizedFields`), and what a
 * verification of its values compares, as the run writes them as read.
 */
export function graphWithoutUpsertKeys<G extends { nodes: readonly ForgeGraphNode[] }>(
  graph: G,
  keys: readonly PersonalUpsertKey[],
): G {
  if (keys.length === 0) return graph;
  const isKey = (object: string, name: string): boolean =>
    keys.some((key) => key.objectApiName === object && key.field === name);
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

/** Per object, the keys written as read: the `keysAsRead` of a summary. */
export function keysAsReadOf(keys: readonly PersonalUpsertKey[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const { objectApiName, field } of keys) {
    out[objectApiName] = [...(out[objectApiName] ?? []), field];
  }
  return out;
}

/** What a run that upserts says before it writes of the personal keys it writes as read. */
export function upsertKeysAsReadLines(
  keys: readonly PersonalUpsertKey[],
  target: string,
): string[] {
  if (keys.length === 0) return [];
  const one = keys.length === 1;
  return [
    `anonymize: ${keys.map((key) => `${key.objectApiName}.${key.field}`).join(', ')}: personal, ` +
      `written as read: --upsert matches the records of ${target} on ${one ? 'it' : 'them'}, ` +
      `and ${one ? 'it' : 'they'} would match nothing anonymized`,
  ];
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
 * Pseudonyms for the values of fields a target holds unique: derived from the
 * value read and the run's key, the same for the same value throughout the
 * run, and never the same for two values of one field — a draw that meets
 * another value's pseudonym is drawn again. Held to the field's length; under
 * `.invalid` in an email field. One per run.
 */
export class DistinctPseudonyms {
  /** Per object and field, the pseudonym each value was given. */
  private readonly given = new Map<string, Map<string, string | null>>();

  /** Per object and field, the pseudonyms given. */
  private readonly taken = new Map<string, Set<string>>();

  /** @param key - The key the pseudonyms are drawn with: the run's. */
  constructor(private readonly key: string) {}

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
    const given = this.given.get(scope) ?? new Map<string, string | null>();
    this.given.set(scope, given);
    const known = given.get(value);
    if (known !== undefined) return known;
    const taken = this.taken.get(scope) ?? new Set<string>();
    this.taken.set(scope, taken);
    const email = type?.toLowerCase() === 'email';
    const room =
      length !== undefined && length > 0
        ? length - (email ? UNDELIVERABLE_DOMAIN.length : 0)
        : PSEUDONYM_LENGTH;
    const size = Math.min(room, PSEUDONYM_LENGTH);
    let pseudonym: string | null = null;
    for (let draw = 0; size > 0 && draw < DRAWS && pseudonym === null; draw++) {
      const digest = createHmac('sha256', this.key)
        .update(`unique|${scope}|${draw}|${value}`)
        .digest();
      let drawn = '';
      for (let i = 0; i < size; i++) drawn += ALPHABET[digest[i] % ALPHABET.length];
      const written = email ? `${drawn}${UNDELIVERABLE_DOMAIN}` : drawn;
      if (!taken.has(written)) pseudonym = written;
    }
    if (pseudonym !== null) taken.add(pseudonym);
    given.set(value, pseudonym);
    return pseudonym;
  }
}

/**
 * `{ unique: true }` when the source or the target holds the field unique —
 * the target, under the name the field is written by, is the one that refuses
 * a value twice —, nothing otherwise: what the anonymizer is told of it.
 */
export function heldUnique(
  source: { unique?: boolean } | undefined,
  written: string,
  target?: ReadonlyArray<{ name: string; unique?: boolean }>,
): { unique?: true } {
  return source?.unique === true ||
    target?.some((field) => field.name === written && field.unique === true) === true
    ? { unique: true }
    : {};
}

/** What a simulation does with a row whose unique value the anonymization wrote and another row holds. */
export interface AnonymizedRepeat {
  /**
   * Whether the row meets another's value of `field` with a value the
   * anonymization wrote — not the value read —: then counted refused, as the
   * target refuses it, and never linked to the record of the row it repeats,
   * another person's. False for a value as read, which meets another as it
   * did without anonymization, and when there is no field.
   */
  refused(
    payload: Record<string, unknown>,
    built: Pick<CleanedRecord, 'cleaned'>,
    field: string | undefined,
  ): boolean;
  /** The step a simulation says of the rows it counted refused so, when there were any. */
  say(
    tell: (
      event: Pick<ForgeProgressEvent, 'objectName' | 'status' | 'progress' | 'message'>,
    ) => void,
  ): void;
}

/**
 * What a simulation does with a row whose unique value, as anonymized, meets
 * another: a dry run counted the second of two rows given `[REDACTED]` linked
 * to the first's record, as the writer links a row the target refuses as a
 * duplicate. That was two people merged into one record, said "linked".
 *
 * @param anonymized - The fields the run anonymized on the object, by source name.
 * @param objectApiName - The object.
 * @param rename - Source to target field names.
 * @param tally - Where the refusal is counted, with a sample.
 * @param summarize - What a sample says of the row.
 */
export function anonymizedRepeat(
  anonymized: ReadonlySet<string> | undefined,
  options: {
    objectApiName: string;
    rename?: Readonly<Record<string, string>>;
    tally: Pick<BatchWriteResult, 'failureCount' | 'errorSamples'>;
    summarize: (payload: Record<string, unknown>) => string;
  },
): AnonymizedRepeat {
  const written = new Set([...(anonymized ?? [])].map((name) => options.rename?.[name] ?? name));
  const under = new Map<string, number>();
  return {
    refused: (payload, built, field) => {
      if (field === undefined || !written.has(field)) return false;
      if (payload[field] === built.cleaned[field]) return false;
      under.set(field, (under.get(field) ?? 0) + 1);
      const { tally } = options;
      tally.failureCount++;
      if (tally.errorSamples.length < 3) {
        tally.errorSamples.push({
          recordSummary: options.summarize(payload),
          messages: [
            `DUPLICATE_VALUE: the value the anonymization wrote in ${field} repeats another ` +
              "row's, and the target holds the field unique",
          ],
        });
      }
      return true;
    },
    say: (tell) => {
      if (under.size === 0) return;
      const rows = [...under.values()].reduce((sum, n) => sum + n, 0);
      tell({
        objectName: options.objectApiName,
        status: 'running',
        progress: 0,
        message:
          `[dry-run] ${options.objectApiName}: ${rows} would be refused, the value the ` +
          `anonymization wrote in ${[...under.keys()].join(', ')} repeating another row's, ` +
          'which the target holds unique: none is linked to the record of the row it repeats, ' +
          'another person',
      });
    },
  };
}
