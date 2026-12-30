/**
 * The parts that took a run up where it stopped, and the retries of it, as
 * the panel reads them for the removal of a part before them
 * (`RunRemovalOptions.laterParts`).
 *
 * Removed part by part, the cut part's removal kept its opportunity as
 * changed since the run for the quote the resume had synced it to, and its
 * contact for the contact role the resume linked to, which it took for the
 * target's automation's. So did the run a retry was built on: its order,
 * dated anew for the item the retry wrote under it, read as someone's change.
 */
import type { ForgeExecutionResult, ForgeRemovalPlan } from '@sandforge/shared';

import type { ForgeRunJournal } from './ForgeRunJournal.js';
import { spanDatedOf, type RunLaterPart } from './ForgeRunRemoval.js';
import { relationsFilledIn } from './relationsOfRemoval.js';
import { laterPartOf, runPartsSaid, type RunPartSaid } from './runParts.js';

/** The runs the panel knows of, on the org a removal takes records from, and where their journals are. */
export interface RunsKnown {
  history: readonly ForgeExecutionResult[];
  /** The plans kept of runs the history dropped. */
  plans: ReadonlyArray<Pick<ForgeRemovalPlan, 'forgeId' | 'retryOf' | 'resumed'>>;
  targetOrgId: string;
  journal?: Pick<ForgeRunJournal, 'present' | 'pathOf' | 'linesAt'>;
}

/** A run built on another, and whether a retry stands between the two, itself or one before it. */
interface BuiltOn {
  entry: ForgeExecutionResult;
  apart: boolean;
}

/**
 * The runs that took `forgeId` up where it stopped or retried it, and those
 * that did so of them in turn. A link the plan of a version before names,
 * which does not say it is a resume's, is taken for a retry's.
 */
function tookUp(forgeId: string, { history, plans, targetOrgId }: RunsKnown): BuiltOn[] {
  const before = new Map<string, { run: string; retried: boolean }>();
  for (const run of [...history, ...plans]) {
    if (run.retryOf !== undefined && !before.has(run.forgeId)) {
      before.set(run.forgeId, { run: run.retryOf, retried: run.resumed !== true });
    }
  }
  return history.flatMap((entry) => {
    if (entry.targetOrgId !== targetOrgId) return [];
    const seen = new Set<string>();
    let apart = false;
    for (let at = before.get(entry.forgeId); at; at = before.get(at.run)) {
      apart ||= at.retried;
      if (at.run === forgeId) return [{ entry, apart }];
      if (seen.has(at.run)) return [];
      seen.add(at.run);
    }
    return [];
  });
}

/**
 * `part` as one that wrote apart from the run removed, once that one had
 * ended, hours or days after (`RunLaterPart.apart`). What it wrote to without
 * noting how it found it is not named: read as the run's own until that part
 * ended, a record the run's user had changed by hand between the two went,
 * and nothing said so.
 */
function writtenApart({ wrote, ...part }: RunLaterPart): RunLaterPart {
  return { ...part, ...(wrote && part.stamped ? { wrote } : {}), apart: true };
}

/** A later part, as its history entry holds it; nothing of one that names nothing it wrote to. */
function heldByItsEntry(entry: ForgeExecutionResult): RunLaterPart | undefined {
  if (entry.remapInJournal) return undefined;
  const table = entry.idRemapTable ?? {};
  const linked = (entry.idRemapExisting ?? []).flatMap((sourceId) => {
    const target = table[sourceId];
    return target !== undefined ? [target] : [];
  });
  const wrote = entry.wroteToEarlierParts ?? [];
  const { foundAtResume: found, stampedAtResume: stamped } = entry;
  const relationsFilled = relationsFilledIn(entry);
  if (wrote.length === 0 && linked.length === 0 && !found && !stamped && !relationsFilled) {
    return undefined;
  }
  return {
    span: entry.writtenBetween
      ? spanDatedOf(entry.writtenBetween)
      : {
          runDurationMs: entry.duration,
          runRecordedAt: new Date(entry.timestamp),
          ...(entry.changedAsItWrote ? { changedAsItWrote: entry.changedAsItWrote } : {}),
        },
    ...(wrote.length > 0 ? { wrote } : {}),
    ...(linked.length > 0 ? { linked } : {}),
    ...(found ? { found } : {}),
    ...(stamped ? { stamped } : {}),
    ...(relationsFilled ? { relationsFilled } : {}),
  };
}

/**
 * Reads, for any run of `known`, the parts that took it up and what each
 * wrote beyond its own records: each history entry of a resume, or of a retry,
 * on the same org whose `retryOf` leads back to it, through the plans kept of runs the
 * history dropped too, with its span, the records of the parts before it it
 * wrote to (`wroteToEarlierParts`) and those it linked to. Built on it through
 * a retry, it is `apart`, and names what it wrote to only when it noted how it
 * found it.
 *
 * One whose ids are in its journal, or that a closed window stopped, is read
 * from the journal, its lines read once whatever the runs asked of: its entry
 * holds none of it, or no date of its end. Left out, what it wrote read as a
 * change since, unless the part before it was read until the last write of
 * the whole run, and what the run's user changed between the two went. A
 * resume is newer than the part it took up, and the history drops the oldest
 * runs first: one it dropped took up a part it dropped too. A part neither
 * its entry nor its journal says anything of is left out: what it wrote then
 * reads as a change since.
 *
 * @param onUnread - Told why a journal could not be read.
 */
export function laterPartsReader(
  known: RunsKnown,
  onUnread: (reason: unknown) => void,
): (forgeId: string) => Promise<RunLaterPart[]> {
  const { journal } = known;
  const read = new Map<string, Promise<RunPartSaid[]>>();
  // Told by its entry, whichever part of its journal is asked first: a retry
  // of a version before does not say in its journal that it is one.
  const ofRetries = new Set(
    known.history.flatMap(({ retryOf, resumed, journalId }) =>
      retryOf !== undefined && !resumed && journalId !== undefined ? [journalId] : [],
    ),
  );
  const partsIn = (journalId: string): Promise<RunPartSaid[]> => {
    const parts =
      read.get(journalId) ??
      (async () => {
        // Asked of a journal that is gone, the store would open an empty one.
        if (!journal || !(await journal.present([journalId])).has(journalId)) return [];
        const lines = journal.linesAt(journal.pathOf(journalId));
        return await runPartsSaid(lines, ofRetries.has(journalId));
      })().catch((err: unknown) => {
        onUnread(err);
        return [];
      });
    read.set(journalId, parts);
    return parts;
  };
  const partOf = async (entry: ForgeExecutionResult): Promise<RunLaterPart | undefined> => {
    if (entry.journalId && (entry.remapInJournal || !entry.writtenBetween)) {
      const parts = await partsIn(entry.journalId);
      const said = parts.find(({ part }) => part === entry.journalPart);
      const inJournal = said && laterPartOf(said);
      if (inJournal) {
        return {
          ...inJournal,
          ...(entry.writtenBetween ? { span: spanDatedOf(entry.writtenBetween) } : {}),
        };
      }
    }
    return heldByItsEntry(entry);
  };
  return async (forgeId) => {
    const later: RunLaterPart[] = [];
    for (const { entry, apart } of tookUp(forgeId, known)) {
      const part = await partOf(entry);
      if (part) later.push(apart ? writtenApart(part) : part);
    }
    return later;
  };
}
