/**
 * The parts of a clone that stopped and was taken up, as the removal of one
 * of its summaries reads them from the run's journal: what each part created,
 * linked to and wrote beyond its own records, and when it ran.
 *
 * A clone cut by an interrupt and resumed keeps one journal and prints two
 * summaries, one per part, each removed on its own (`--remove <summary>`), or
 * the run whole by its journal (`--remove <journal>`). Each removal read its
 * own part alone: live, the resume's removal deleted its product lines, the
 * org restamped the cut part's opportunity, and the cut part's removal then
 * kept that opportunity as changed since the run, and its contact for the
 * contact role the resume had linked to. What one part's removal leaves, and
 * what the run's later parts wrote, is read here for every removal of the run.
 */
import { existsSync } from 'node:fs';
import { withUnattributed, type ForgeRunObjectRecords } from '@sandforge/shared';
import type { ForgeRunJournal, ForgeRunJournalRead } from '../src/modules/forge/ForgeRunJournal.js';
import type { CountedByParts } from '../src/modules/forge/changedWhileWriting.js';
import type { RunPartAlongside } from '../src/modules/forge/ForgeRunRemoval.js';
import { machineSpanOf, runPartsSaid, type RunPartSaid } from '../src/modules/forge/runParts.js';

// Read by the panel's removals of a run's parts as by these: kept with them.
export { spansOf } from '../src/modules/forge/removalOutcome.js';
export { laterPartsOf, machineSpanOf } from '../src/modules/forge/runParts.js';

/** One part of a run, as its journal says it. */
export interface RunPart extends RunPartSaid {
  /**
   * What it created, by target id, children before their parents, with what a
   * Bulk API job of it wrote that no row was matched to (`withUnattributed`).
   */
  created: ForgeRunObjectRecords[];
}

/**
 * The parts of the run whose journal is at `path`, each with what it created
 * and linked to, as the journal's reader gives them, and what its lines say
 * beside: see {@link RunPart}. A record no row was matched to is counted
 * once, to the first part that names it, and not at all when a row of any
 * part was matched to it since. None when the journal is not there, or cannot
 * be read as a run's.
 */
export async function runPartsOf(path: string, journals: ForgeRunJournal): Promise<RunPart[]> {
  if (!existsSync(path)) return [];
  let lines: RunPartSaid[];
  try {
    lines = await runPartsSaid(journals.linesAt(path));
  } catch {
    return [];
  }
  const reads: Array<{ said: RunPartSaid; read: ForgeRunJournalRead }> = [];
  for (const said of lines) {
    const read = await journals.readAt(path, said.part).catch(() => undefined);
    if (!read) return [];
    reads.push({ said, read });
  }
  const counted = new Set<string>();
  for (const { read } of reads) {
    for (const { ids } of read.created) for (const id of ids) counted.add(id.slice(0, 15));
  }
  /** Of what no row was matched to, what neither a row nor an earlier part names. */
  const unmatchedOf = (read: ForgeRunJournalRead): ForgeRunObjectRecords[] =>
    (read.unattributed ?? []).map(({ objectApiName, ids }) => ({
      objectApiName,
      ids: ids.filter((id) => {
        const key = id.slice(0, 15);
        return !counted.has(key) && counted.add(key);
      }),
    }));
  return reads.map(({ said, read }) => ({
    ...said,
    created: withUnattributed(read.created, unmatchedOf(read)),
    linked: read.remap.linked.flatMap((sourceId) => {
      const target = read.remap.table[sourceId];
      return target !== undefined ? [target] : [];
    }),
  }));
}

/**
 * The name every removal of a run gives one of its parts (`RunPartNamed`): its
 * place in the journal, whether the summary or the journal names it. A run of
 * one part whose summary says none is the first of its journal.
 */
export const runPartName = (part: number | undefined): string => String(part ?? 0);

/**
 * What the parts of a run cut and taken up counted of who last modified their
 * records, and how many those are, for a removal of any of them
 * (`RunRemovalOptions.countedByParts`): the part nothing is left of wrote some
 * too. Nothing for a run of one part, whose own span says it.
 */
export function countedByPartsOf(run: { parts: readonly RunPart[] } | undefined): {
  countedByParts?: CountedByParts;
} {
  if (!run || run.parts.length < 2) return {};
  return {
    countedByParts: {
      lastModified: run.parts.flatMap(({ lastModified = [] }) => lastModified),
      created: run.parts.reduce((sum, { created }) => sum + idsOf(created).length, 0),
    },
  };
}

/**
 * {@link machineSpanOf}, for the removal to take the part's own records. One
 * whose lines say no end — cut in a version that kept no time of its calls —
 * is over as it began: what is dated later may be its own, or what someone
 * changed since it stopped, and stays.
 */
export function spanToTakeOf(part: RunPart): RunPartAlongside['span'] | undefined {
  return machineSpanOf(part) ?? machineSpanOf({ ...part, endedAt: part.startedAt });
}

/** The ids of `plan`'s records. */
export function idsOf(plan: readonly ForgeRunObjectRecords[]): string[] {
  return plan.flatMap((object) => object.ids);
}

/**
 * Of `plan`, the records `left` still names, by either length of their ids:
 * every one of them when `left` is undefined — no removal of the run said
 * what it left.
 *
 * @param named - The records `left` was told among, when another file than
 *   the plan's names them: one it does not name was in no removal it speaks
 *   of, and stays in the plan.
 */
export function stillLeft(
  plan: readonly ForgeRunObjectRecords[],
  left: readonly string[] | undefined,
  named?: readonly ForgeRunObjectRecords[],
): ForgeRunObjectRecords[] {
  if (left === undefined) return plan.map((object) => ({ ...object, ids: [...object.ids] }));
  const keys = new Set(left.map((id) => id.slice(0, 15)));
  const known = named && new Set(idsOf(named).map((id) => id.slice(0, 15)));
  return plan.flatMap((object) => {
    const ids = object.ids.filter((id) => {
      const key = id.slice(0, 15);
      return keys.has(key) || known?.has(key) === false;
    });
    return ids.length > 0 ? [{ objectApiName: object.objectApiName, ids }] : [];
  });
}
