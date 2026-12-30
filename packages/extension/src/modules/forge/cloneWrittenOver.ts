/**
 * What a clone that anonymizes and upserts writes over in its target.
 *
 * An upsert that finds a record by its external id writes the made-up values
 * of the run over the ones the record held: real ones, when it came of a copy
 * that kept them. The feed of the record then said the real name beside the
 * made-up one, and its field history too, and the run said nothing of it. So
 * its upserts ask Salesforce for no post, as a masking's do, and what the
 * history and the feed of those records still hold of the fields it replaced
 * is counted once it has written (`ValuesWrittenOver`).
 *
 * A clone that upserts nothing writes over no record, and one that anonymizes
 * nothing writes the values of its source: both go as they did.
 */

import type { Connection } from 'jsforce';
import {
  forgeWriteHeaders,
  SF_LIMITS,
  type ForgeWriteOptions,
  type WrittenOverHistoryLeft,
} from '@sandforge/shared';

import { toSaveOutcomes } from '../../core/common/existingRecordMatch.js';
import { allReplaced, readsOfWhatIsLeft, ValuesWrittenOver } from '../dataops/valuesWrittenOver.js';
import type { ExecutionSummary, InsertResult } from './ForgeExecutor.js';

/** What of a run's options says whether its upserts write made-up values over what they find. */
export interface CloneUpserts extends ForgeWriteOptions {
  upsert: boolean;
  anonymize: boolean;
  dryRun: boolean;
}

/** What a run's summary says of them. */
export interface WrittenOverSaid {
  /** What is left of the values its upserts wrote over; absent when nothing is. */
  historyLeft?: WrittenOverHistoryLeft[];
}

/** Whether the upserts of a run of `options` write made-up values over what they find. */
const writesOver = ({ upsert, anonymize }: Pick<CloneUpserts, 'upsert' | 'anonymize'>): boolean =>
  upsert && anonymize;

/** The requests the count of what is left takes at most, of a run or of its dry run: what its gate prices. */
export function cloneLeftReads(
  options: Pick<CloneUpserts, 'upsert' | 'anonymize'>,
  objects: ReadonlyArray<{ rows: number }>,
): number {
  if (!writesOver(options)) return 0;
  return readsOfWhatIsLeft(objects.map(({ rows }) => ({ rows, operation: 'upsert' })));
}

/** What the upserts of one run write over: see the module's comment. */
export class CloneWrittenOver {
  private readonly values: ValuesWrittenOver;

  constructor(target: Connection, options: ForgeWriteOptions, log: (line: string) => void) {
    this.values = new ValuesWrittenOver(target, log, () => forgeWriteHeaders(options));
  }

  /** That of a run of `options`; undefined for one that writes over nothing, or no made-up value. */
  static of(
    target: Connection,
    options: CloneUpserts,
    log: (line: string) => void,
  ): CloneWrittenOver | undefined {
    return writesOver(options) && !options.dryRun
      ? new CloneWrittenOver(target, options, log)
      : undefined;
  }

  /** Upsert `records` by `externalIdField`, no post asked for, each record written over noted. */
  async upsert(
    objectName: string,
    externalIdField: string,
    records: Record<string, unknown>[],
  ): Promise<InsertResult[]> {
    const outcomes: InsertResult[] = [];
    for (let from = 0; from < records.length; from += SF_LIMITS.REST_API_BATCH_SIZE) {
      const rows = records.slice(from, from + SF_LIMITS.REST_API_BATCH_SIZE);
      const answered = await this.values.outOfFeed.upsert(objectName, externalIdField, rows);
      outcomes.push(...toSaveOutcomes(answered, objectName));
    }
    this.values.note(objectName, 'upsert', outcomes);
    return outcomes;
  }

  /**
   * `summary`, with what is left of the values the run wrote over: of the
   * fields it anonymized and of the short texts it read, under the names the
   * target holds them by.
   *
   * @param renamed - Per object, source to target field names (`--map`).
   */
  async said(
    summary: ExecutionSummary,
    renamed: Readonly<Record<string, Readonly<Record<string, string>>>> = {},
  ): Promise<ExecutionSummary> {
    const parts = [...(summary.anonymizedAsWritten ?? []), ...(summary.shortTexts ?? [])];
    const fields = allReplaced(
      ...parts.map(({ objectApiName, fields: names }) => ({
        [objectApiName]: names.map((name) => renamed[objectApiName]?.[name] ?? name),
      })),
    );
    const historyLeft = await this.values.left(fields);
    return historyLeft.length > 0 ? { ...summary, historyLeft } : summary;
  }
}
