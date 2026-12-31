/**
 * What `sandforge dataops anonymize` says of the maskings that stopped short:
 * why no resume carries one on, what a resume leaves that a run would mask
 * today, those that wait beside the one its line names, each with the lines
 * that end it, and the question asked before one is given up.
 */

import {
  ANONYMIZE_EVERYTHING_FLAG,
  AUTO_PERSONAL_TEMPLATE_ID,
  type DataOpsAnonymizeCoverageResponse,
  type MaskingResumeObject,
  type MaskingUnanswered,
  type MaskingWaiting,
  filterInWords,
  valuesToType,
} from '@sandforge/shared';

import {
  byHowTheyEnded,
  leftInWords,
  reachedItsEnd,
  type KeptMasking,
  type ToGiveUp,
} from '../src/modules/dataops/maskingsWaiting.js';
import { NOTHING_TO_RESUME } from '../src/modules/dataops/resumeOffer.js';
import { stoppedWhen } from '../src/modules/dataops/stoppedRun.js';
import { setReached } from '../src/modules/dataops/slices/backupSet.js';
import { slicesReachedWords } from '../src/modules/dataops/slices/slicesReached.js';
import { unansweredAside, unansweredSentence } from '../src/modules/dataops/unansweredMasking.js';
import { commandOf, typedWord } from './invocation.js';
import { relayedBy } from './relayWords.js';
import type { RunRefusal } from './runRefused.js';

/** What a coverage says of the last run, and of the set of slices left open. */
export type CoveredLastRun = Partial<
  Pick<
    DataOpsAnonymizeCoverageResponse['payload'],
    'checkpoint' | 'resumeRefused' | 'resumeRefusedCode' | 'stoppedRun' | 'sliceSet'
  >
>;

/**
 * Why a resume finds nothing to carry on, under the code it is refused with:
 * a set of slices open for another request; what the handler read of the last
 * run, when it says that where the store holds it stopped is not where the org
 * stands, or that the org would refuse the resume; a run that stopped and was
 * asked for something else; or no run that stopped.
 */
export function resumeRefusal(
  coverage: CoveredLastRun,
  of: { org: string; storeDir: string },
): RunRefusal {
  const { sliceSet, resumeRefused, stoppedRun } = coverage;
  if (resumeRefused !== undefined) {
    return { code: coverage.resumeRefusedCode ?? NOTHING_TO_RESUME, message: resumeRefused };
  }
  if (sliceSet !== undefined) {
    return {
      code: NOTHING_TO_RESUME,
      message:
        `There is nothing to resume for this object and filter: set ${sliceSet.setId} of this ` +
        `template is open on ${of.org}, its run given another object or filter. Its own ` +
        `line with --resume masks the rest, and --abandon ${sliceSet.setId} gives it up.`,
    };
  }
  if (stoppedRun !== undefined) {
    return {
      code: NOTHING_TO_RESUME,
      message:
        `There is nothing to resume for this object, filter and rules: run ${stoppedRun.id} of ` +
        `this template, which stopped ${stoppedRun.rebuilt ? 'after' : 'at'} ` +
        `${stoppedRun.savedAt}, was given others. Its own line ` +
        'with --resume carries it on while the rules are those it was given, --abandon ' +
        `${stoppedRun.id} gives it up, and this line without --resume masks every record it ` +
        'selects.',
    };
  }
  return {
    code: NOTHING_TO_RESUME,
    message:
      'There is nothing to resume: no run of this template, object and filter stopped short ' +
      `in ${of.storeDir}.`,
  };
}

/**
 * What a resume of the automatic template leaves as it is: the personal
 * fields the org gives now that the run which stopped did not mask, so did
 * not keep the values of. None for a template of its own rules.
 */
export function recognizedSinceLines(checkpoint: CoveredLastRun['checkpoint']): string[] {
  const fields = checkpoint?.recognizedSince ?? [];
  const lines: string[] = [];
  if (fields.length > 0) {
    lines.push(
      `    left as they are by a resume, personal in the org since that run began: ` +
        `${fields.join(', ')}. The same line without --resume masks them, on every record`,
    );
  }
  if (checkpoint?.recognizedSinceUnread !== undefined) {
    lines.push(
      '    whether the org has personal fields that run did not mask is not known: ' +
        checkpoint.recognizedSinceUnread,
    );
  }
  return lines;
}

/**
 * That the run a resume carries on stopped, or ended, and when. Killed, it
 * left no time but one it was seen at, the one it began at at worst: its
 * place, made again, is dated by it, and said as the time it stopped it was
 * wrong. One that read every record, and was refused some, ended; one a stop
 * came to as it deleted the field history of what it had masked did not.
 */
export function resumedEndedWhen({
  savedAt,
  rebuilt,
  historyStopped,
  objects,
}: Pick<NonNullable<CoveredLastRun['checkpoint']>, 'savedAt' | 'rebuilt' | 'historyStopped'> & {
  objects?: ReadonlyArray<Partial<MaskingResumeObject>>;
}): string {
  const ended =
    !rebuilt &&
    !historyStopped &&
    !!objects?.length &&
    objects.every((o) => o.done && !o.toReadBack && !o.putBack);
  return `${ended ? 'ended' : 'stopped'} ${rebuilt ? 'after' : 'at'} ${savedAt}`;
}

/** Where a line was typed: the org, and the store when the line names one. */
export interface WaitingOf {
  org: string;
  /** The store, when it is not the default one. */
  store?: string;
}

/**
 * The records a masking addresses and left, in a line: its filter without the
 * values it compares with, which the line that carries it on holds whole.
 */
function waitingWords(one: MaskingWaiting): string {
  const objects = one.objects.join(', ') || 'objects not kept';
  const filter =
    one.where !== undefined
      ? ` where ${filterInWords(one.where)}`
      : one.filterUnknown
        ? ', its filter not kept'
        : '';
  const template = one.templateName ?? 'a template deleted since';
  return `${objects}${filter}, with ${template}${leftInWords(one)}${unansweredAside(one.unanswered)}`;
}

/** Why no line carries one on, where none does. */
function noLineWords(one: MaskingWaiting): string {
  switch (one.notResumed) {
    case 'rulesChanged':
      return 'the rules of its template changed since: the same line without --resume masks every record again';
    case 'templateGone':
      return 'its template is no longer kept: only a new run masks what it left';
    case 'noPlace':
      return 'nothing kept of it says where it stopped: the same line without --resume masks every record again';
    case 'snapshotGone':
      return 'the snapshot its resume reads is not kept: the same line without --resume masks every record again';
    case 'otherOrg':
      return 'it masked another org, a sandbox refreshed since: once it is given up, the same line without --resume masks every record';
    default:
      return 'its own line, with --resume';
  }
}

/**
 * The maskings of the org that wait, each with what it was given and the lines
 * that end it, whole: `--resume` of its own line, and `--abandon` of its id.
 *
 * @param waiting - Those to list.
 * @param of - What each line names beside.
 */
export function waitingLines(waiting: readonly MaskingWaiting[], of: WaitingOf): string[] {
  const store = of.store !== undefined ? ` --store ${typedWord(of.store)}` : '';
  const start = `${commandOf('dataops')} anonymize --org ${of.org}`;
  return waiting.flatMap((one) => {
    const id = one.setId ?? one.id;
    const when = stoppedWhen({ at: one.stoppedAt, after: one.stoppedAfter });
    const name = one.setId !== undefined ? `set ${one.setId}` : `run ${one.id}`;
    if (one.goesOn) return [`  ${name} goes on: ${waitingWords(one)}`];
    const { resume } = one;
    const historyAlone = one.left === 0 && one.historyOf !== undefined;
    const template =
      one.templateId === AUTO_PERSONAL_TEMPLATE_ID
        ? ` ${ANONYMIZE_EVERYTHING_FLAG}`
        : ` --template ${typedWord(one.templateId)}`;
    // The line takes one object: one of several, named by a pipeline's step, has none.
    const typed = resume && (resume.objects === undefined || resume.objects.length === 1);
    // Relayed into the log of a job, the line is not typed from there.
    const relayed = relayedBy() !== undefined;
    const where = resume?.where;
    const carriedOn = typed
      ? start +
        template +
        (resume.objects ? ` --object ${typedWord(resume.objects[0] ?? '')}` : '') +
        (where !== undefined
          ? ` --where ${typedWord(relayed ? filterInWords(where) : where)}`
          : '') +
        `${store} --resume${relayed ? valuesToType(where ?? '') : ''}`
      : noLineWords(one);
    return [
      `  ${name}${when !== undefined ? `, ${one.wentToEnd ? 'ended' : 'stopped'} ${when}` : ''}: ` +
        waitingWords(one),
      `    ${historyAlone ? 'to delete them:  ' : 'to mask the rest:'} ${carriedOn}`,
      `    to give it up:    ${start} --abandon ${typedWord(id)}${store}`,
    ];
  });
}

/** {@link waitingLines} of those that go on, under a title of their own; none when none does. */
function goingOnLines(on: readonly MaskingWaiting[], of: WaitingOf, and = ''): string[] {
  if (on.length === 0) return [];
  const one = on.length === 1;
  return [
    `${one ? 'A masking' : `${on.length} maskings`} of ${of.org} ${one ? 'goes' : 'go'} on in ` +
      `another process${and}:`,
    ...waitingLines(on, of),
  ];
}

/**
 * {@link waitingLines} under what they are: those that stopped, those that
 * went to their end and left what the org refused, then those another process
 * still writes; none when there are none. Under one title, one that ran in
 * another terminal, or that had read every record, was said to have stopped.
 *
 * @param said - The maskings the line named, by their run or their set, which
 *   what refused it says already: one that goes on is left out, and those that
 *   stopped are not called others.
 */
export function othersWaitingLines(
  waiting: readonly MaskingWaiting[] | undefined,
  of: WaitingOf,
  said: readonly string[] = [],
): string[] {
  const all = waiting ?? [];
  const isSaid = ({ id, setId }: MaskingWaiting): boolean =>
    said.includes(id) || (setId !== undefined && said.includes(setId));
  const { stopped, ended, on } = byHowTheyEnded(all);
  const under = (ones: readonly MaskingWaiting[], how: string): string[] => {
    if (ones.length === 0) return [];
    const one = ones.length === 1;
    const others = !ones.some(isSaid);
    const what = one
      ? `${others ? 'Another' : 'A'} masking`
      : `${ones.length}${others ? ' other' : ''} maskings`;
    return [
      `${what} of ${of.org} ${how}, and ${one ? 'waits' : 'wait'}:`,
      ...waitingLines(ones, of),
    ];
  };
  return [
    ...under(stopped, `stopped before ${stopped.length === 1 ? 'its' : 'their'} end`),
    ...under(ended, 'ended with something left'),
    ...goingOnLines(
      on.filter((one) => !isSaid(one)),
      of,
    ),
  ];
}

/** The maskings a giving up came to, by their runs and their sets: those its refusal says. */
export function namedToGiveUp(found: ToGiveUp): string[] {
  const named = 'given' in found ? [found.given] : 'several' in found ? found.several : [];
  return named.flatMap(({ id, set }) => (set ? [id, set.setId] : [id]));
}

/**
 * {@link waitingLines} after a verification, which read the records of one
 * masking: what each that stopped left keeps its values, whatever it found and
 * unless another masking has gone over it since, and so does what one that
 * goes on has still to come to.
 */
export function leftBesideLines(waiting: readonly MaskingWaiting[], of: WaitingOf): string[] {
  const found = 'keeps its values, whatever is found here';
  const { stopped, ended, on } = byHowTheyEnded(waiting);
  const under = (ones: readonly MaskingWaiting[], how: string): string[] => {
    if (ones.length === 0) return [];
    const one = ones.length === 1;
    return [
      `${one ? 'A masking' : `${ones.length} maskings`} of ${of.org} ${how}, and what ` +
        `${one ? 'it' : 'they'} left ${found}, unless another masking has gone over it since:`,
      ...waitingLines(ones, of),
    ];
  };
  return [
    ...under(stopped, `stopped before ${stopped.length === 1 ? 'its' : 'their'} end`),
    ...under(ended, 'ended with something left'),
    ...goingOnLines(
      on,
      of,
      `, and what ${on.length === 1 ? 'it has' : 'they have'} not masked yet ${found}`,
    ),
  ];
}

/**
 * What is asked before a masking that stopped is given up: undefined while it
 * goes on.
 *
 * @param unanswered - Of the call it stopped during, when the org never answered it.
 */
export function giveUpQuestion(
  kept: KeptMasking,
  templateName: string,
  org: string,
  unanswered?: MaskingUnanswered,
): string | undefined {
  if (kept.goesOn !== undefined) return undefined;
  if (kept.set) {
    const { setId, lastActivityAt } = kept.set;
    return (
      `Give up set ${setId} of ${templateName} on ${org}, ` +
      `${slicesReachedWords(setReached(kept.set))}, last moved ${lastActivityAt}? Nothing ` +
      'more is masked and no resume carries it on; the records masked stay so, each slice ' +
      `with its snapshot, which --restore ${setId} puts back until the retention deletes them.` +
      unansweredSentence(unanswered)
    );
  }
  const when = stoppedWhen(kept);
  const run = kept.named
    ? `run ${kept.id} of ${templateName} on ${org}` +
      (when !== undefined ? `, ${reachedItsEnd(kept) ? 'ended' : 'stopped'} ${when}` : '')
    : `what was kept of a masking run of ${templateName} on ${org}, which does not read`;
  return (
    `Give up ${run}? No resume carries it on; what it masked stays masked, and the records it ` +
    `left keep their values until a run masks them.${unansweredSentence(unanswered)} Nothing is ` +
    'written to the org.'
  );
}
