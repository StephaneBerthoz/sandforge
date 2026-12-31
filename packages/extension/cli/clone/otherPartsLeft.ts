/**
 * What a run cut and taken up still holds in the org beside the part a
 * removal deletes: the records its other parts created and no removal of the
 * run has deleted yet, and the line that deletes what the whole run created.
 *
 * Each part prints its own summary, and `--remove <summary>` deletes that part
 * alone. Live, a clone stopped once its 181 records were written was taken up,
 * its resume had nothing left to create, and the removal of the resume's
 * summary said the run had created no record: a success, exit 0, the 181 in
 * the org.
 *
 * Its summary taken elsewhere than its journal, as a job's report is, the
 * other parts cannot be read: that is said, never that the run left nothing.
 */
import type { ForgeUndoStatus } from '@sandforge/shared';
import { stillLeft, type RunPart } from '../cloneRunParts.js';
import { commandOf, typedWord } from '../invocation.js';
import { relayedBy } from '../relayWords.js';

/** What the other parts of a run still hold: see {@link otherPartsLeftOf}. */
export interface OtherPartsLeft {
  /** The run's journal: `--remove` deletes every part of the run by it. */
  journal: string;
  /** The records left, over those parts. */
  records: number;
  parts: Array<{
    /** The part's place in the journal, its summary's `part`. */
    part: number;
    objects: Array<{ objectApiName: string; records: number }>;
  }>;
}

/**
 * What the parts of `run` other than the one being removed still hold: what
 * its journal says they created, less what a removal of the run found gone or
 * deleted. Undefined when that is nothing, for a run of one part, and for a
 * removal of the journal itself, which deletes every part.
 *
 * @param run - The run in its parts, `part` the one being removed.
 * @param journal - Where its journal is.
 * @param goes - Of a removal read and never begun, whether it takes the record
 *   of the run of a key, the first fifteen characters of its id: what it takes
 *   of the other parts is not what they still hold once it ran.
 */
export function otherPartsLeftOf(
  run:
    | {
        parts: readonly RunPart[];
        part?: number;
        earlier?: { removalLeft?: readonly string[] };
      }
    | undefined,
  journal: string | undefined,
  goes: (key: string) => boolean = () => false,
): OtherPartsLeft | undefined {
  if (run?.part === undefined || journal === undefined) return undefined;
  const parts = run.parts.flatMap(({ part, created }) => {
    if (part === run.part) return [];
    const objects = stillLeft(created, run.earlier?.removalLeft)
      .map(({ objectApiName, ids }) => ({
        objectApiName,
        records: ids.filter((id) => !goes(id.slice(0, 15))).length,
      }))
      .filter(({ records }) => records > 0);
    return objects.length > 0 ? [{ part, objects }] : [];
  });
  if (parts.length === 0) return undefined;
  const records = parts
    .flatMap(({ objects }) => objects)
    .reduce((sum, object) => sum + object.records, 0);
  return { journal, records, parts };
}

/** The journal that tells the other parts of a run, which could not be read: see {@link otherPartsUnreadOf}. */
export interface OtherPartsUnread {
  journal: string;
}

/**
 * The journal of the run a summary is a part of, when that part took the run
 * up from another and its journal does not tell the parts here: gone, on
 * another machine, or unreadable. Undefined for the first part, which no other
 * came before, and once the journal was read (`run`).
 */
export function otherPartsUnreadOf(
  summary: { part?: number | undefined; journal?: string | undefined },
  run: { parts: readonly RunPart[] } | undefined,
): OtherPartsUnread | undefined {
  const { part = 0, journal } = summary;
  return part > 0 && journal !== undefined && run === undefined ? { journal } : undefined;
}

/**
 * How a removal ends beside the run's other parts: no success while they hold
 * records, nor while whether they do is not known.
 */
export function statusBeside(
  status: ForgeUndoStatus,
  others: OtherPartsLeft | OtherPartsUnread | undefined,
): ForgeUndoStatus {
  return status === 'success' && others !== undefined ? 'partial' : status;
}

/**
 * What a removal says of a part with nothing to delete while other parts of the
 * run hold records, or may: said of the run, `words` would hide them.
 */
export function ofThisPartAlone(
  words: string,
  others: OtherPartsLeft | OtherPartsUnread | undefined,
): string {
  if (others === undefined) return words;
  return words
    .replace('The run created no record', 'This part of the run created no record')
    .replace('of the run to delete', 'of this part of the run to delete');
}

/**
 * What {@link otherPartsLeftOf} found, said after a removal's result or in its
 * preview, with the line that deletes what the whole run created: the one
 * typed, its file the journal. Relayed by the MCP server or an environment, whose reader
 * types no line of this script, it names the journal and what to give it to.
 *
 * @param words - The words the removal was typed with, the script's own left out.
 */
export function otherPartsLeftLines(
  left: OtherPartsLeft | undefined,
  words: readonly string[],
): string[] {
  if (left === undefined) return [];
  const each = left.parts.map(
    ({ part, objects }) =>
      `part ${part}: ${objects.map((o) => `${o.objectApiName} ${o.records}`).join(', ')}`,
  );
  const holds =
    left.parts.length === 1 ? 'its other part still holds' : 'its other parts still hold';
  return [
    `the run was stopped and taken up, and ${holds} ${left.records} record(s) that no removal ` +
      `has deleted (${each.join('; ')}): ${wholeRunWords(left.journal, words)}`,
  ];
}

/**
 * What {@link otherPartsUnreadOf} found, said where {@link otherPartsLeftLines}
 * would count the records: that they are not known, and both ways to delete
 * them, the whole run by its journal where it was made, or its first part.
 */
export function otherPartsUnreadLines(
  unread: OtherPartsUnread | undefined,
  words: readonly string[],
): string[] {
  if (unread === undefined) return [];
  const removal = relayedBy() === undefined ? '--remove' : 'the removal';
  return [
    "this part took the run up from another one, and the run's journal, " +
      `${unread.journal}, is not here or cannot be read: what the other parts still hold in the ` +
      `org is not known. ${removal} of each other part's summary, the first one's included, ` +
      'deletes what that part created; on the machine the run was made on, ' +
      wholeRunWords(unread.journal, words),
  ];
}

/** What deletes the whole run's records, by the journal at `journal`. */
function wholeRunWords(journal: string, words: readonly string[]): string {
  if (relayedBy() !== undefined) {
    return `the removal of the run's journal, ${journal}, deletes what the whole run created`;
  }
  const at = words.indexOf('--remove');
  const line = words.flatMap((word, place) => {
    if (at !== -1 && place === at + 1) return [journal];
    return word === '--preview' ? [] : [word];
  });
  return (
    'this line deletes what the whole run created: ' +
    [commandOf('clone'), ...line.map((word) => typedWord(word))].join(' ')
  );
}
