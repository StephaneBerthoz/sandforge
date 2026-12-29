/**
 * What every act that puts records back tells the maskings left stopped.
 *
 * `restoredRuns.ts` says what a masking that stopped does with a record put
 * back: its resume masks it again, or its place is forgotten. Each act that
 * gives values back writes through what is made here, so that none leaves a
 * record in clear behind a resume that says it is done: a DataOps restore, a
 * rewind and its undo, the removal of a Sync run, the undo of an emptying,
 * from the page and from the command line.
 */

import type { MaskedAside } from '../checkpoint/dataChangeMarks.js';
import type { DataOpsVoice } from './dataOpsAutomation.js';
import { tellingRuns, type MaskingNotice, type RunsPutBack } from './restoredRuns.js';

/** The maskings left stopped an act tells: a window's, those of a store of the command line, or both. */
export type MaskingsTold = Pick<
  RunsPutBack,
  | 'before'
  | 'beforeUndelete'
  | 'beforeCreate'
  | 'goneThrough'
  | 'madeAgain'
  | 'rehearsed'
  | 'touched'
  | 'sentence'
  | 'lines'
  | 'notices'
>;

/** The maskings of several stores, told as one. */
export function everyMaskingTold(
  stores: ReadonlyArray<MaskingsTold | undefined>,
): MaskingsTold | undefined {
  const all = stores.filter((store) => store !== undefined);
  if (all.length < 2) return all[0];
  const each = async (tell: (store: MaskingsTold) => Promise<void>): Promise<void> => {
    for (const store of all) await tell(store);
  };
  const lines: MaskingsTold['lines'] = (voice, onCommandLine) => [
    ...new Set(all.flatMap((store) => store.lines(voice, onCommandLine))),
  ];
  return {
    before: (...told) => each((store) => store.before(...told)),
    beforeUndelete: (...told) => each((store) => store.beforeUndelete(...told)),
    beforeCreate: (...told) => each((store) => store.beforeCreate(...told)),
    goneThrough: (heldAt) => [...new Set(all.flatMap((store) => store.goneThrough(heldAt)))],
    madeAgain: (ids) => {
      for (const store of all) store.madeAgain(ids);
    },
    rehearsed: (inClear) => all.flatMap((store) => store.rehearsed(inClear)),
    get touched() {
      return all.some((store) => store.touched);
    },
    lines,
    notices: () => [
      ...new Map(
        all.flatMap((store) => store.notices()).map((notice) => [JSON.stringify(notice), notice]),
      ).values(),
    ],
    sentence: (voice, onCommandLine) =>
      lines(voice, onCommandLine)
        .map((line) => `; ${line}`)
        .join(''),
  };
}

/** What an act that gives values back writes the org through. */
export interface Telling<Org> {
  org: Org;
  undelete: (ids: string[]) => Promise<unknown>;
  /** Told of the records about to come back with those an undelete names, which it does not name. */
  alongside?: (ids: readonly string[]) => Promise<void>;
}

/**
 * What an act writes the org through, the maskings left stopped there told of
 * each record before it is put back; the org as it is when none is given.
 *
 * @param heldAt - An instant the values it puts back were held at, or read
 *   after, on this machine's clock: a masking that did nothing since had left
 *   them as they are, masked or to come.
 * @param aside - What the act leaves in the recycle bin of the fields masked
 *   since, when it sets them aside.
 */
export function tellingMaskings<Org extends Parameters<typeof tellingRuns>[1]>(
  maskings: MaskingsTold | undefined,
  org: Org,
  undelete: (ids: string[]) => Promise<unknown>,
  { heldAt, aside }: { heldAt?: string; aside?: MaskedAside } = {},
): Telling<Org> {
  if (!maskings) return { org, undelete };
  return {
    ...tellingRuns(maskings, org, undelete, aside, heldAt),
    alongside: (ids) => maskings.beforeUndelete(ids, undefined, heldAt),
  };
}

/** What an act says of the maskings it told, a sentence each. */
export function maskingsSaid(
  maskings: MaskingsTold | undefined,
  voice: DataOpsVoice | undefined,
  onCommandLine: boolean,
): string[] {
  return (maskings?.lines(voice, onCommandLine) ?? []).map(
    (line) => `${line.charAt(0).toUpperCase()}${line.slice(1)}.`,
  );
}

/** The same for a notification of the window: each sentence, and what the panel words it by. */
export function maskingsNotified(
  maskings: MaskingsTold | undefined,
  voice: DataOpsVoice | undefined,
): Array<MaskingNotice & { message: string }> {
  const said = maskingsSaid(maskings, voice, false);
  return (maskings?.notices() ?? []).map((notice, at) => ({ message: said[at] ?? '', ...notice }));
}
