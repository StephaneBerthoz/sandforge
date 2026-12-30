/**
 * What became of a change event, told from what became of each record it names.
 *
 * One transaction of the source makes one event of all the records it gave the
 * same values, and each is written, kept, held or refused on its own. Said with
 * one outcome for them all, an event read "written to the target" once any of
 * its records was, and named those that were left with them.
 */

import type {
  RealTimeEventPart,
  RealTimeEventResult,
  RealTimeFieldLeftOut,
  RealTimeRecordOutcome,
} from '@sandforge/shared';

/** What became of one record a change names. */
export interface RecordResult {
  outcome: RealTimeRecordOutcome;
  error?: string;
  /** The fields its write went without, the target having refused them. */
  leftOut?: RealTimeFieldLeftOut[];
}

/** What became of one change event: see {@link RealTimeEventResult}. */
export type EventResult = Omit<RealTimeEventResult, 'applied'>;

/** Where records stand among those of their event: written whole, written in part, then the others. */
function rank({ outcome, leftOut }: RecordResult): number {
  if (outcome !== 'applied') return 2;
  return leftOut ? 1 : 0;
}

/**
 * An event's result, from those of its records: theirs when all ended the
 * same way for the same reason, and each group of them otherwise.
 *
 * @param records - What became of each record, in the order the event names them.
 */
export function eventResultOf(
  records: ReadonlyArray<readonly [recordId: string, result: RecordResult]>,
): EventResult {
  const byEnd = new Map<string, { recordIds: string[]; result: RecordResult }>();
  for (const [recordId, { outcome, error, leftOut }] of records) {
    const result: RecordResult = {
      outcome,
      ...(error ? { error } : {}),
      ...(leftOut?.length ? { leftOut } : {}),
    };
    const end = JSON.stringify([outcome, result.error, result.leftOut]);
    const known = byEnd.get(end);
    if (known) known.recordIds.push(recordId);
    else byEnd.set(end, { recordIds: [recordId], result });
  }
  const ends = [...byEnd.values()].sort((a, b) => rank(a.result) - rank(b.result));
  const [first, ...others] = ends;
  if (others.length === 0) return first.result;
  const { outcome } = first.result;
  return {
    outcome: others.every(({ result }) => result.outcome === outcome) ? outcome : 'in-part',
    parts: ends.map(({ recordIds, result }) => ({ ...result, recordIds })),
  };
}

/** The parts of an event: one of all its records when they all ended the same way. */
export function partsOf(recordIds: readonly string[], result: EventResult): RealTimeEventPart[] {
  const { outcome, parts, ...why } = result;
  if (parts) return parts;
  // An event is in part by its parts alone.
  return outcome === 'in-part' ? [] : [{ outcome, recordIds: [...recordIds], ...why }];
}

/** What became of each record of an event, by its id, in the order the event names them. */
export function recordResultsOf(
  recordIds: readonly string[],
  result: EventResult,
): Map<string, RecordResult> {
  const ended = new Map(
    partsOf(recordIds, result).flatMap(({ recordIds: ids, ...how }) =>
      ids.map((id) => [id, how] as const),
    ),
  );
  return new Map(
    recordIds.flatMap((id) => {
      const how = ended.get(id);
      return how ? [[id, how] as const] : [];
    }),
  );
}
