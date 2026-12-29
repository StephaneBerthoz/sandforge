/**
 * What the plan of a mask resource says of the maskings its store keeps
 * stopped before their end: one its rules, its object or its condition were
 * changed after, which a run of the resource as the file gives it now does
 * not carry on.
 *
 * A run forgot it, and the plan said nothing of it: the records it left kept
 * their values, in an environment said applied.
 */

import type { MaskingWaiting } from '@sandforge/shared';

import { maskingsInWords } from '../../../src/modules/dataops/maskingsWaiting.js';
import { commandOf } from '../../invocation.js';

/** Whether a dry run lists a masking as it should: named, with its objects. */
export function isMaskingWaiting(value: unknown): value is MaskingWaiting {
  if (typeof value !== 'object' || value === null) return false;
  const { id, objects } = value as Partial<Record<keyof MaskingWaiting, unknown>>;
  return (
    typeof id === 'string' && Array.isArray(objects) && objects.every((o) => typeof o === 'string')
  );
}

/** What a dry run read of the store of its resource. */
export interface MaskingsLeftRead {
  waiting?: MaskingWaiting[] | undefined;
  /** The one a run of the resource starts over: its store forgets it, and its records are masked. */
  checkpoint?: { id: string } | undefined;
  /** The same, when no resume carries it on. */
  resumeRefusedRun?: string | undefined;
  /** The set of slices left open, which the plan is refused for. */
  sliceSet?: { setId: string } | undefined;
}

/**
 * The maskings that wait beside the run the plan is of, in words that name
 * no value of a filter: the plan goes in a pipeline's log.
 */
export function maskingsLeftNotes(read: MaskingsLeftRead): string[] {
  const own = [read.checkpoint?.id, read.resumeRefusedRun, read.sliceSet?.setId];
  const others = (read.waiting ?? []).filter(
    ({ id, setId, goesOn }) => !goesOn && !own.includes(id) && (!setId || !own.includes(setId)),
  );
  if (others.length === 0) return [];
  const one = others.length === 1;
  return [
    `${one ? 'a masking' : `${others.length} maskings`} of its store stopped before ` +
      `${one ? 'its' : 'their'} end, asked for something else than this one: ` +
      `${maskingsInWords(others)}. What ${one ? 'it' : 'each'} left keeps its values until it is ` +
      `carried on or given up, with ${commandOf('dataops')} anonymize and the resource's store, ` +
      '--resume or --abandon <its id>',
  ];
}
