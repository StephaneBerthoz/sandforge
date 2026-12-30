/**
 * What a sync that anonymizes writes over in its target: its updates ask
 * Salesforce for no post in the feed of the records, and what their field
 * history and their feed still hold of the fields it replaced is counted once
 * it has written (`valuesWrittenOver.ts`), for its result to say.
 *
 * One for each run, the panel's, a schedule's, a pipeline's and the command
 * line's alike; none for a run that writes the values of its source as they
 * are, which goes as it did.
 */

import type { Connection } from 'jsforce';
import type { RunAnonymizationMode, SyncConfig, SyncExecutionResult } from '@sandforge/shared';

import { allReplaced, readsOfWhatIsLeft, ValuesWrittenOver } from '../dataops/valuesWrittenOver.js';
import type { BulkDataWriterDeps, WriterCalls } from './BulkDataWriter.js';
import { syncAnonymizes, type SyncAnonymizationReportWithTexts } from './syncAnonymization.js';

/** What a run that anonymizes gives its writer, and reads once it has written. */
export interface SyncWrittenOver {
  /** What its writer's updates and upserts go through. */
  readonly outOfFeed: BulkDataWriterDeps['outOfFeed'];
  /** `calls`, the records each writes over noted as it answers. */
  watching(calls: WriterCalls | undefined): WriterCalls;
  /** The result, with what is left of the values it wrote over. */
  said(result: SyncExecutionResult): Promise<SyncExecutionResult>;
}

/** The hooks of a run that keeps nothing of its calls. */
const NO_CALLS: WriterCalls = { sending: () => undefined, answered: () => {} };

/**
 * What a run of `config` writes over, when it anonymizes; nothing otherwise.
 *
 * @param target - The connection it writes through.
 * @param mode - The mode it runs in, which its configuration may set aside.
 */
export function syncWrittenOver(
  target: Connection,
  config: Pick<SyncConfig, 'anonymize'>,
  mode: RunAnonymizationMode | undefined,
  log: (line: string) => void,
): SyncWrittenOver | undefined {
  if (!syncAnonymizes(config, mode)) return undefined;
  const values = new ValuesWrittenOver(target, log);
  return {
    outOfFeed: values.outOfFeed,
    watching: (calls = NO_CALLS) => ({
      ...calls,
      answered: (objectName, operation, outcomes, at, unmatched) => {
        values.note(objectName, operation, outcomes);
        calls.answered(objectName, operation, outcomes, at, unmatched);
      },
    }),
    said: async (result) => {
      const report: SyncAnonymizationReportWithTexts | undefined = result.anonymization;
      if (!report) return result;
      // The short texts it read are written over too, where personal data was found in one.
      const historyLeft = await values.left(allReplaced(report.fields, report.shortTexts));
      return historyLeft.length === 0
        ? result
        : { ...result, anonymization: { ...report, historyLeft } };
    },
  };
}

/** The requests that count takes at most, of a run that anonymizes: what its gate prices. */
export function syncLeftReads(
  config: Pick<SyncConfig, 'anonymize'>,
  mode: RunAnonymizationMode | undefined,
  objects: ReadonlyArray<{ rows: number; operation?: string }>,
): number {
  return syncAnonymizes(config, mode) ? readsOfWhatIsLeft(objects) : 0;
}
