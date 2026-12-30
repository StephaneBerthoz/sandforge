import type { ForgeRemovalSteps } from '@sandforge/shared';

/**
 * What the removal of a run writes. A run that only wrote over records
 * created none, and its removal deletes none: its preview, the heading of
 * what the target runs meanwhile and the refusal of an unconfirmed
 * `run_remove` all spoke of deletes that never came.
 */
export interface RemovalWrites {
  /** It brings back from the recycle bin records the run deleted. */
  bringsBack: boolean;
  /** It gives records the run wrote over their values from before back. */
  givesBack: boolean;
  /** It deletes records: those the run created, or what a sweep takes. */
  deletes: boolean;
}

/** What a removal of a run that only created records writes. */
export const DELETES_ALONE: RemovalWrites = { bringsBack: false, givesBack: false, deletes: true };

/** `parts`, in one sentence: "a", "a and b", "a, b and c". */
function listed(parts: readonly string[], last: 'and' | 'or' = 'and'): string {
  return parts.length < 2
    ? (parts[0] ?? '')
    : `${parts.slice(0, -1).join(', ')} ${last} ${parts[parts.length - 1]}`;
}

/** Of `words`, those of what the removal writes, in the order it writes. */
function saidOf(
  { bringsBack, givesBack, deletes }: RemovalWrites,
  words: { bringsBack: string; givesBack: string; deletes: string },
): string[] {
  return [
    ...(bringsBack ? [words.bringsBack] : []),
    ...(givesBack ? [words.givesBack] : []),
    ...(deletes ? [words.deletes] : []),
  ];
}

/** Whether the removal deletes, and does nothing else. */
const deletesAlone = ({ bringsBack, givesBack, deletes }: RemovalWrites): boolean =>
  deletes && !givesBack && !bringsBack;

/** What a removal's steps write, as {@link RemovalWrites} tells it. */
export function writesOfSteps(steps: ForgeRemovalSteps): RemovalWrites {
  const any = (names: readonly string[] | undefined): boolean => (names ?? []).length > 0;
  return {
    bringsBack: any(steps.bringBack),
    givesBack: any(steps.giveBack),
    deletes: any(steps.delete) || any(steps.setToDraft),
  };
}

/** What the removal does, after "as the removal": the heading of what the target runs meanwhile. */
export function asItWritesWords(writes: RemovalWrites): string {
  if (deletesAlone(writes)) return 'deletes the records';
  const said = saidOf(writes, {
    bringsBack: 'brings back records the run deleted',
    givesBack: 'gives back the values from before the run',
    deletes: 'deletes records',
  });
  return said.length > 0 ? listed(said) : 'writes';
}

/**
 * What a preview cannot tell, said with each: what the target's automation
 * does as the removal writes. What hangs from the records it deletes is read
 * as the removal reads it: unread, a preview counted to delete the items,
 * prices, products and account of an order changed by hand, which the removal
 * then kept.
 */
export function previewUnreadOf(writes: RemovalWrites): string {
  const as = saidOf(writes, {
    bringsBack: 'records are brought back',
    givesBack: 'values are given back',
    deletes: deletesAlone(writes) ? 'the records are deleted' : 'records are deleted',
  });
  const refuses = saidOf(writes, {
    bringsBack: 'bring back',
    givesBack: 'write',
    deletes: 'delete',
  });
  const others = deletesAlone(writes)
    ? 'deletes, keeps or creates other records'
    : 'changes, deletes or creates other records';
  return (
    `not read by a preview: what the target's automation does as ${listed(as)} — a trigger ` +
    `or a flow that ${others} — and what the org then refuses to ` +
    `${listed(refuses, 'or')} for a reason of its own`
  );
}

/** What the removal does, after "it", for whoever agrees to it before it runs. */
export function removalDoesWords(writes: RemovalWrites): string {
  const said = saidOf(writes, {
    bringsBack: 'brings back from the recycle bin the records the run deleted',
    givesBack: 'gives the records the run wrote over their values from before back',
    deletes: 'deletes the records the run created, into the recycle bin',
  });
  if (said.length === 0) return 'has nothing left of the run to delete or to give back';
  return writes.deletes ? listed(said) : `${listed(said)}, and deletes none`;
}
