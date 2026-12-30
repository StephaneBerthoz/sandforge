/**
 * What a seed says of its run once it ended: its status, what it created of
 * each object, and why the rest was refused. A dry run says what it would
 * create: it ended on `created: 30` and `Task: 30 created, 0 failed`, and its
 * reader concluded the org was filled.
 */

import type { SeedExecutionResult } from '@sandforge/shared';
import { groupRecordErrors, refusalAdviceLines } from '@sandforge/shared';
import { linkedToAnotherNote } from '../src/modules/seed/seedDirectRelations.js';
import { writtenByThePlatformLine } from '../src/modules/seed/seedPlatformRoles.js';
import { realRunWords, type DryRunVerdict } from './dryRunVerdict.js';
import type { LeftOutOfTheRun } from './partialRun.js';
import type { RunRefusal } from './runRefused.js';

/** Reasons the summary names for one object; the others are counted. */
const MAX_SUMMARY_REASONS = 5;

/**
 * An object's refusals as the summary says them: grouped by what refused them
 * — the status code and the fields it named — the most frequent first, each
 * with how many records and the first one's words, as the panel's results
 * group them. The summary printed the first three refusals as they came, and
 * a rule refusing fifty records read as three identical lines.
 */
export function refusalLines(errors: readonly string[]): string[] {
  const groups = groupRecordErrors(errors);
  const lines = groups.slice(0, MAX_SUMMARY_REASONS).flatMap((group) => {
    const fields = group.fields.length > 0 ? ` (${group.fields.join(', ')})` : '';
    const head = `${group.count} × ${group.code ?? group.example}${fields}`;
    if (group.code === null) return [head];
    return [head, ...[group.example, ...refusalAdviceLines([group.example])].map((l) => `  ${l}`)];
  });
  const others = groups.length - MAX_SUMMARY_REASONS;
  return others > 0 ? [...lines, `and ${others} other reason(s)`] : lines;
}

/**
 * The lines of a seed's summary, from its status to the notes of each object.
 * A dry run sent nothing: what it counted is what a real run would create,
 * and what it could not plan is what a real run would fail on.
 */
export function seedResultLines(
  result: Pick<SeedExecutionResult, 'status' | 'totalRecordsCreated' | 'objectResults' | 'notSent'>,
  dryRun: boolean,
): string[] {
  const lines = [
    `\nstatus:  ${result.status}`,
    dryRun
      ? `would create: ${result.totalRecordsCreated} (dry run, nothing written)`
      : `created: ${createdOfAll(result)}`,
  ];
  const notSent = new Map(result.notSent?.map((o) => [o.objectApiName, o.recordCount]));
  for (const entry of result.objectResults) {
    lines.push(
      dryRun
        ? `  ${entry.objectApiName}: ${entry.recordsCreated} would be created` +
            (entry.recordsFailed > 0 ? `, ${entry.recordsFailed} would fail` : '')
        : `  ${entry.objectApiName}: ${entry.recordsCreated} created, ${entry.recordsFailed} failed` +
            neverSent(notSent.get(entry.objectApiName)),
    );
    notSent.delete(entry.objectApiName);
    const byThePlatform = writtenByThePlatformLine(entry.writtenByThePlatform, entry.objectApiName);
    if (byThePlatform !== undefined) lines.push(`      ${byThePlatform}`);
    for (const line of refusalLines(entry.errors)) lines.push(`      ${line}`);
    for (const note of entry.notes ?? []) lines.push(`      ${note}`);
  }
  // Each object the stop came before.
  for (const [objectApiName, count] of notSent)
    lines.push(`  ${objectApiName}: ${count} never sent`);
  return lines;
}

/** What a stop kept from an object, after its counts; nothing when it kept none. */
function neverSent(count: number | undefined): string {
  return count === undefined ? '' : `, ${count} never sent`;
}

/**
 * The records a seed created: out of all it set out to when a stop kept some
 * from it, which its count alone would read as whole.
 */
function createdOfAll({
  totalRecordsCreated,
  objectResults,
  notSent = [],
}: Pick<SeedExecutionResult, 'totalRecordsCreated' | 'objectResults' | 'notSent'>): string {
  const kept = notSent.reduce((sum, { recordCount }) => sum + recordCount, 0);
  if (kept === 0) return String(totalRecordsCreated);
  const failed = objectResults.reduce((sum, { recordsFailed }) => sum + recordsFailed, 0);
  return `${totalRecordsCreated} of ${totalRecordsCreated + failed + kept}, ${kept} never sent`;
}

/**
 * What a seed with `--json` says on stderr of the records it linked rather
 * than wrote, whose stdout is its summary's: the lines a run says of each
 * object as it writes count those written and refused alone, and a relation
 * asked for was in neither.
 */
export function seedLinkedLines(
  objects: ReadonlyArray<
    Pick<SeedExecutionResult['objectResults'][number], 'objectApiName' | 'writtenByThePlatform'>
  >,
): string[] {
  return objects.flatMap(({ objectApiName, writtenByThePlatform: linked }) => {
    const again = linked?.toAnotherOfTheRun ?? 0;
    return [
      writtenByThePlatformLine(linked, objectApiName),
      ...(again > 0 ? [linkedToAnotherNote(again)] : []),
    ].flatMap((line) => (line === undefined ? [] : [`  ${objectApiName}: ${line}`]));
  });
}

/** What the last lines of a partial seed say: per object, how many were refused and why. */
export function leftOutOfTheSeed(
  objects: ReadonlyArray<
    Pick<
      SeedExecutionResult['objectResults'][number],
      'objectApiName' | 'recordsCreated' | 'recordsFailed' | 'errors'
    >
  >,
): LeftOutOfTheRun[] {
  return objects.map(({ objectApiName, recordsCreated, recordsFailed, errors }) => ({
    objectApiName,
    count: recordsFailed,
    lines:
      errors.length === 0
        ? []
        : [
            `  ${objectApiName}: ${recordsCreated} created, ${recordsFailed} failed`,
            ...refusalLines(errors).map((line) => `      ${line}`),
          ],
  }));
}

/** What a seed's dry run ends on is said from. */
export interface SeedDryRun {
  target: string;
  /** The dry run's line after the program and the script. */
  words: readonly string[];
  /** The seed it drew by, which its line names when it did not. */
  seed: number;
  result: Pick<SeedExecutionResult, 'status' | 'objectResults'>;
  refusals: readonly RunRefusal[];
}

/**
 * The verdict of a seed's dry run: what a real run would create, and the
 * line that runs it — the dry run's, with `--seed` for the seed it drew, so
 * that the run draws the records the dry run counted.
 */
export function seedDryRunVerdict(run: SeedDryRun): DryRunVerdict {
  const seedGiven = run.words.includes('--seed');
  // Skipped whole, an object has none created and none failed: the counts
  // named the others, and the line read last said nothing of it. Of a run
  // that fails, every object is: its verdict says so.
  const leftOut =
    run.result.status === 'failure'
      ? []
      : run.result.objectResults
          .filter(
            ({ recordsCreated, recordsFailed, errors }) =>
              recordsCreated === 0 && recordsFailed === 0 && errors.length > 0,
          )
          .map(({ objectApiName }) => objectApiName);
  return {
    target: run.target,
    writes: {
      verb: 'create',
      objects: run.result.objectResults.map(({ objectApiName, recordsCreated }) => ({
        objectApiName,
        count: recordsCreated,
      })),
      failed: run.result.objectResults.reduce((sum, { recordsFailed }) => sum + recordsFailed, 0),
      ...(leftOut.length > 0 ? { leftOut } : {}),
    },
    // A template that does not hold, or parents named by id that are gone:
    // nothing was planned, and a real run would fail on the same.
    ...(run.result.status === 'failure' ? { fails: true } : {}),
    refusals: run.refusals,
    realRun: {
      tool: 'seed',
      words: realRunWords(run.words, { add: seedGiven ? [] : ['--seed', String(run.seed)] }),
    },
  };
}
