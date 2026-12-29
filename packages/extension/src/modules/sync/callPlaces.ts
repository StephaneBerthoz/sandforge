/**
 * Where the rows of a writer's call sit among the records a write was handed,
 * told as each call answers.
 *
 * A write of `BulkDataWriter` goes in calls — REST calls of its batch size, a
 * Bulk API job, the rows a job refused sent again — and tells each one's
 * answer as it comes (`WriterCalls.answered`). Its rows follow the call
 * before's, or carry their own places (`at`) when they went again out of
 * their order. A Sync write sends its rows through several writes of its
 * own: the standard prices first, a key's updates then its creates, the rows
 * refused sent again without a field. Each of those writes is handed some of
 * the object's rows, and the place of each of them among the records the
 * object's write began with is known only to it.
 *
 * Read only once the object's whole write returned, the pairs of a run killed
 * during its fourth call were lost with the three calls answered before it:
 * the next run of the configuration knew none of the sixty contacts those
 * calls had created, and copied them a second time.
 */

import type { CallLine } from '../../core/engine/callLines.js';
import type { WriterCalls } from './BulkDataWriter.js';
import type { OperationOutcome } from './DataSync.js';
import type { UnmatchedWrites } from './unmatchedWrites.js';

/**
 * The calls of one write told to `onSending` before each goes, again before
 * each try after the first, and to `onAnswered` as each answers, with the
 * place of its first record among the write's: the calls go in the order of
 * the records, one after the other, each the records it said it sends —
 * answered with an outcome per record, or fewer when the answer was cut
 * short, and none for a job the cancel aborted, whose records go nowhere.
 * The rows a duplicate rule refused in a Bulk API job go again after it,
 * and the rows a limit refused go again smaller: such a call is told once,
 * with the place of each of its rows (`at`). Taken as the next ones, the
 * records the second try saved were journalled against rows past the end of
 * the insert; told row by row, a Frozen load's journal took a line per
 * record of the call, the first of which read as the call answered. Such a
 * call answered with none is told once, with none: told nothing, it stayed
 * under way in a Frozen load's journal. What the call wrote that no record
 * was matched to is told beside them (`unmatched`). What `onSending` hands back —
 * the promise of the line its journal keeps of the call — goes back to the
 * writer, which sends the call once it is written.
 */
export function answeredInOrder(
  onAnswered:
    | ((
        offset: number,
        outcomes: readonly OperationOutcome[],
        at?: readonly number[],
        unmatched?: UnmatchedWrites,
      ) => void)
    | undefined,
  onSending?: (rows: number) => CallLine,
): WriterCalls {
  let offset = 0;
  let sent = 0;
  return {
    sending: (_objectName, _operation, rows) => {
      sent = rows;
      return onSending?.(rows);
    },
    answered: (_objectName, _operation, outcomes, at, unmatched) => {
      if (at && outcomes.length > 0) {
        const places: number[] = [];
        const told: OperationOutcome[] = [];
        outcomes.forEach((outcome, k) => {
          const place = at[k];
          if (place === undefined) return;
          places.push(place);
          told.push(outcome);
        });
        onAnswered?.(places[0] ?? offset, told, places);
      } else {
        // Of a call sent out of order, none: its place does not matter.
        if (unmatched) onAnswered?.(offset, outcomes, undefined, unmatched);
        else onAnswered?.(offset, outcomes);
        if (!at) offset += sent;
      }
      sent = 0;
    },
  };
}

/**
 * The calls of one write, each answer told to `tell` with the place of each
 * of its rows among the records a larger write began with: `places[k]` is
 * the place of the write's `k`-th record there.
 *
 * @param tell - Told the places of a call's rows, and their outcomes, an
 *   outcome a place.
 */
export function callsAtPlaces(
  places: readonly number[],
  tell: (places: readonly number[], outcomes: readonly OperationOutcome[]) => void,
): WriterCalls {
  return answeredInOrder((offset, outcomes, sentAt) => {
    const at: number[] = [];
    const told: OperationOutcome[] = [];
    outcomes.forEach((outcome, k) => {
      const sent = sentAt ? sentAt[k] : offset + k;
      const place = sent === undefined ? undefined : places[sent];
      if (place === undefined) return;
      at.push(place);
      told.push(outcome);
    });
    if (told.length > 0) tell(at, told);
  });
}

/**
 * What a record's outcome names in the target, for its pair: the record it
 * wrote, created or found, or the one the target named when it refused it as
 * a duplicate. Undefined for an outcome that names none.
 */
function pairOf(outcome: OperationOutcome): string | undefined {
  if (outcome.success && typeof outcome.id === 'string' && outcome.id !== '') {
    return `${outcome.created === true ? 'created' : 'written'}:${outcome.id}`;
  }
  if (!outcome.success && typeof outcome.existingId === 'string' && outcome.existingId !== '') {
    return `linked:${outcome.existingId}`;
  }
  return undefined;
}

/**
 * The pairs of one object's write its calls noted as each answered, by the
 * place of each record among those the write was handed: once the write
 * returns, what it answers of a record a call noted as it answers it now is
 * not noted a second time. A record answered otherwise since — refused by a
 * call, then written when sent again — is noted as it ended.
 */
export class PairsNotedByCall {
  private readonly noted = new Map<number, string>();

  /**
   * Of a call's answer, the source id of each record to note now, an entry an
   * outcome: undefined for a record noted so already, or whose outcome names
   * nothing.
   *
   * @param sourceIds - The source id of each record the write was handed, by its place.
   */
  ofCall(
    places: readonly number[],
    outcomes: readonly OperationOutcome[],
    sourceIds: ReadonlyArray<string | undefined>,
  ): Array<string | undefined> {
    return outcomes.map((outcome, k) => {
      const place = places[k];
      const pair = pairOf(outcome);
      if (place === undefined || pair === undefined || this.noted.get(place) === pair) {
        return undefined;
      }
      this.noted.set(place, pair);
      return sourceIds[place];
    });
  }

  /**
   * The source ids of the write's outcomes, one per record in their order,
   * less those of the records its calls noted as the write answers them.
   */
  left(
    outcomes: readonly OperationOutcome[],
    sourceIds: ReadonlyArray<string | undefined>,
  ): Array<string | undefined> {
    return sourceIds.map((id, place) => {
      const outcome = outcomes[place];
      if (outcome === undefined) return id;
      const pair = pairOf(outcome);
      return pair !== undefined && this.noted.get(place) === pair ? undefined : id;
    });
  }
}
