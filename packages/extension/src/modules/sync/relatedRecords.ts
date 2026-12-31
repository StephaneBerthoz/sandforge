/**
 * The records a run reads of an object it reads for the related ones alone
 * (`SyncObjectConfig.relatedOnly`), SFDMU's `master: false`: the contacts of
 * the accounts a filter chose, not every contact of the org.
 *
 * Found as SFDMU finds them. Down first: the records whose lookups name one
 * the run already reads, then those whose lookups name these. Then up: the
 * records those found name, and the ones these name. Never down again from a
 * record found on the way up, which one shared parent would turn into the
 * whole org. Each stays within the filter of its own object.
 *
 * Once found, the run reads those records in place of the object: its count,
 * its reads and its files ask for them by their ids ({@link narrowedReads}).
 */

import type { SyncConfig, SyncObjectConfig, SyncRelatedOutcome } from '@sandforge/shared';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { idLists } from '../dataops/RecordRemoval.js';
import { sourceReadWhere } from './SyncDelta.js';
import {
  IDS_PER_STATEMENT,
  idKey,
  lookupsStatement,
  namedIn,
  sourceLookupsOf,
  type SourceLookup,
  type SourceRowsFn,
} from './sourceLookups.js';
import type { SyncOrchestratorDeps } from './SyncOrchestrator.js';
import { higherBoundReadsMore } from './syncReadCap.js';
import type { WriteLookup } from './syncWriteOrder.js';
import type { TargetWriteFields } from './targetWriteFields.js';

/**
 * Objects whose records are named by most of an org's, an owner by all of
 * them: SFDMU follows no lookup at them, and neither does this.
 */
const NAMED_BY_ALL: ReadonlySet<string> = new Set(['user', 'group', 'recordtype', 'dandbcompany']);

/** What finds the related records of a run. */
export interface RelatedRecordsInput {
  config: Pick<SyncConfig, 'objects' | 'matched'>;
  /** The lookups each write carries, by the target's names; none for a delete. */
  lookups: ReadonlyMap<string, readonly WriteLookup[]>;
  /** The rows of a statement over the source; without it nothing can be told related. */
  readSource?: SourceRowsFn | undefined;
  describeSource?:
    | ((objectApiName: string) => Promise<{ fields: ReadonlyArray<{ name: string }> }>)
    | undefined;
  describeTarget?: ((objectApiName: string) => Promise<TargetWriteFields>) | undefined;
  /** The most records of one object the run reads. */
  bound?: number | undefined;
  cancelled?: () => boolean;
}

/** The related records found, by object. */
export interface RelatedRecords {
  /** The ids to read in place of the object, of each object a lookup ties to another. */
  ids: ReadonlyMap<string, readonly string[]>;
  outcomes: SyncRelatedOutcome[];
  /** The objects looked through: what tells which records the source deleted were related. */
  searched: readonly SearchedObject[];
  /** Whether a higher bound would find more of those a bound left out (`higherBoundReadsMore`). */
  raisable: boolean;
}

/**
 * An object the search went through, and what it found of it, each record by
 * the first fifteen characters of its id: what a record the source deleted
 * is held against (`RelatedDeletions`).
 */
export interface SearchedObject {
  name: string;
  where?: string | undefined;
  /** Read for its related records alone. */
  related: boolean;
  /** Its lookups at the objects of the run, by the source's names. */
  lookups: readonly SourceLookup[];
  /** Its records whose own records are related: none of those found on the way up. */
  above: ReadonlySet<string>;
  /** The ids records found name that were not among those found already. */
  named: ReadonlySet<string>;
  /** How many of its records were found. */
  records: number;
  /** Set when a bound left some of them unread, its own read's or that of one they hang from. */
  cut: boolean;
  /** Whether the source keeps its deleted records: a business hours, a profile keeps none. */
  keepsDeleted: boolean;
}

/** An object of the run, as the search goes through it. */
interface Node {
  config: Pick<SyncObjectConfig, 'objectApiName' | 'where' | 'orderBy' | 'fieldMappings'>;
  name: string;
  related: boolean;
  written: boolean;
  /** One no lookup is followed at ({@link NAMED_BY_ALL}). */
  byAll: boolean;
  /** Its lookups at the objects of the run, by the source's names. */
  lookups: SourceLookup[];
  /** Its records found so far, by the first fifteen characters of their ids. */
  found: Map<string, { id: string; row: Record<string, unknown> }>;
  /** The ids already asked for, found within its filter or not. */
  asked: Set<string>;
  cut: boolean;
  keepsDeleted: boolean;
}

/** Whether a configuration reads an object for its related records alone. */
export const readsRelatedOnly = (config: Pick<SyncConfig, 'objects'>): boolean =>
  config.objects.some(({ relatedOnly }) => relatedOnly === true);

/** Whether a lookup may name a record of the object. */
export const names = (lookup: SourceLookup, { name }: { name: string }): boolean =>
  lookup.referenceTo.some((object) => object.toLowerCase() === name.toLowerCase());

/** The objects of the run the search goes through, each with its lookups at the others. */
async function nodesOf(input: RelatedRecordsInput): Promise<Node[]> {
  const { config, lookups, describeSource, describeTarget } = input;
  const nodes: Node[] = [
    ...config.objects.map((object) => ({ object, written: true })),
    ...(config.matched ?? []).map((object) => ({
      object: { ...object, fieldMappings: object.fieldMappings ?? [] },
      written: false,
    })),
  ].map(({ object, written }) => ({
    config: object,
    name: object.objectApiName,
    related: object.relatedOnly === true,
    written,
    byAll: NAMED_BY_ALL.has(object.objectApiName.toLowerCase()),
    lookups: [],
    found: new Map(),
    asked: new Set(),
    cut: false,
    keepsDeleted: true,
  }));
  const deletes = new Set(
    config.objects.flatMap((o) => (o.operation === 'delete' ? [o.objectApiName] : [])),
  );
  for (const node of nodes) {
    // A delete carries no lookup, and an object only matched is not written:
    // the target's describe names theirs.
    const own: readonly WriteLookup[] =
      node.written && !deletes.has(node.name)
        ? (lookups.get(node.name) ?? [])
        : ((await describeTarget?.(node.name))?.fields ?? []).flatMap((field) =>
            (field.referenceTo ?? []).length > 0
              ? [{ field: field.name, referenceTo: field.referenceTo ?? [] }]
              : [],
          );
    const carried = own.filter(({ field, referenceTo }) =>
      nodes.some((other) => names({ field, referenceTo }, other)),
    );
    if (node.byAll && carried.length === 0) continue;
    const held = (await describeSource?.(node.name))?.fields;
    node.keepsDeleted = held?.some(({ name }) => name === 'IsDeleted') ?? true;
    if (carried.length > 0) node.lookups = sourceLookupsOf(node.config, carried, held);
  }
  return nodes;
}

/** Whether a lookup of either names the other. */
const tied = (a: Node, b: Node): boolean =>
  a !== b &&
  (a.lookups.some((lookup) => names(lookup, b)) || b.lookups.some((lookup) => names(lookup, a)));

/**
 * Find the related records of a run: see the module's comment.
 *
 * @throws {Error} When a read failed, naming the object: a run that cannot
 *   tell which records are related reads none and writes nothing.
 */
export async function relatedRecordsOf(input: RelatedRecordsInput): Promise<RelatedRecords> {
  const { readSource, bound = Number.POSITIVE_INFINITY, cancelled } = input;
  const failed = (name: string, why: unknown): Error =>
    new Error(
      `The ${name} records related to those of the other objects could not be read from the ` +
        `source (${why instanceof Error ? why.message : String(why)}), so nothing was written.`,
    );
  let at = input.config.objects.find((o) => o.relatedOnly)?.objectApiName ?? '';
  try {
    if (!readSource) throw new Error('the run was given no way to read it');
    const nodes = await nodesOf(input);
    const asking = nodes.filter((node) => node.related && node.written);
    // One only matched is searched as a step from one record to another.
    const related = nodes.filter(
      (node) =>
        node.related && !node.byAll && (node.written || asking.some((other) => tied(node, other))),
    );

    /** Keep `rows` of a node, and answer those not seen before. */
    const keep = (
      node: Node,
      rows: ReadonlyArray<Record<string, unknown>>,
    ): Array<Record<string, unknown>> => {
      const fresh = rows.filter((row) => {
        if (typeof row.Id !== 'string' || node.found.has(idKey(row.Id))) return false;
        if (node.found.size >= bound) {
          node.cut = true;
          return false;
        }
        node.found.set(idKey(row.Id), { id: row.Id, row });
        return true;
      });
      if (rows.length >= bound) node.cut = true;
      return fresh;
    };
    /** The records of a node whose `field` holds one of `ids`, within its own filter. */
    const readBy = async (
      node: Node,
      field: string,
      ids: readonly string[],
    ): Promise<Array<Record<string, unknown>>> => {
      const fresh: Array<Record<string, unknown>> = [];
      at = node.name;
      const own = sourceReadWhere(node.config.where, undefined);
      const select = ['Id', ...node.lookups.map((lookup) => assertSoqlIdentifier(lookup.field))];
      for (const list of idLists(ids, IDS_PER_STATEMENT)) {
        if (cancelled?.() || node.cut) break;
        const rows = await readSource(
          `SELECT ${select.join(', ')} FROM ${assertSoqlIdentifier(node.name)} WHERE ` +
            `${assertSoqlIdentifier(field)} IN (${list})${own ? ` AND (${own})` : ''}`,
        );
        for (const row of keep(node, rows)) fresh.push(row);
      }
      return fresh;
    };

    // The records the run reads all the same, of the objects tied to one read
    // for its related records: their ids and their lookups alone.
    let fresh = new Map<Node, Array<Record<string, unknown>>>();
    const seeds: Node[] = [];
    /** Those a bound left records of unread, and those whose records hang from one of these. */
    const cutShort = new Set<Node>();
    for (const node of nodes) {
      if (node.related || node.byAll || !related.some((other) => tied(node, other))) continue;
      at = node.name;
      fresh.set(node, keep(node, await readSource(lookupsStatement(node.config, node.lookups))));
      seeds.push(node);
      if (node.cut) cutShort.add(node);
      node.cut = false;
    }

    // Down: what names a record found, until nothing new does.
    while (fresh.size > 0 && !cancelled?.()) {
      const next = new Map<Node, Array<Record<string, unknown>>>();
      for (const child of related) {
        for (const lookup of child.lookups) {
          const ids = [...fresh].flatMap(([parent, rows]) =>
            parent !== child && names(lookup, parent) ? rows.map((row) => String(row.Id)) : [],
          );
          if (ids.length === 0) continue;
          const rows = await readBy(child, lookup.field, ids);
          if (rows.length > 0) next.set(child, [...(next.get(child) ?? []), ...rows]);
        }
      }
      fresh = next;
    }

    const above = new Map(nodes.map((node) => [node, new Set(node.found.keys())]));

    // Up: what a record found names, itself included, until nothing new is named.
    fresh = new Map(nodes.map((node) => [node, [...node.found.values()].map(({ row }) => row)]));
    while (fresh.size > 0 && !cancelled?.()) {
      const next = new Map<Node, Array<Record<string, unknown>>>();
      for (const parent of related) {
        const named = new Map<string, string>();
        for (const [child, rows] of fresh) namedIn(rows, child.lookups, parent.name, named);
        const ids = [...named].flatMap(([key, id]) => {
          if (parent.found.has(key) || parent.asked.has(key)) return [];
          parent.asked.add(key);
          return [id];
        });
        if (ids.length === 0) continue;
        const rows = await readBy(parent, 'Id', ids);
        if (rows.length > 0) next.set(parent, rows);
      }
      fresh = next;
    }

    // Of an account past the bound of its read, neither the contacts nor
    // their cases were found.
    for (const node of related) if (node.cut) cutShort.add(node);
    for (let grown = true; grown;) {
      grown = false;
      for (const node of related) {
        if (cutShort.has(node) || ![...cutShort].some((other) => tied(node, other))) continue;
        cutShort.add(node);
        grown = true;
      }
    }

    const ids = new Map<string, readonly string[]>();
    const outcomes: SyncRelatedOutcome[] = [];
    for (const node of asking) {
      const unrelated = !nodes.some((other) => tied(node, other));
      if (!unrelated)
        ids.set(
          node.name,
          [...node.found.values()].map(({ id }) => id),
        );
      outcomes.push({
        objectApiName: node.name,
        records: node.found.size,
        ...(cutShort.has(node) ? { cut: true as const } : {}),
        ...(unrelated ? { unrelated: true as const } : {}),
      });
    }
    const searched = [...seeds, ...related].map((node) => ({
      name: node.name,
      where: node.config.where,
      related: node.related,
      lookups: node.lookups,
      above: above.get(node) ?? new Set<string>(),
      named: node.asked,
      records: node.found.size,
      cut: cutShort.has(node),
      keepsDeleted: node.keepsDeleted,
    }));
    return { ids, outcomes, searched, raisable: higherBoundReadsMore(bound, bound) };
  } catch (err: unknown) {
    throw failed(at, err);
  }
}

/** The reads of the source a run makes of an object. */
type SourceReads = Pick<
  SyncOrchestratorDeps,
  'querySource' | 'countSource' | 'countPersonAccounts' | 'readSourceIds' | 'files'
>;

/**
 * `reads`, asking of an object read for its related records those alone, by
 * their ids: its other reads, and those of every other object, go as they are.
 */
export function narrowedReads(related: RelatedRecords, reads: SourceReads): SourceReads {
  const { querySource, countSource, countPersonAccounts, readSourceIds, files } = reads;
  const idsOf = (object: SyncObjectConfig) => related.ids.get(object.objectApiName);
  const whereOf = (object: SyncObjectConfig) =>
    related.searched.find(({ name }) => name === object.objectApiName)?.where;
  return {
    querySource: async (orgId, object, read) => {
      const ids = idsOf(object);
      if (!ids) return querySource(orgId, object, read);
      const rows: Record<string, unknown>[] = [];
      for (const among of idLists(ids, IDS_PER_STATEMENT)) {
        for (const row of await querySource(orgId, object, { ...read, among })) rows.push(row);
      }
      // Some were left out of the ids themselves: told as a read cut short is.
      const cut = related.outcomes.some((o) => o.cut && o.objectApiName === object.objectApiName);
      if (cut) read?.onBoundReached?.(related.raisable);
      return rows;
    },
    ...(countSource
      ? {
          countSource: async (orgId, object, read) => {
            const ids = idsOf(object);
            if (!ids) return countSource(orgId, object, read);
            if (!read?.narrowed) return ids.length;
            // Some of them: which, only the source tells.
            let rows = 0;
            for (const among of idLists(ids, IDS_PER_STATEMENT)) {
              rows += await countSource(orgId, object, { ...read, among });
            }
            return rows;
          },
        }
      : {}),
    ...(countPersonAccounts
      ? {
          countPersonAccounts: async (object, read) => {
            const ids = idsOf(object);
            if (!ids) return countPersonAccounts(object, read);
            let persons = 0;
            for (const among of idLists(ids, IDS_PER_STATEMENT)) {
              persons += await countPersonAccounts(object, { ...read, among });
            }
            return persons;
          },
        }
      : {}),
    ...(readSourceIds
      ? {
          readSourceIds: async (object) => {
            const ids = idsOf(object);
            if (!ids || object.where === whereOf(object))
              return [...(ids ?? (await readSourceIds(object)))];
            // Within a narrower filter than its own: those of person accounts alone.
            const among = new Set(ids.map(idKey));
            return (await readSourceIds(object)).filter((id) => among.has(idKey(id)));
          },
        }
      : {}),
    ...(files
      ? {
          files: {
            ...files,
            sourceIds: async (object, changedSince) => [
              ...(idsOf(object) ?? (await files.sourceIds(object, changedSince))),
            ],
          },
        }
      : {}),
  };
}
