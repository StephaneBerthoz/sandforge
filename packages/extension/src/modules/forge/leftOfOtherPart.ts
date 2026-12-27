/**
 * What the panel keeps of a part of a run once the removal of another part
 * took some of its records: the items a resume wrote under an order it then
 * activated go with the cut part's order, which alone the org deletes them
 * with (`RunRemovalOutcome.otherPartsTook`).
 *
 * The answer alone said so. The resume's own entry went on naming them:
 * Reports and `sandforge audit --left` counted records no org held any more,
 * and the history offered to remove them.
 */
import type {
  ForgeRemovalLeftCount,
  ForgeRunObjectRecords,
  ForgeUndoMark,
} from '@sandforge/shared';

import type { ForgeRunJournal } from './ForgeRunJournal.js';
import { isRunRecords, runRecordsOf, type RunRecords } from './ForgeRunRemoval.js';
import { removalMarkTakenAlong } from './removalOutcome.js';

/** A part of a run, as the removal of another part reads it. */
export interface PartBeside {
  forgeId: string;
  /** The journal it was written through, when it kept one. */
  journalId?: string;
  /** The part of the journal its ids are in, when its entry keeps none. */
  inJournal?: { journalId: string; part: number };
  /** Its records left as that removal began. */
  plan: readonly ForgeRunObjectRecords[] | RunRecords;
  /** How many they were. */
  records: number;
  /** The mark of its own removals, when one ran. */
  undo?: ForgeUndoMark;
}

/** What is left of a part: the ids, or the counts of one whose ids are in its journal, and the mark that says so. */
export interface LeftOfPart {
  ids?: string[];
  counts?: ForgeRemovalLeftCount[];
  mark?: ForgeUndoMark;
}

/** The records of a plan less those `gone` names, by the first fifteen letters of their ids, a page at a time. */
async function* pagesWithout(
  plan: PartBeside['plan'],
  gone: ReadonlySet<string>,
): AsyncGenerator<ForgeRunObjectRecords> {
  const records = isRunRecords(plan) ? plan : runRecordsOf(plan);
  for (const { objectApiName } of records.objects) {
    for await (const page of records.pages(objectApiName)) {
      yield { objectApiName, ids: page.filter((id) => !gone.has(id.slice(0, 15))) };
    }
  }
}

/** Whether `part` was the last to write its journal, a call it sent there without an answer. */
async function endedWithCallsOpen(
  { forgeId, journalId }: PartBeside,
  journal: Pick<ForgeRunJournal, 'lastEnd' | 'callsInFlight'> | undefined,
): Promise<boolean> {
  if (!journal || journalId === undefined) return false;
  try {
    const end = await journal.lastEnd(journalId);
    return end?.forgeId === forgeId && journal.callsInFlight(journalId) > 0;
  } catch {
    return false;
  }
}

/**
 * What is left of `part` once the records `took` names, by the first fifteen
 * letters of their ids, went with another part's; the ids of one kept in its
 * journal are written beside it, as its own removal writes them.
 *
 * Undefined when none went, when that could not be written, and for a part
 * with none left, never removed, whose last call has no answer: its own
 * removal looks in the org for what that call wrote, and a part said to have
 * nothing left is offered none.
 *
 * @param at - When the removal that took them ended.
 * @param onUnkept - Told why what is left could not be written.
 */
export async function leftOfOtherPart(
  part: PartBeside,
  took: readonly string[],
  at: Date,
  journal: Pick<ForgeRunJournal, 'lastEnd' | 'callsInFlight' | 'keepLeftPages'> | undefined,
  onUnkept: (reason: unknown) => void,
): Promise<LeftOfPart | undefined> {
  if (took.length === 0) return undefined;
  const { inJournal, undo } = part;
  const left = part.records - took.length;
  if (left <= 0 && !undo && (await endedWithCallsOpen(part, journal))) return undefined;
  const mark = removalMarkTakenAlong(undo, took.length, left, at.toISOString());
  const pages = pagesWithout(part.plan, new Set(took));
  if (!inJournal) {
    const ids: string[] = [];
    for await (const page of pages) for (const id of page.ids) ids.push(id);
    return { ids, ...(mark ? { mark } : {}) };
  }
  try {
    const counts = await journal?.keepLeftPages(inJournal.journalId, inJournal.part, pages);
    return counts && { counts, ...(mark ? { mark } : {}) };
  } catch (err: unknown) {
    onUnkept(err);
    return undefined;
  }
}
