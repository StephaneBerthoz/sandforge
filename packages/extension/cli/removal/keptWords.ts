import { heldUnreadOf, type ForgeUndoObjectResult } from '@sandforge/shared';
import { INCLUDE_CHANGED_WORDS } from '../../src/modules/forge/cloneRunRemovals.js';
import { ownOptionWords } from '../relayWords.js';
import { keptOnceChangedAgain, redatedByAutomationLines } from './redatedByAutomation.js';

/**
 * What a removal says of the records it keeps, and why, in the same words
 * whatever wrote them: a clone, a sync, a seed (`run`), a frozen dataset's
 * load, a checkpoint's replay, a rewind.
 */

/**
 * Of one object's records, those a removal keeps for records that stay, with
 * what these are, and apart those it keeps as the org would not say all that
 * hangs from them; empty for none. Kept for neither, its reasons say why.
 */
export function keptForThoseThatStay(
  object: Partial<Pick<ForgeUndoObjectResult, 'keptDependents' | 'heldBy' | 'heldUnread'>>,
): string {
  const { keptDependents = 0, heldBy = [] } = object;
  const unread = heldUnreadOf(object);
  const held = keptDependents - unread;
  const by = heldBy.length > 0 ? ` for records that stay (${heldBy.join(', ')})` : '';
  return [
    held > 0 ? `${held} kept${by}` : '',
    unread > 0
      ? `${unread} kept (what hangs from ${unread === 1 ? 'it' : 'them'} could not be read)`
      : '',
  ]
    .filter(Boolean)
    .join(', ');
}

/** What a removal says of an object's records it keeps for others: `heldLines`. */
type HeldObject = Partial<
  Pick<
    ForgeUndoObjectResult,
    | 'keptDependents'
    | 'heldBy'
    | 'heldUnread'
    | 'heldByAutomation'
    | 'heldByRefused'
    | 'refusedHolders'
  >
>;

/**
 * What takes the records a removal keeps for records that stay: said by its
 * counts alone, "2 kept, records that stay depend on them" left its reader
 * with neither what these were nor a way on. Those only the target's
 * automation likely holds are said apart, with the sweep that takes what
 * holds them (`automationHeldLines`). Those kept unread are left out: the
 * option reads what hangs from them as the removal did, and keeps them too,
 * while it takes what others changed elsewhere.
 *
 * Those that go with a record of the run the org refused are sent to that
 * refusal (`heldByRefused`): the option takes none of them. Live, an order
 * the org would not give back to a draft kept its items, prices and products,
 * and the same removal with the option it advised kept them again.
 *
 * @param of - What wrote them, as its command calls it.
 * @param kept - `kept` once the removal ran, `would be kept` of its preview.
 * @param includeChanged - Whether the removal took what changed since too: the
 *   option is then not offered.
 */
export function heldLines(
  objects: readonly HeldObject[],
  {
    of = 'run',
    kept = 'kept',
    includeChanged = false,
  }: { of?: string; kept?: 'kept' | 'would be kept'; includeChanged?: boolean } = {},
): string[] {
  return [
    ...(includeChanged ? [] : heldForOthersLines(objects, of, kept)),
    ...heldByRefusedLines(objects, { of, kept, includeChanged }),
  ];
}

/** Of `heldLines`, those records that stay hold, which the option takes with them. */
function heldForOthersLines(objects: readonly HeldObject[], of: string, kept: string): string[] {
  // Held by nothing it names, a record is kept for another reason, said by its object.
  const heldOf = (o: HeldObject): number =>
    (o.heldBy ?? []).length === 0
      ? 0
      : (o.keptDependents ?? 0) -
        heldUnreadOf(o) -
        (o.heldByAutomation ?? 0) -
        (o.heldByRefused ?? 0);
  const held = objects.filter((o) => heldOf(o) > 0);
  const count = held.reduce((n, o) => n + heldOf(o), 0);
  if (count === 0) return [];
  const by = [...new Set(held.flatMap((o) => o.heldBy ?? []))].join(', ');
  return [
    `${count} record(s) of the ${of} ${kept} for records that stay (${by}): ` +
      `${ownOptionWords('--include-changed', 'removal')} deletes them, with what was added or ` +
      `changed under them since the ${of}; one that a record older than the ${of} hangs from ` +
      'stays',
  ];
}

/** Of `heldLines`, those kept with a record of the run the org refused, and where its way out is said. */
function heldByRefusedLines(
  objects: readonly HeldObject[],
  { of, kept, includeChanged }: { of: string; kept: string; includeChanged: boolean },
): string[] {
  const count = objects.reduce((n, o) => n + (o.heldByRefused ?? 0), 0);
  if (count === 0) return [];
  const by = [...new Set(objects.flatMap((o) => o.refusedHolders ?? []))].join(', ');
  const preview = kept !== 'kept';
  const option = ownOptionWords('--include-changed', 'removal');
  return [
    `${count} record(s) of the ${of} ${kept}, as they go with records of the ${of} the org ` +
      `${preview ? 'would refuse' : 'refused'} (${by}): ` +
      (includeChanged ? '' : `${option} ${preview ? 'would delete' : 'deletes'} none of them; `) +
      `settle what is said under ${by}, then run the removal again`,
  ];
}

/** Of one object's records a removal keeps for a change since the run, those the org may alone have dated anew. */
export type KeptAsChanged = Pick<
  ForgeUndoObjectResult,
  'keptChanged' | 'keptRedated' | 'keptChangedDuring'
>;

/**
 * Of one object's records, those a removal keeps as changed since the run, and
 * apart those changed while it was still writing and those only dated anew.
 *
 * @param of - What wrote them, as its command calls it.
 * @param kept - What is said of them: a value given back, `left as they are`.
 */
export function keptAsChangedWords(
  { keptChanged, keptRedated = 0, keptChangedDuring: during = 0 }: KeptAsChanged,
  of = 'run',
  kept = 'kept',
): string[] {
  const changed = keptChanged - keptRedated - during;
  return [
    changed > 0 ? `${changed} ${kept}, changed since the ${of}` : '',
    during > 0
      ? `${during} ${kept}, changed by someone else while the ${of} was still writing`
      : '',
    keptRedated > 0 ? `${keptRedated} ${kept}, dated anew since the ${of}` : '',
  ];
}

/**
 * Why the records only dated anew stay, and what takes them: said to be
 * changed since the run, an order nobody had touched, whose items a call of
 * the killed clone went on to write, sent its reader after a change there was
 * none of.
 */
export function redatedLines(
  { keptRedated = 0 }: Pick<KeptAsChanged, 'keptRedated'>,
  of = 'run',
): string[] {
  if (keptRedated === 0) return [];
  const [dated, them] = keptRedated === 1 ? ['it', 'it'] : [`${keptRedated} of them`, 'them'];
  return [
    `      the org dated ${dated} anew as the user the ${of} wrote as, as a call or an ` +
      `automation that ends late does: whether someone changed ${them} too cannot be told, and ` +
      `${ownOptionWords('--include-changed', 'removal')} deletes ${them}`,
  ];
}

/**
 * What goes from under the records kept as changed since the run: said to
 * stay, an order in Draft lost unsaid the lines the run had written under it.
 */
export function underKeptLines(
  {
    keptChanged,
    takenUnderKept: taken,
  }: Pick<ForgeUndoObjectResult, 'keptChanged' | 'takenUnderKept'>,
  goes: 'goes' | 'went',
  of = 'run',
): string[] {
  if (!taken) return [];
  const deleted = goes === 'goes' ? 'is deleted' : 'was deleted';
  return [
    `      what the ${of} wrote under ${keptChanged === 1 ? 'it' : 'them'} ${deleted} all the same: ` +
      `${taken.count} record(s) (${taken.objects.join(', ')})`,
  ];
}

/**
 * Of one object's records, those that go from under a record of another part
 * of the run changed since that part: its own removal keeps it, without them.
 */
export function underOtherPartsLines(
  { takenUnderOtherParts: taken }: Pick<ForgeUndoObjectResult, 'takenUnderOtherParts'>,
  goes: 'goes' | 'went',
  of = 'run',
): string[] {
  if (!taken) return [];
  const [hang, are] = goes === 'goes' ? ['hang', 'are'] : ['hung', 'were'];
  return [
    `      ${taken.count} of them ${hang} from record(s) of another part of the ${of} changed ` +
      `since it, and ${are} deleted all the same: ${taken.objects.join(', ')}`,
  ];
}

/**
 * What a removal takes and leaves of one object beside its counts, a line
 * each: the records dated anew it keeps, those whose last change it reads as
 * the target's automation's, and what goes from under those it keeps, or
 * from under those of the run's other parts changed since.
 *
 * @param goes - `went` once the removal ran, `goes` of its preview.
 */
export function keptLines(
  object: Pick<
    ForgeUndoObjectResult,
    | 'keptChanged'
    | 'keptRedated'
    | 'redatedByAutomation'
    | 'takenUnderKept'
    | 'takenUnderOtherParts'
  >,
  named: (userId: string) => string,
  goes: 'goes' | 'went',
  of = 'run',
): string[] {
  return [
    ...redatedLines(object, of),
    ...redatedByAutomationLines(object.redatedByAutomation, named, of),
    ...underKeptLines(object, goes, of),
    ...underOtherPartsLines(object, goes, of),
  ];
}

/** What keeps a record a preview read as the automation's, once it read one so; nothing otherwise. */
export function keepAutomationsLines(
  objects: ReadonlyArray<Pick<ForgeUndoObjectResult, 'redatedByAutomation'>>,
  of = 'run',
): string[] {
  return objects.some((object) => object.redatedByAutomation) ? [keptOnceChangedAgain(of)] : [];
}

/** What `sync --help` says, under `--include-changed`, of what goes without it though someone may have changed it. */
export const CHANGED_RULE_HELP = `                         Deleted without it, or given back their values from
                         before the run, read as the target's automation:
                         what a user changed as the run wrote, or within 10 s
                         of being created once it had ended, who changed nearly
                         all it wrote, or nearly all of one object as it wrote
                         it. --preview names that user; to keep one of those
                         records, change any field of it before the removal.
                         A record changed by hand as the run was writing,
                         signed in as the user it writes as, cannot be told
                         from what the run wrote: it is deleted, or gets its
                         values back, with the rest, and nothing counts it.`;

/**
 * What a removal keeps and takes of what someone changed, said with its plan
 * before it deletes: its rule, and the option that takes the rest.
 *
 * @param preview - What says how many beforehand, where the command has one.
 * @param givesBack - Whether what wrote them wrote over records too, which
 *   the removal gives their values from before back: a Sync run's.
 * @param deletes - Whether it has any record to delete: one that has none
 *   gives values back alone, and takes nothing from under a record that stays.
 * @param sameUser - Whether what the user it wrote as changed by hand
 *   meanwhile goes with it, uncounted: a Sync run's, which may write again
 *   what it created until its end.
 */
export function changedRuleLines(
  includeChanged: boolean,
  {
    of = 'run',
    preview = '--preview',
    givesBack = false,
    deletes = true,
    sameUser = false,
  }: {
    of?: string;
    preview?: string;
    givesBack?: boolean;
    deletes?: boolean;
    sameUser?: boolean;
  } = {},
): string[] {
  if (includeChanged) {
    if (!deletes)
      return [`records changed since the ${of} get their values from before it back too`];
    const words =
      of === 'run' ? INCLUDE_CHANGED_WORDS : INCLUDE_CHANGED_WORDS.replace('the run', `the ${of}`);
    return [
      givesBack
        ? `${words}; those the ${of} wrote over get their values from before it back`
        : words,
    ];
  }
  const option = ownOptionWords('--include-changed', 'removal');
  const changed = `records changed since the ${of}, or by someone else while it was still writing,`;
  const givenBack = `gives them back their values from before the ${of}`;
  const goes = !deletes
    ? 'gets its values back with the rest'
    : givesBack
      ? 'is deleted, or gets its values back, with the rest'
      : 'is deleted with the rest';
  return [
    deletes
      ? `${changed} stay, as do those records added since depend on (${option} deletes ` +
        `them${givesBack ? `, or ${givenBack}` : ''})`
      : `${changed} stay as they are (${option} ${givenBack})`,
    `what a user changed who changed nearly all the ${of} wrote, or nearly all of one object ` +
      `as the ${of} wrote it, is read as the target's automation, and is deleted` +
      `${givesBack ? ', or gets its values back' : ''} (${preview} counts it and names that user)`,
    ...(sameUser
      ? [
          `a record changed by hand as the ${of} was writing, signed in as the user it writes as, ` +
            `cannot be told from what the ${of} wrote: it ${goes}`,
        ]
      : []),
    ...(deletes
      ? [
          `what the ${of} wrote under a record that stays is deleted all the same, but for the lines ` +
            `of an order or a contract that is activated (${preview} counts it)`,
        ]
      : []),
  ];
}
