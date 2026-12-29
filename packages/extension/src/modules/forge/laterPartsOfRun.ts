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
import { laterPartOf, runPartsSaid, type RunPartSaid } from './runParts.js';

/** The runs the panel knows of, on the org a removal takes records from, and where their journals are. */
export interface RunsKnown {
  history: readonly ForgeExecutionResult[];
  /** The plans kept of runs the history dropped. */
  plans: ReadonlyArray<Pick<ForgeRemovalPlan, 'forgeId' | 'retryOf'>>;
  targetOrgId: string;
  journal?: Pick<ForgeRunJournal, 'present' | 'pathOf' | 'linesAt'>;
}

/** The runs that took `forgeId` up where it stopped or retried it, and those that did so of them in turn. */
function tookUp(
  forgeId: string,
  { history, plans, targetOrgId }: RunsKnown,
): ForgeExecutionResult[] {
  const resumedFrom = new Map<string, string>();
  for (const run of [...history, ...plans]) {
    if (run.retryOf !== undefined && !resumedFrom.has(run.forgeId)) {
      resumedFrom.set(run.forgeId, run.retryOf);
    }
  }
  const leadsBack = (later: string): boolean => {
    const seen = new Set<string>();
    for (let at = resumedFrom.get(later); at !== undefined; at = resumedFrom.get(at)) {
      if (at === forgeId) return true;
      if (seen.has(at)) return false;
      seen.add(at);
    }
    return false;
  };
  return history.filter((entry) => entry.targetOrgId === targetOrgId && leadsBack(entry.forgeId));
}

/** Whether a part went apart from the run it is built on, once that one had ended: a retry. */
const apartOf = (entry: ForgeExecutionResult): Pick<RunLaterPart, 'apart'> =>
  entry.resumed ? {} : { apart: true };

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
  if (wrote.length === 0 && linked.length === 0 && !found && !stamped) return undefined;
  return {
    span: entry.writtenBetween
      ? spanDatedOf(entry.writtenBetween)
      : { runDurationMs: entry.duration, runRecordedAt: new Date(entry.timestamp) },
    ...apartOf(entry),
    ...(wrote.length > 0 ? { wrote } : {}),
    ...(linked.length > 0 ? { linked } : {}),
    ...(found ? { found } : {}),
    ...(stamped ? { stamped } : {}),
  };
}

/**
 * Reads, for any run of `known`, the parts that took it up and what each
 * wrote beyond its own records: each history entry of a resume, or of a retry,
 * on the same org whose `retryOf` leads back to it, through the plans kept of runs the
 * history dropped too, with its span, the records of the parts before it it
 * wrote to (`wroteToEarlierParts`) and those it linked to.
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
  const partsIn = (journalId: string, ofARetry: boolean): Promise<RunPartSaid[]> => {
    const parts =
      read.get(journalId) ??
      (async () => {
        // Asked of a journal that is gone, the store would open an empty one.
        if (!journal || !(await journal.present([journalId])).has(journalId)) return [];
        return await runPartsSaid(journal.linesAt(journal.pathOf(journalId)), ofARetry);
      })().catch((err: unknown) => {
        onUnread(err);
        return [];
      });
    read.set(journalId, parts);
    return parts;
  };
  const partOf = async (entry: ForgeExecutionResult): Promise<RunLaterPart | undefined> => {
    if (entry.journalId && (entry.remapInJournal || !entry.writtenBetween)) {
      const parts = await partsIn(entry.journalId, entry.resumed !== true);
      const said = parts.find(({ part }) => part === entry.journalPart);
      const inJournal = said && laterPartOf(said);
      if (inJournal) {
        return {
          ...inJournal,
          ...apartOf(entry),
          ...(entry.writtenBetween ? { span: spanDatedOf(entry.writtenBetween) } : {}),
        };
      }
    }
    return heldByItsEntry(entry);
  };
  return async (forgeId) => {
    const later: RunLaterPart[] = [];
    for (const entry of tookUp(forgeId, known)) {
      const part = await partOf(entry);
      if (part) later.push(part);
    }
    return later;
  };
}
