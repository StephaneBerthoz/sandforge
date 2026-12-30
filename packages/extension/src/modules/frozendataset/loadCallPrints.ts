/**
 * The file of prints of a Frozen load's calls no answer came for, beside the
 * load's journal in the sas: a keyed print of each row a REST call sends, never
 * a value (`core/common/callPrints.ts`), by which the sweep of the load's
 * removal tells the records of that call from someone's work.
 *
 * Written before the call goes, over what it held of the calls answered since.
 * It outlives the journal, which goes once the load's mapping is written: a
 * load that ended with a call broken keeps that call named with it. Gone once
 * nothing of the load is left to settle.
 */

import * as fs from 'node:fs/promises';

import {
  CALL_PRINTS,
  CALL_PRINTS_SUFFIX,
  readCallPrints,
  type WithCallPrints,
} from '../../core/common/callPrints.js';
import { callsOpenOf, type CallsUnanswered } from './loadOpenCalls.js';
import { SAS_FILE_WRITE } from './sasFolder.js';

/** The end of the name of a load's journal. */
const JOURNAL_SUFFIX = '.ndjson';

/** The file of prints beside the journal at `journal`. */
export function loadPrintsPath(journal: string): string {
  return `${journal.slice(0, -JOURNAL_SUFFIX.length)}${CALL_PRINTS_SUFFIX}`;
}

/** The journal a file of prints of the name `prints` is beside of; undefined for another file. */
export function journalOfPrints(prints: string): string | undefined {
  return prints.endsWith(CALL_PRINTS_SUFFIX)
    ? `${prints.slice(0, -CALL_PRINTS_SUFFIX.length)}${JOURNAL_SUFFIX}`
    : undefined;
}

/**
 * Write what a load's file of prints holds, whole, through a file beside it
 * renamed over it. One the sas could not take stops nothing: the call goes,
 * and what it writes, if no answer comes, is told as tied to nothing.
 */
export async function keepLoadPrints(file: string, text: string): Promise<void> {
  const written = `${file}.${process.pid}.tmp`;
  try {
    await fs.writeFile(written, text, SAS_FILE_WRITE);
    await fs.rename(written, file);
  } catch {
    await fs.rm(written, { force: true }).catch(() => undefined);
  }
}

/** Take away a load's file of prints: nothing of its calls is left to know by them. */
export async function dropLoadPrints(file: string): Promise<void> {
  await fs.rm(file, { force: true }).catch(() => undefined);
}

/** Whether a load holds a REST call open, whose records its prints tell: a Bulk API job is read back by its id. */
export function holdsPrintedCalls(load: CallsUnanswered): boolean {
  return callsOpenOf(load).some((call) => call.job === undefined);
}

/** Hand a load read back the prints of its open calls, when the first of `files` that holds some is there. */
export async function withLoadPrints<T extends CallsUnanswered & WithCallPrints>(
  load: T,
  files: readonly string[],
): Promise<T> {
  if (!holdsPrintedCalls(load)) return load;
  for (const file of files) {
    const text = await fs.readFile(file, 'utf8').catch(() => undefined);
    const kept = text === undefined ? [] : readCallPrints(text);
    if (kept.length > 0) return { ...load, [CALL_PRINTS]: kept };
  }
  return load;
}
