/**
 * What the records of the source name through their lookups, read alone: the
 * id of each record and the ids its lookups hold, not the fields a run copies.
 *
 * A run learns which records another object's lookups point at before it
 * reads an object whole: which of them the target holds already
 * (`matchedParents`), and which belong to the records it copies.
 */

import type { SyncObjectConfig } from '@sandforge/shared';
import { assertSoqlIdentifier, assertSoqlOrderBy } from '../../core/common/soqlValidator.js';
import { isRecordId } from '../dataops/RecordRemoval.js';
import { queryAllPages, type PagedQuerySource } from '../forge/queryAllPages.js';
import { articleSource } from './articleSource.js';
import { sourceReadWhere } from './SyncDelta.js';
import { MOVES_ITS_SOURCE } from './FieldMapping.js';
import type { WriteLookup } from './syncWriteOrder.js';

/** The rows a statement over the source returns, to the bound the run reads to. */
export type SourceRowsFn = (soql: string) => Promise<ReadonlyArray<Record<string, unknown>>>;

/** {@link SourceRowsFn} over an org's pages, knowledge articles read as the run reads them. */
export function sourceRowsOver(
  pages: PagedQuerySource<Record<string, unknown>>,
  bound: number,
): SourceRowsFn {
  const source = {
    query: articleSource(async (soql: string) => pages.query(soql)),
    queryMore: (url: string) => pages.queryMore(url),
  };
  return async (soql) => (await queryAllPages(source, soql, bound)).records;
}

/** A lookup of an object, by the source's name of it, and the objects it may name. */
export interface SourceLookup {
  field: string;
  referenceTo: readonly string[];
}

/** Ids in one statement: its address holds them, with the fields and a filter. */
export const IDS_PER_STATEMENT = 200;

/**
 * The lookups a write of `objectConfig` carries, by the names the source
 * reads them under: a mapping takes a source field to the target's.
 *
 * @param carried - The lookups by the target's names (`lookupsOf`).
 * @param held - The fields the source describes; a lookup of the target
 *   alone is not read there. Absent, every one is.
 */
export function sourceLookupsOf(
  objectConfig: Pick<SyncObjectConfig, 'fieldMappings'>,
  carried: readonly WriteLookup[],
  held?: ReadonlyArray<{ name: string }>,
): SourceLookup[] {
  const names = held && new Map(held.map(({ name }) => [name.toLowerCase(), name]));
  return carried.flatMap(({ field, referenceTo }) => {
    const mapping = objectConfig.fieldMappings.find(
      (one) =>
        MOVES_ITS_SOURCE.has(one.type) && one.targetField.toLowerCase() === field.toLowerCase(),
    );
    const read = mapping?.sourceField ?? field;
    const named = names ? names.get(read.toLowerCase()) : read;
    return named === undefined ? [] : [{ field: named, referenceTo }];
  });
}

/**
 * The statement that reads the ids and the lookups of the records an object's
 * own read returns, or of those `among` alone.
 *
 * @param among - Ids, quoted and joined (`idLists`).
 */
export function lookupsStatement(
  objectConfig: Pick<SyncObjectConfig, 'objectApiName' | 'where' | 'orderBy'>,
  lookups: readonly SourceLookup[],
  among?: string,
): string {
  const where = sourceReadWhere(objectConfig.where, undefined, among);
  return (
    `SELECT ${['Id', ...lookups.map(({ field }) => assertSoqlIdentifier(field))].join(', ')} ` +
    `FROM ${assertSoqlIdentifier(objectConfig.objectApiName)}` +
    (where ? ` WHERE ${where}` : '') +
    (objectConfig.orderBy ? ` ORDER BY ${assertSoqlOrderBy(objectConfig.orderBy)}` : '')
  );
}

/** The first fifteen characters of an id, which name its record in either form. */
export const idKey = (id: string): string => id.slice(0, 15);

/** Of `rows`, the ids their lookups at `parent` hold, each once, added to `into`. */
export function namedIn(
  rows: Iterable<Record<string, unknown>>,
  lookups: readonly SourceLookup[],
  parent: string,
  into: Map<string, string> = new Map(),
): Map<string, string> {
  const fields = lookups
    .filter(({ referenceTo }) =>
      referenceTo.some((object) => object.toLowerCase() === parent.toLowerCase()),
    )
    .map(({ field }) => field);
  for (const row of rows) {
    for (const field of fields) {
      const id = row[field];
      if (isRecordId(id)) into.set(idKey(id), id);
    }
  }
  return into;
}
