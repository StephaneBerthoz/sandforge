/**
 * What the rewind to the checkpoint a run took first asks before it goes, said
 * beside the command that rewinds to it.
 *
 * The command names no flag that accepts something: a run printed
 * `rewind --org <org> --checkpoint <id>`, and it was refused as printed, for a
 * case the run had made under a contact it had made too. The run knows of it
 * as it takes the checkpoint: it says what would refuse that rewind, the flag
 * that lets it go, and what the flag accepts. The flag is never put in the
 * command, which would accept it unread.
 */

import {
  blindedBy,
  firedOnRemovalStepsOf,
  type ForgeTargetAutomation,
  type RunCheckpointRewindRuns,
  type RunCheckpointTaken,
  type RunCheckpointUndoCannot,
  type StillRunning,
} from '@sandforge/shared';
import { stagingAsks } from '../src/modules/checkpoint/stagingQuestion.js';

/** As many objects as a line names; the answer of `--json` names each. */
const NAMED_AT_MOST = 5;

/** What each line says of the flag it names, which no other line of a run does. */
const REFUSED_WITHOUT = 'that rewind is refused without';

/** What still runs of the target's automation as a run writes, with the read it was found in. */
export interface RunningAtTheGate extends Pick<StillRunning<unknown>, 'firing'> {
  /** The whole read, as the run's mute leaves it; absent when it could not be read. */
  automation?: Pick<ForgeTargetAutomation, 'objectsRead' | 'objects' | 'unread'>;
}

/**
 * What a rewind to a checkpoint of `objects` may run: what fires as records of
 * theirs are changed, deleted or brought back. The run read it and said only
 * what fires as it writes, so the command it printed was refused for a flow
 * that runs as a record is deleted.
 */
export function rewindRunsOf(
  { automation }: RunningAtTheGate,
  objects: readonly string[],
): RunCheckpointRewindRuns | undefined {
  if (!automation) return { objects: [], unread: true };
  const held = new Set(objects);
  const steps = { bringBack: objects, giveBack: objects, delete: objects };
  const runs = automation.objects.filter(
    (object) =>
      held.has(object.objectApiName) &&
      firedOnRemovalStepsOf({ objects: [object] }, steps).length > 0,
  );
  // It read the objects it writes; the checkpoint may hold what they write in turn.
  const read = new Set(automation.objectsRead);
  const unread = blindedBy(automation.unread) || objects.some((name) => !read.has(name));
  if (runs.length === 0 && !unread) return undefined;
  return {
    objects: runs.map(({ objectApiName }) => objectApiName),
    ...(unread ? { unread } : {}),
  };
}

/** What a rewind may run, as a line says it of `org`, up to the flags it asks. */
function runsWords(
  { objects, unread }: RunCheckpointRewindRuns,
  org: string,
  writer: string,
): string {
  if (objects.length === 0) return `what ${org} runs as ${writer} writes was not all read`;
  const more = objects.length - NAMED_AT_MOST;
  const named = objects.slice(0, NAMED_AT_MOST).join(', ');
  return (
    `${org} runs automation as records of ${named}${more > 0 ? ` and ${more} more object(s)` : ''} ` +
    `are changed, deleted or brought back${unread ? ', and what else it runs was not all read' : ''}`
  );
}

/** `words` as a sentence begins. */
const sentence = (words: string): string => `${words.charAt(0).toUpperCase()}${words.slice(1)}`;

/** When it is refused for it: what no object names may run, or not. */
const firesWords = ({ objects }: RunCheckpointRewindRuns): string =>
  objects.length === 0 ? 'when something does' : 'when it fires some';

/** When the records of an object are among those an undo could not bring back. */
function whenWords({ objectApiName, when, fields = [] }: RunCheckpointUndoCannot): string {
  switch (when) {
    case 'beforeParent':
      return `${objectApiName} records whose ${fields.join(' or ')} names a record it deletes too`;
    case 'otherAccount':
      return `${objectApiName} records of a contact to another account than its own`;
    case 'parentStays':
      return `${objectApiName} records whose parent record stays`;
  }
}

/** The records a rewind deletes for good, told by object. */
function undoCannotWords(undoCannot: readonly RunCheckpointUndoCannot[]): string {
  const more = undoCannot.length - NAMED_AT_MOST;
  return [
    ...undoCannot.slice(0, NAMED_AT_MOST).map(whenWords),
    ...(more > 0 ? [`and ${more} more, which checkpoint.undoCannot names under --json`] : []),
  ].join('; ');
}

/**
 * The lines under the command that rewinds to `taken`: none when nothing the
 * run knows of would refuse it.
 *
 * @param target - The org as the command names it.
 * @param muted - Whether the command mutes the org's automation, as the run did.
 */
export function rewindAsksLines(
  taken: Pick<RunCheckpointTaken, 'undoCannot' | 'staging' | 'rewindRuns'>,
  target: string,
  muted = false,
): string[] {
  const { undoCannot = [], staging, rewindRuns } = taken;
  return [
    ...(rewindRuns
      ? [
          `  ${runsWords(rewindRuns, target, 'that rewind')}: ${REFUSED_WITHOUT} ` +
            `--accept-automation ${firesWords(rewindRuns)}, and without --accept-emails when it ` +
            `sends an email ${target} delivers. Each flag accepts it` +
            (muted ? '.' : `; --mute-automation keeps quiet what a bypass of ${target} holds.`),
        ]
      : []),
    ...(undoCannot.length > 0
      ? [
          `  ${REFUSED_WITHOUT} --accept-no-undo when it deletes records an undo could not bring ` +
            `back: ${undoCannotWords(undoCannot)}. The flag accepts that an undo leaves them ` +
            'deleted.',
        ]
      : []),
    ...(staging === true
      ? [
          `  ${stagingAsks(target, 'rewind')}: with --yes, ${REFUSED_WITHOUT} ` +
            '--accept-staging, which accepts it.',
        ]
      : []),
  ];
}

/**
 * `text` without the lines of {@link rewindAsksLines}: their flags are the
 * rewind's, and the MCP server reads a run's lines for the flags of its own.
 */
export function withoutRewindAsks(text: string): string {
  return text
    .split('\n')
    .filter((line) => !line.includes(REFUSED_WITHOUT))
    .join('\n');
}

/**
 * The calls that return the org to the checkpoint a run took first and kept,
 * from the run's answer, as the MCP server gives them: with the parameter the
 * rewind needs, when the run knows of one, and what it accepts.
 */
export function rewindHint(answer: unknown): string[] {
  if (typeof answer !== 'object' || answer === null) return [];
  const { checkpoint } = answer as { checkpoint?: Partial<RunCheckpointTaken> };
  if (checkpoint?.state !== 'taken' || typeof checkpoint.checkpointId !== 'string') return [];
  const { undoCannot = [], staging, rewindRuns } = checkpoint;
  const once = 'Give it only once the person using you has accepted that';
  return [
    `checkpoint_rewind with checkpoint "${checkpoint.checkpointId}" returns the org to how it ` +
      'was before this run, and takes back what anyone did since on the objects it holds: ' +
      'checkpoint_preview says what it would do first.',
    ...(rewindRuns
      ? [
          `${sentence(runsWords(rewindRuns, 'the org', 'it'))}: it is refused without ` +
            `acceptAutomation: true ${firesWords(rewindRuns)}, and without acceptEmails: true ` +
            'when it sends an email the org delivers. Give each only once the person using you ' +
            'has accepted that it does; muteAutomation: true keeps quiet what a bypass of the ' +
            'org holds.',
        ]
      : []),
    ...(undoCannot.length > 0
      ? [
          'It is refused without acceptNoUndo: true when it deletes records an undo could not ' +
            `bring back: ${undoCannotWords(undoCannot)}. ${once} an undo leaves them deleted.`,
        ]
      : []),
    ...(staging === true
      ? [
          'The org is a sandbox marked Staging, which may hold real data: it is refused without ' +
            `acceptStaging: true when it deletes records there. ${once} it does.`,
        ]
      : []),
  ];
}
