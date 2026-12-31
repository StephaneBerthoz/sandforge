/**
 * What the plan of a mask resource says of the maskings its store keeps
 * stopped before their end, or ended with something left: one its rules, its
 * object or its condition were changed after, which a run of the resource as
 * the file gives it now does not carry on. And of those another process still
 * writes.
 *
 * A run forgot the first, and the plan said nothing of either: the records
 * they had not masked kept their values, in an environment said applied.
 */

import type { MaskingWaiting } from '@sandforge/shared';

import { byHowTheyEnded, maskingsInWords } from '../../../src/modules/dataops/maskingsWaiting.js';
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
 * The maskings that wait beside the run the plan is of, then those that go on
 * in another process, that run among them, in words that name no value of a
 * filter: the plan goes in a pipeline's log. The set the plan is refused for
 * is left to its refusal.
 */
export function maskingsLeftNotes(read: MaskingsLeftRead): string[] {
  const own = [read.checkpoint?.id, read.resumeRefusedRun, read.sliceSet?.setId];
  const kept = byHowTheyEnded(read.waiting ?? []);
  const isOther = ({ id, setId }: MaskingWaiting): boolean =>
    !own.includes(id) && (!setId || !own.includes(setId));
  const stopped = kept.stopped.filter(isOther);
  const on = kept.on.filter(({ setId }) => !setId || setId !== read.sliceSet?.setId);
  const oneGoesOn = on.length === 1;
  const left = (others: readonly MaskingWaiting[], how: string): string[] => {
    if (others.length === 0) return [];
    const one = others.length === 1;
    return [
      `${one ? 'a masking' : `${others.length} maskings`} of its store ${how}, asked for ` +
        `something else than this one: ${maskingsInWords(others)}. What ${one ? 'it' : 'each'} ` +
        'left keeps its values, unless another masking has gone over it since: carry it on, or ' +
        `give it up, with ${commandOf('dataops')} anonymize and the resource's store, --resume ` +
        'or --abandon <its id>',
    ];
  };
  return [
    ...left(stopped, `stopped before ${stopped.length === 1 ? 'its' : 'their'} end`),
    ...left(kept.ended.filter(isOther), 'ended with something left'),
    ...(on.length > 0
      ? [
          `${oneGoesOn ? 'a masking of its store goes' : `${on.length} maskings of its store go`} ` +
            `on in another process: ${maskingsInWords(on)}. What ` +
            `${oneGoesOn ? 'it has' : 'they have'} not masked yet keeps its values: plan again ` +
            `once ${oneGoesOn ? 'it has' : 'they have'} ended`,
        ]
      : []),
  ];
}
