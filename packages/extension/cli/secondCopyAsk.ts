/**
 * What a clone and an Autopilot run say, and ask, before they write again
 * records an earlier run between the same two orgs already copied, its copies
 * still in the target: the last run that made them, and those before it that
 * left more, when each started, how many are there, and the two ways out —
 * delete their records first, or go on.
 *
 * Neither said it, on a dry run or on a run: the same line given twice left
 * two of each record, which only the target's duplicate rules, where it had
 * some, gave a hint of.
 *
 * At a terminal it is a question; where nobody is there to answer, and in a
 * dry run, it is a refusal, `SECOND_COPY_UNCONFIRMED`, which
 * `--accept-second-copy` lifts. Records that only come with those asked for —
 * a product two opportunities name — are said, and stop nothing.
 */

import type { EarlierCopies, EarlierRunCopies, EarlierRunsUnread } from '@sandforge/shared';
import { RUN_CANCELLED } from '../src/modules/forge/forgeAudit.js';
import { commandOf, typedWord } from './invocation.js';
import { confirm, type PromptStreams } from './prompt.js';
import type { RunRefusal } from './runRefused.js';

/** The flag that answers the question where none is asked. */
export const ACCEPT_SECOND_COPY = '--accept-second-copy';

/** The code of the refusal of a run nobody answers for. */
export const SECOND_COPY_UNCONFIRMED = 'SECOND_COPY_UNCONFIRMED';

/** Why a run stops there: refused, declined at its question, or stopped by a Ctrl-C as it waited. */
export type SecondCopyStopCode = typeof SECOND_COPY_UNCONFIRMED | typeof RUN_CANCELLED | 'DECLINED';

/** What a line that takes {@link ACCEPT_SECOND_COPY} reads of it. Absent unless given. */
export interface SecondCopyArgs {
  acceptSecondCopy?: true;
}

/** {@link SecondCopyArgs} of a line. */
export function secondCopyArgsOf(args: readonly string[]): SecondCopyArgs {
  return args.includes(ACCEPT_SECOND_COPY) ? { acceptSecondCopy: true } : {};
}

/** The run that is about to write, as its words name it. */
export interface SecondCopyRun extends SecondCopyArgs {
  /** What it calls itself: "clone", "Autopilot run". */
  name: 'clone' | 'Autopilot run';
  source: string;
  target: string;
}

/**
 * The line that shows what deletes the records of a run kept in `file`: a
 * clone's journal, or an Autopilot run's file, which is a Sync run's.
 *
 * @param sweeps - Whether the run sent records no answer came for: its file
 *   names none of them, and the list of its sweep shows them with the rest.
 */
export function takeBackLine(
  tool: 'clone' | 'sync',
  file: string,
  target: string,
  sweeps = false,
): string {
  return (
    `${commandOf(tool)} --remove ${typedWord(file)} --target ${typedWord(target)} ` +
    (sweeps ? '--sweep-list' : '--preview')
  );
}

const dated = (iso: string): string =>
  Number.isNaN(Date.parse(iso))
    ? iso
    : `${new Date(iso).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

const counted = (objects: EarlierRunCopies['objects']): string =>
  objects.map(({ objectApiName, count }) => `${objectApiName} (${count})`).join(', ');

/** What the earlier run left in `org`, for certain and perhaps: `and` between the two. */
function leftIn(org: string, { objects, mayHold = [] }: EarlierLeft): string {
  return [
    ...(objects.length > 0 ? [`created some still in ${org}: ${counted(objects)}`] : []),
    ...(mayHold.length > 0
      ? [`got no answer for ${counted(mayHold)} it sent, which ${org} may hold`]
      : []),
  ].join(', and ');
}

/** What this module says of an earlier run's records. */
type EarlierLeft = Pick<EarlierRunCopies, 'objects' | 'mayHold'>;

/** The runs told, the newest first. */
const runsOf = (copies: Omit<EarlierCopies, 'asked'>): EarlierRunCopies[] => [
  copies,
  ...(copies.olderRuns ?? []),
];

/** The same, as a plan of an environment notes it of a clone it runs beside earlier ones. */
export function secondCopyNote(copies: Omit<EarlierCopies, 'asked'>): string {
  return runsOf(copies)
    .map(({ startedAt, objects, mayHold = [] }, index) =>
      [
        `${index === 0 ? 'the last clone of these records between the two orgs' : 'an earlier one'}, ` +
          `started ${dated(startedAt)}`,
        [
          ...(objects.length > 0
            ? [`left copies still in the org, which are there twice then: ${counted(objects)}`]
            : []),
          ...(mayHold.length > 0
            ? [
                `got no answer for ${counted(mayHold)} it sent: the org may hold them, and has ` +
                  'them twice then',
              ]
            : []),
        ].join('; '),
      ].join(', '),
    )
    .join('; ');
}

/** What the earlier runs left, each with its date, and that this one makes it again. */
function foundWords(copies: EarlierCopies, { name, source, target }: SecondCopyRun): string {
  const [last, ...older] = runsOf(copies);
  return [
    `The last ${name} from ${source} to ${target} that wrote these records, started ` +
      `${dated(last.startedAt)}, ${leftIn(target, last)}.`,
    ...older.map(
      (run) => `An earlier one, started ${dated(run.startedAt)}, ${leftIn(target, run)}.`,
    ),
    'This one inserts them again.',
    ...[last, ...older].flatMap(({ startedAt, unread }) =>
      unread === undefined
        ? []
        : [
            `Counted from what ${older.length === 0 ? 'that run' : `the one started ${dated(startedAt)}`} ` +
              `kept: ${target} could not be asked (${unread}).`,
          ],
    ),
  ].join(' ');
}

/** What deletes one run's records, and that its line first lists those it got no answer for. */
const deletedBy = ({ takeBack, mayHold }: EarlierRunCopies): string | undefined =>
  takeBack === undefined || !mayHold
    ? takeBack
    : `${takeBack} lists them, and --sweep in place of --sweep-list deletes them`;

/** The way that leaves no second copy: of several runs, each with its own line. */
function deletedFirst(copies: EarlierCopies): string {
  const runs = runsOf(copies);
  const lines = runs.flatMap((run) => {
    const line = deletedBy(run);
    if (line === undefined) return [];
    return runs.length === 1 ? [line] : [`for the one started ${dated(run.startedAt)}, ${line}`];
  });
  return (
    `Delete ${runs.length === 1 ? "that run's records" : 'the records of those runs'} first to ` +
    `leave no second copy${lines.length === 0 ? '' : `: ${lines.join('; ')}`}`
  );
}

/**
 * What a run says of the copies whatever becomes of its question: nothing
 * when its refusal says it, or when there is none.
 */
export function secondCopyLines(copies: EarlierCopies | undefined, run: SecondCopyRun): string[] {
  if (!copies || (copies.asked && !run.acceptSecondCopy)) return [];
  return [
    `${foundWords(copies, run)} ` +
      (copies.asked ? `${ACCEPT_SECOND_COPY} accepts it.` : `${deletedFirst(copies)}.`),
  ];
}

/** What a run says of those before it that could not be read, and goes on: `path` as its sentence names it. */
export function earlierRunsUnreadLine(
  runs: 'clones' | 'Autopilot runs',
  { path, reason }: EarlierRunsUnread,
): string {
  return (
    `earlier ${runs}: ${path} could not be read (${reason}), so whether one already copied ` +
    'these records is not known: if one did, they are there twice once this one wrote them.'
  );
}

/** Where a run stands when it comes to its first write. */
export interface SecondCopyAt {
  /** The JSON is a script's, which answers no question; `--yes` answers another one. */
  json: boolean;
  /** It writes nothing and asks nothing: it says what a run would be refused for. */
  dryRun?: boolean;
  /** Whether the run is refused already: nothing is asked of it at a terminal. */
  refused?: boolean;
  streams?: PromptStreams;
  stopped?: AbortSignal;
}

/**
 * Ask it of a run about to write, or refuse it where nobody answers.
 *
 * @returns Why the run goes no further, or nothing when it may.
 */
export async function secondCopyStop(
  copies: EarlierCopies | undefined,
  run: SecondCopyRun,
  at: SecondCopyAt,
): Promise<(RunRefusal & { code: SecondCopyStopCode }) | undefined> {
  if (!copies?.asked || run.acceptSecondCopy) return undefined;
  const terminal = (at.streams?.input ?? process.stdin).isTTY === true;
  if (at.json || at.dryRun || !terminal) {
    return {
      code: SECOND_COPY_UNCONFIRMED,
      message:
        `${foundWords(copies, run)} ${deletedFirst(copies)}; or give ${ACCEPT_SECOND_COPY} ` +
        'to write a second copy of them.',
    };
  }
  if (at.refused) return undefined;
  const goes = await confirm(
    `${foundWords(copies, run)} ${deletedFirst(copies)}. Write a second copy of them now?`,
    at.streams,
    at.stopped,
  );
  if (at.stopped?.aborted) {
    return {
      code: RUN_CANCELLED,
      message: 'The run was stopped before its first write: nothing was written.',
    };
  }
  return goes ? undefined : { code: 'DECLINED', message: 'Nothing was written.' };
}

/**
 * What the help of a run that inserts says of the flag, on the lines above its
 * next option. A clone's `--yes` answers its own question, not this one.
 */
export function secondCopyHelp(run: 'run' | 'clone'): string {
  return `  --accept-second-copy   write although the last ${run} between the two orgs,
                         as this machine keeps it, created copies of these
                         records that are still in the target: written again,
                         they are there twice. Without it the ${run} asks at
                         a terminal, and is refused with --json${
                           run === 'clone' ? ', --yes' : ''
                         } or
                         elsewhere, exit 1 (SECOND_COPY_UNCONFIRMED), nothing
                         written; --dry-run says it     (default: off)
`;
}
