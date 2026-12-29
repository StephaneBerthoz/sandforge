/**
 * The records a run finds in the target and never writes
 * (`SyncConfig.matched`): SFDMU's `Readonly` objects, a region or a user the
 * records copied hang from, already in both orgs under ids of their own.
 *
 * Left out of a configuration, such an object left the lookups at its records
 * holding the source's ids: refused by the target, and the records written
 * without them. Before its first write a run reads which of its records the
 * other objects' lookups name, reads the key of those alone in the source,
 * and finds each in the target by it (`resolveMatchKeys`). The pairs join
 * those earlier runs kept, over them, so that a lookup names the target's
 * record; none is written, and none is kept for a later run, which asks again.
 *
 * A record the target holds none of, or several, is left to the lookup as
 * read: the target then takes or refuses it, as it does of any other.
 */

import type {
  FieldMapping,
  SyncMatchedObject,
  SyncMatchedOutcome,
  SyncObjectConfig,
} from '@sandforge/shared';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { idLists } from '../dataops/RecordRemoval.js';
import { MOVES_ITS_SOURCE } from './FieldMapping.js';
import type { SyncLinkPair } from './SyncIdMap.js';
import {
  IDS_PER_STATEMENT,
  idKey,
  lookupsStatement,
  namedIn,
  sourceLookupsOf,
  type SourceRowsFn,
} from './sourceLookups.js';
import { sourceReadWhere } from './SyncDelta.js';
import { MatchKeyReadCancelled, keyPartOf, resolveMatchKeys } from './syncMatchKeys.js';
import type { WriteLookup } from './syncWriteOrder.js';
import { matchKeyKindOf, type MatchKeyField, type TargetWriteFields } from './targetWriteFields.js';

/** What finds the records of the objects a run never writes. */
export interface MatchedParentsInput {
  matched: readonly SyncMatchedObject[];
  /** The objects the run writes, in any order. */
  objects: readonly SyncObjectConfig[];
  /** The lookups each write carries, by the target's names. */
  lookups: ReadonlyMap<string, readonly WriteLookup[]>;
  /** Of an object the run reads by the ids of its related records, those (`relatedRecordsOf`). */
  among?: ReadonlyMap<string, readonly string[]> | undefined;
  /** The rows of a statement over the source; without it nothing can be matched. */
  readSource?: SourceRowsFn | undefined;
  /** The rows of a statement over the target, every page of it. */
  query?: ((soql: string) => Promise<readonly unknown[]>) | undefined;
  describeSource?:
    | ((objectApiName: string) => Promise<{ fields: ReadonlyArray<{ name: string }> }>)
    | undefined;
  describeTarget?: ((objectApiName: string) => Promise<TargetWriteFields>) | undefined;
  /** The rules of a matched object, run on its key as the run changes a row's. */
  transform: (record: Record<string, unknown>, object: SyncObjectConfig) => Record<string, unknown>;
  cancelled?: () => boolean;
}

/** What it found: the pairs its lookups go by, and the counts, per object. */
export interface MatchedParents {
  pairs: ReadonlyMap<string, readonly SyncLinkPair[]>;
  outcomes: SyncMatchedOutcome[];
}

/** A field of a key: a field of the object, or one of a parent one lookup away. */
interface KeyColumn {
  /** The target's name, as {@link resolveMatchKeys} reads it off a flat record. */
  field: MatchKeyField;
  /** What the source is asked for it. */
  source: string;
}

/** The value `path` names in a record as the org answers it, a parent's field nested in it. */
function valueAt(record: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((held, step) => {
    if (typeof held !== 'object' || held === null) return undefined;
    const name = Object.keys(held).find((key) => key.toLowerCase() === step.toLowerCase());
    return name === undefined ? undefined : (held as Record<string, unknown>)[name];
  }, record);
}

/** The lookup a relationship goes by: `Region__c` for `Region__r`, `AccountId` for `Account`. */
const lookupOf = (relationship: string): string =>
  /__r$/i.test(relationship) ? relationship.replace(/__r$/i, '__c') : `${relationship}Id`;

/**
 * The columns of an object's key, each with its kind in the target. A key is
 * read and never written here: a formula, or the `Name` of a contact, which no
 * one may set, finds a record as well as another field.
 *
 * @throws {Error} For a field the target does not hold, or cannot find a
 *   record by, named with what to change.
 */
async function keyColumnsOf(
  object: SyncMatchedObject,
  describe: (objectApiName: string) => Promise<TargetWriteFields>,
): Promise<KeyColumn[]> {
  const target = await describe(object.objectApiName);
  const refuse = (field: string, cause: string): Error =>
    new Error(
      `${object.objectApiName} is matched on ${field}, which is ${cause}. Match it on another ` +
        "field: its externalId in an SFDMU export, or its matchKey under the configuration's " +
        'matched objects.',
    );
  const kindIn = (
    fields: TargetWriteFields,
    name: string,
  ): MatchKeyField | { cause: string } | undefined => {
    const field = fields.fields?.find((one) => one.name.toLowerCase() === name.toLowerCase());
    if (!field) return undefined;
    if (fields.filterable && !fields.filterable.has(field.name)) {
      return { cause: 'not filterable, so no read can find a record by it' };
    }
    const kind = matchKeyKindOf({ ...field, calculated: undefined });
    return 'cause' in kind ? kind : { name: field.name, kind: kind.kind };
  };
  const columns: KeyColumn[] = [];
  for (const asked of object.matchKey) {
    const [relationship, parentField] = asked.split('.');
    if (parentField === undefined) {
      const found = kindIn(target, asked);
      if (!found) throw refuse(asked, 'not in the target org');
      if ('cause' in found) throw refuse(asked, found.cause);
      columns.push({ field: found, source: sourceNameOf(asked, object.fieldMappings ?? []) });
      continue;
    }
    const lookup = target.fields?.find(
      (one) => one.name.toLowerCase() === lookupOf(relationship).toLowerCase(),
    );
    let found: ReturnType<typeof kindIn>;
    for (const parent of lookup?.referenceTo ?? []) {
      found = kindIn(await describe(parent), parentField);
      if (found && !('cause' in found)) break;
    }
    if (!found) throw refuse(asked, 'not in the target org');
    if ('cause' in found) throw refuse(asked, found.cause);
    columns.push({ field: { name: asked, kind: found.kind }, source: asked });
  }
  return columns;
}

/** The field of the source whose value a mapping takes to `field`, or the same one. */
function sourceNameOf(field: string, mappings: readonly FieldMapping[]): string {
  return (
    mappings.find(
      (one) =>
        MOVES_ITS_SOURCE.has(one.type) && one.targetField.toLowerCase() === field.toLowerCase(),
    )?.sourceField ?? field
  );
}

/** A path of a statement: each of its names checked where it becomes query text. */
const columnPath = (path: string): string => path.split('.').map(assertSoqlIdentifier).join('.');

/** The records of `object` the other objects' lookups name, each with its key, by the target's names. */
async function namedRows(
  object: SyncMatchedObject,
  columns: readonly KeyColumn[],
  ids: readonly string[],
  readSource: SourceRowsFn,
  { transform, cancelled }: Pick<MatchedParentsInput, 'transform' | 'cancelled'>,
): Promise<Array<{ id: string; key: Record<string, unknown> }>> {
  const named: Array<{ id: string; key: Record<string, unknown> }> = [];
  const select = ['Id', ...new Set(columns.map(({ source }) => columnPath(source)))].join(', ');
  const asWritten: SyncObjectConfig = {
    objectApiName: object.objectApiName,
    operation: 'update',
    fieldMappings: [],
    transformRules: object.transformRules ?? [],
    excludedFields: [],
    addOnFields: [],
    batchSize: IDS_PER_STATEMENT,
    insertOrder: 0,
  };
  for (const list of idLists(ids, IDS_PER_STATEMENT)) {
    if (cancelled?.()) break;
    const rows = await readSource(
      `SELECT ${select} FROM ${assertSoqlIdentifier(object.objectApiName)} ` +
        `WHERE ${sourceReadWhere(object.where, undefined, list)}`,
    );
    for (const row of rows) {
      if (typeof row.Id !== 'string') continue;
      const key = Object.fromEntries(
        columns.map(({ field, source }) => [field.name, valueAt(row, source)]),
      );
      named.push({ id: row.Id, key: transform(key, asWritten) });
    }
  }
  return named;
}

/**
 * Find in the target the records of the objects a run never writes: see the
 * module's comment. Nothing is read for a run that has none, nor of one no
 * lookup of the others names, its key included.
 *
 * Two records of the source that hold the same key find the same record of
 * the target: none is written over, so neither is refused for the other.
 *
 * @throws {Error} When a read failed, naming the object: a run that cannot
 *   tell which record a lookup goes by writes nothing.
 */
export async function matchParents(input: MatchedParentsInput): Promise<MatchedParents> {
  const { objects, lookups, readSource, query, describeTarget, cancelled } = input;
  const pairs = new Map<string, SyncLinkPair[]>();
  const outcomes: SyncMatchedOutcome[] = [];
  if (input.matched.length === 0) return { pairs, outcomes };
  const failed = (objectApiName: string, why: unknown): Error =>
    new Error(
      `The ${objectApiName} records this configuration matches and never writes could not be ` +
        `matched in the target (${why instanceof Error ? why.message : String(why)}), so ` +
        'nothing was written.',
    );
  if (!readSource || !query || !describeTarget) {
    throw failed(input.matched[0].objectApiName, 'the run was given no way to read both orgs');
  }

  const naming = (parent: string) =>
    objects.filter((object) =>
      (lookups.get(object.objectApiName) ?? []).some(({ referenceTo }) =>
        referenceTo.some((name) => name.toLowerCase() === parent.toLowerCase()),
      ),
    );
  /** The lookups' ids of each object, read once however many parents they name. */
  const read = new Map<string, Awaited<ReturnType<typeof lookupsRead>>>();
  const lookupsRead = async (object: SyncObjectConfig) => {
    const described = await input.describeSource?.(object.objectApiName);
    const parents = new Set(input.matched.map((one) => one.objectApiName.toLowerCase()));
    const carried = sourceLookupsOf(
      object,
      (lookups.get(object.objectApiName) ?? []).filter(({ referenceTo }) =>
        referenceTo.some((name) => parents.has(name.toLowerCase())),
      ),
      described?.fields,
    );
    const rows: Array<Record<string, unknown>> = [];
    if (carried.length === 0) return { rows, carried };
    const ids = input.among?.get(object.objectApiName);
    for (const list of ids ? idLists(ids, IDS_PER_STATEMENT) : [undefined]) {
      for (const row of await readSource(lookupsStatement(object, carried, list))) rows.push(row);
    }
    return { rows, carried };
  };

  for (const object of input.matched) {
    const name = object.objectApiName;
    try {
      const ids = new Map<string, string>();
      for (const child of naming(name)) {
        if (cancelled?.()) return { pairs, outcomes };
        const held = read.get(child.objectApiName) ?? (await lookupsRead(child));
        read.set(child.objectApiName, held);
        namedIn(held.rows, held.carried, name, ids);
      }
      // Named by no lookup, the object is of no use to the run, and a key no
      // record could be found by is no reason to refuse it.
      if (ids.size === 0) {
        pairs.set(name, []);
        outcomes.push({
          objectApiName: name,
          matchKey: [...object.matchKey],
          named: 0,
          found: 0,
          notFound: 0,
          ambiguous: 0,
          empty: 0,
        });
        continue;
      }
      const columns = await keyColumnsOf(object, describeTarget);
      const named = await namedRows(object, columns, [...ids.values()], readSource, input);

      // One row a key: records of the source that share theirs find the same one.
      const byKey = new Map<string, { key: Record<string, unknown>; ids: string[] }>();
      let empty = 0;
      for (const { id, key } of named) {
        const parts = columns.map(({ field }) => keyPartOf(field.kind, key[field.name])?.compared);
        if (parts.some((part) => part === undefined)) {
          empty++;
          continue;
        }
        const tuple = JSON.stringify(parts);
        const held = byKey.get(tuple);
        if (held) held.ids.push(id);
        else byKey.set(tuple, { key, ids: [id] });
      }
      const asked = [...byKey.values()];
      const { rows } = await resolveMatchKeys({
        objectApiName: name,
        fields: columns.map(({ field }) => field),
        rows: asked.map(({ key }) => key),
        query: async (soql) =>
          (await query(soql)).map((record) => ({
            ...(record as Record<string, unknown>),
            ...Object.fromEntries(
              columns
                .filter(({ field }) => field.name.includes('.'))
                .map(({ field }) => [field.name, valueAt(record, field.name)]),
            ),
          })),
        ...(cancelled ? { cancelled } : {}),
      });
      const outcome: SyncMatchedOutcome = {
        objectApiName: name,
        matchKey: columns.map(({ field }) => field.name),
        named: named.length,
        found: 0,
        notFound: 0,
        ambiguous: 0,
        empty,
      };
      const found: SyncLinkPair[] = [];
      rows.forEach((row, at) => {
        const sources = asked[at].ids;
        if ('found' in row) {
          outcome.found += sources.length;
          for (const id of sources) found.push([id, row.found]);
        } else if ('notFound' in row) outcome.notFound += sources.length;
        else outcome.ambiguous += sources.length;
      });
      pairs.set(name, found);
      outcomes.push(outcome);
    } catch (err: unknown) {
      if (err instanceof MatchKeyReadCancelled) return { pairs, outcomes };
      throw failed(name, err);
    }
  }
  return { pairs, outcomes };
}

/** The pairs earlier runs kept, with those found of the matched objects over them. */
export function linksWithMatched(
  earlier: ReadonlyMap<string, string> | undefined,
  { pairs }: Pick<MatchedParents, 'pairs'>,
): ReadonlyMap<string, string> | undefined {
  const found = [...pairs.values()].flat();
  if (found.length === 0) return earlier;
  const links = new Map(earlier ?? []);
  for (const [source, target] of found) links.set(idKey(source), target);
  return links;
}
