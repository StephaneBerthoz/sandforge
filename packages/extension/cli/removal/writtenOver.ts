/**
 * What a sweep of a clone is told that its created records do not say: the
 * records --upsert wrote over, when its calls went, and the objects of the
 * calls whose answer it lost.
 */

import { existsSync } from 'node:fs';
import type { ForgeWrittenBetween } from '@sandforge/shared';
import type { Connection } from 'jsforce';

import { journalDirOf } from '../journalDir.js';
import type { RunSummary } from './sweepCli.js';
import { nodeRunJournal, type ForgeRunJournal } from '../../src/modules/forge/ForgeRunJournal.js';
import { windowStillTold, type JournalDatesTarget } from '../../src/modules/forge/journalDates.js';
import { removalOrg } from '../../src/modules/forge/ForgeRunRemoval.js';
import type { SweepInput, SweepTies } from '../../src/modules/forge/ForgeRunSweep.js';
import { unansweredOf } from '../../src/modules/forge/handWorkOfCalls.js';
import { aheadOf, type RunWrites } from '../../src/modules/seed/seedRunSweep.js';
import { aheadAt } from '../../src/modules/sync/clockReadings.js';

/** What these read of a summary: its journal, which part of it the summary is of, and its lost calls. */
type JournaledRun = Pick<RunSummary, 'journal' | 'part'> & {
  result: Pick<RunSummary['result'], 'mayHaveBeenWritten'>;
};

/** What tells the records a clone wrote over, of its summary. */
type WrittenOverIds = Pick<
  RunSummary['result'],
  'remapTable' | 'updatedByObject' | 'updatedSourceIds'
>;

/**
 * When the calls of a clone went, as its journal keeps them, and the org's
 * clock to read them on: as the journal kept it, or as it stands now for one
 * that kept none. Nothing for a run whose journal is gone, or that
 * sent none.
 */
export function callWritesOf(
  conn: Connection,
  summary: JournaledRun,
  journals: ForgeRunJournal = nodeRunJournal(journalDirOf()),
): RunWrites | undefined {
  if (summary.journal === undefined || !existsSync(summary.journal)) return undefined;
  const { calls, clock } = journals.writeBoundsAt(summary.journal, summary.part);
  return (
    calls && {
      ...calls,
      ...(clock ? { clock } : {}),
      serverTime: removalOrg(conn, 'sandforge clone --sweep').serverTime,
    }
  );
}

/**
 * How far the org's clock stood ahead when the run of a summary was recorded,
 * as its journal kept it, for a run the target did not date: none once the
 * journal is gone, or where it kept no reading.
 */
export function recordedAhead(
  { journal, finishedAt }: Pick<RunSummary, 'journal' | 'finishedAt'>,
  journals: ForgeRunJournal = nodeRunJournal(journalDirOf()),
): { runRecordedAheadMs?: number } {
  if (journal === undefined || finishedAt === undefined || !existsSync(journal)) return {};
  const ahead = aheadAt(journals.writeBoundsAt(journal).clock, finishedAt);
  return ahead === undefined ? {} : { runRecordedAheadMs: ahead };
}

/** The org, its recycle bin read with it: a run a removal took is dated by what it deleted. */
export function withItsBin(conn: Connection): JournalDatesTarget {
  return {
    query: ((soql: string) => conn.query(soql, { scanAll: true })) as Connection['query'],
    ...(conn.soap ? { soap: conn.soap } : {}),
    deletedToo: true,
  };
}

/**
 * The window a sweep of a clone looks in once the org shows no more of the
 * record its journal names first, or last: see `windowStillTold`. Nothing for
 * a run whose journal is gone, or that the org and its clock date by nothing.
 */
export async function windowOfItsJournal(
  conn: Connection,
  summary: Pick<RunSummary, 'journal' | 'part'>,
  journals: ForgeRunJournal = nodeRunJournal(journalDirOf()),
): Promise<ForgeWrittenBetween | undefined> {
  if (summary.journal === undefined || !existsSync(summary.journal)) return undefined;
  return windowStillTold(journals.writeBoundsAt(summary.journal, summary.part), withItsBin(conn));
}

/**
 * The objects of the calls whose answer the run never kept, for its sweep to
 * look at (`SweepInput.calledObjects`): none of its records names them; and
 * how many rows of each it sent, which it may have written there. From its
 * journal, a run killed during a call having printed no summary; from the
 * summary once the journal is gone.
 */
export function unansweredCallsOf(
  summary: JournaledRun,
  journals: ForgeRunJournal = nodeRunJournal(journalDirOf()),
): Pick<SweepInput, 'calledObjects' | 'unansweredRows'> {
  if (summary.journal === undefined || !existsSync(summary.journal)) {
    return unansweredOf(summary.result.mayHaveBeenWritten);
  }
  const calledObjects = journals.calledObjectsAt(summary.journal);
  return calledObjects.length > 0
    ? { calledObjects, unansweredRows: journals.openCallsAt(summary.journal) }
    : {};
}

/**
 * The records --upsert wrote over, per object, by target id: what the
 * target's automation made under one of them is the run's too, made on a
 * record it only wrote over (`SweepTies.writtenOver`). Untold, it was listed
 * as made by hand where the run wrote nothing, and `--sweep` left it. The
 * run's journal names their object; without it, the target does, by the
 * first three characters of their ids. Nothing for a run that wrote over none.
 *
 * With when the calls that wrote over them went, as the run's journal keeps
 * them, on the org's clock. Without, a record the run's user made under one
 * of them at any time of the run was taken for the automation's: a task typed
 * by hand twenty minutes after the run had written over its account, the run
 * still writing something else, went with `--sweep`.
 */
export async function writtenOverOf(
  conn: Connection,
  summary: JournaledRun & { result: WrittenOverIds },
  journals: ForgeRunJournal = nodeRunJournal(journalDirOf()),
): Promise<NonNullable<SweepTies['writtenOver']>> {
  const { remapTable, updatedByObject, updatedSourceIds } = summary.result;
  const targetsOf = (sourceIds: readonly string[]): string[] =>
    sourceIds.flatMap((id) => (remapTable[id] ? [remapTable[id]] : []));
  if (updatedByObject) {
    const whole = updatedByObject.map(({ objectApiName, sourceIds }) => ({
      objectApiName,
      ids: targetsOf(sourceIds),
    }));
    const { journal } = summary;
    const writes = callWritesOf(conn, summary, journals);
    if (journal === undefined || writes === undefined) return whole;
    const sent = journals.rowsSentAt(
      journal,
      new Set(updatedByObject.flatMap(({ sourceIds }) => sourceIds)),
    );
    const ahead = sent.size > 0 ? await aheadOf(writes) : undefined;
    if (ahead === undefined) return whole;
    return updatedByObject.flatMap(({ objectApiName, sourceIds }) => {
      /** Its records by the span of the calls that wrote over them. */
      const bySpan = new Map<string, { ids: string[]; between?: ForgeWrittenBetween }>();
      for (const sourceId of sourceIds) {
        const span = sent.get(sourceId);
        const key = span ? `${span.from} ${span.to}` : '';
        const group = bySpan.get(key) ?? {
          ids: [],
          ...(span
            ? {
                between: {
                  first: new Date(span.from + ahead(span.from)).toISOString(),
                  // The clock set back between the two: never a window that ends before it begins.
                  last: new Date(
                    Math.max(span.from + ahead(span.from), span.to + ahead(span.to)),
                  ).toISOString(),
                },
              }
            : {}),
        };
        group.ids.push(...targetsOf([sourceId]));
        bySpan.set(key, group);
      }
      return [...bySpan.values()].map((group) => ({ objectApiName, ...group }));
    });
  }
  const ids = targetsOf(updatedSourceIds);
  if (ids.length === 0) return [];
  const { sobjects } = await conn.describeGlobal();
  return sobjects.flatMap(({ name, keyPrefix }) => {
    const ofObject = keyPrefix ? ids.filter((id) => id.startsWith(keyPrefix)) : [];
    return ofObject.length > 0 ? [{ objectApiName: name, ids: ofObject }] : [];
  });
}
