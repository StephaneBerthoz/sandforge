/**
 * What a bidirectional run compares its rows with: the records of the target
 * that hold their keys, read a few hundred keys a statement.
 *
 * The target was read as the source is, under the object's filter and to the
 * read's bound. A record whose status a person had changed in the target was
 * no longer under a filter on the status, so the run found nothing to settle
 * and wrote the source's values over the edit under "target wins"; so was a
 * record past the bound. The write finds its record by the key alone,
 * wherever the filter and the bound leave it, and so does this.
 *
 * The rows come with every field the describe names: an object too wide for
 * one statement is read in column groups, as every whole read is.
 */

import type { SyncObjectConfig } from '@sandforge/shared';
import { sanitizeSoqlObjectName } from '@sandforge/shared';
import { articleReads } from '../../core/common/articleReads.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import {
  MAX_STATEMENT_URI_CHARS,
  columnGroups,
  firstColumns,
  idsPerStatement,
  readColumnsApart,
  uriLength,
} from '../../core/common/wideRead.js';
import { queryAllPages, type PagedQuerySource } from '../forge/queryAllPages.js';
import { keyBatches, soqlLiteral } from './SyncSimulation.js';
import { keysPerOverwriteRead, type OverwriteKeyShape } from './syncOverwrites.js';
import type { TargetWriteFields } from './targetWriteFields.js';

type Row = Record<string, unknown>;
type Key = string | number | boolean;

/** The records of an object the target holds under `keys` in `keyField`, every field of each. */
export type TargetByKeyFn = (
  orgId: string,
  objectConfig: SyncObjectConfig,
  keyField: string,
  keys: readonly Key[],
) => Promise<Row[]>;

/**
 * The fields the read names, of those the describe the run holds lists: every
 * one but an address or a location, compounds whose parts it names.
 */
export function comparedFieldsOf(target: Pick<TargetWriteFields, 'fields'>): string[] {
  return (target.fields ?? [])
    .filter((field) => field.type !== 'address' && field.type !== 'location')
    .map((field) => field.name);
}

/**
 * The statements that read `keys`: the batches a lookup sends, each cut in
 * two while its address is past what an org answers, which keys of accents or
 * signs reach before their count does.
 *
 * @param measured - The statement up to its list, with the columns its first group names.
 */
function listsOf(measured: string, keys: readonly Key[]): string[] {
  const fitting = (batch: readonly Key[]): string[] => {
    const list = `(${batch.map(soqlLiteral).join(', ')})`;
    if (batch.length === 1 || uriLength(measured + list) <= MAX_STATEMENT_URI_CHARS) return [list];
    const half = Math.ceil(batch.length / 2);
    return [...fitting(batch.slice(0, half)), ...fitting(batch.slice(half))];
  };
  return keyBatches(keys).flatMap(fitting);
}

/** What {@link targetByKey} reads with. */
export interface TargetByKeyDeps {
  /** The target's paged query, with the retry the surface gives its reads. */
  pages: PagedQuerySource<Row>;
  /** The target's describe of an object, the one the run holds. */
  describe: (objectApiName: string) => Promise<Pick<TargetWriteFields, 'fields'>>;
  /** Told once the records of an object are read. */
  onRead?: (objectApiName: string) => void;
  /** The run's cancel, honoured between two statements. */
  signal?: AbortSignal;
}

/** See the module's comment. A read that fails is thrown: nothing is then written. */
export function targetByKey(deps: TargetByKeyDeps): TargetByKeyFn {
  const pages = articleReads(deps.pages);
  return async (_orgId, objectConfig, keyField, keys) => {
    const object = sanitizeSoqlObjectName(objectConfig.objectApiName);
    const key = assertSoqlIdentifier(keyField);
    if (keys.length === 0) return [];
    const described = comparedFieldsOf(await deps.describe(objectConfig.objectApiName));
    const fields = [...new Set(['Id', key, ...described])];
    const tail = ` FROM ${object} WHERE ${key} IN `;
    const rows: Row[] = [];
    for (const list of listsOf(`SELECT ${firstColumns(fields).join(', ')}${tail}`, keys)) {
      if (deps.signal?.aborted) throw new Error('The run was cancelled.');
      const found = await readColumnsApart(
        `SELECT ${fields.join(', ')}${tail}${list}`,
        async (statement) => {
          const read = await queryAllPages(pages, statement);
          // Fewer keys than a page holds, and more records than a run does:
          // the key is no key, and what was left unread may hold an edit.
          if (read.truncated) {
            throw new Error(
              `The target holds more than ${read.records.length} records of ${object} under the ` +
                `same few values of ${key}: match the object on a field each record holds a ` +
                'value of its own in.',
            );
          }
          return read.records;
        },
      );
      for (const row of found) rows.push(row);
    }
    deps.onRead?.(object);
    return rows;
  };
}

/**
 * The requests the read of `rows` records sends: a statement for as many keys
 * as one names, a page each, then for an object too wide for one statement
 * each other column group by the ids those return. The describe is the one
 * the run holds. Keys of accents or signs may take more.
 *
 * @param key - What the object's key takes in a statement (`overwriteKeyOf`).
 * @param fields - The fields the read names ({@link comparedFieldsOf}); none
 *   when they could not be read, priced as one statement.
 */
export function targetByKeyRequests(
  objectApiName: string,
  rows: number,
  key: OverwriteKeyShape,
  fields: readonly string[] = [],
): number {
  if (rows <= 0) return 0;
  const per = keysPerOverwriteRead({ ...key, wide: false });
  const [, ...others] = columnGroups(fields.length > 0 ? fields : ['Id']);
  const ids = others.map((group) => Math.max(1, idsPerStatement(objectApiName, group)));
  /** The requests of one statement of `n` keys, and of the other groups of what it returns. */
  const of = (n: number): number =>
    n <= 0 ? 0 : 1 + ids.reduce((sum, one) => sum + Math.ceil(n / one), 0);
  return Math.floor(rows / per) * of(per) + of(rows % per);
}
