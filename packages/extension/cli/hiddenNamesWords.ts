/**
 * What a command says of the first and last names of people its reads did not
 * show (`hiddenNamesOf`): masked nowhere, and looked for in no text, which may
 * still say them. Each with whose access gives them back.
 */
import type { CheckpointReplaySummary, FrozenPeopleNotRead } from '@sandforge/shared';

const IN_A_PERMISSION_SET = '(field-level security, in a permission set)';

/** The names an extraction did not read of its source, none said when it read them all. */
export function hiddenFromTheSourceLines(hidden: readonly string[] | undefined): string[] {
  if (hidden === undefined || hidden.length === 0) return [];
  return [
    `names of people hidden from the user the source was read as: ${hidden.join(', ')}: not in ` +
      'the dataset, and a text of it may still say them. Give that user Read access to them ' +
      `${IN_A_PERMISSION_SET} and extract again to have them looked for in the texts`,
  ];
}

/**
 * Whom the records of a dataset point at, people and companies, and whose name
 * the source did not give an extraction, by object: said once, with whose
 * access gives it; and the objects whose people are more than an extraction
 * reads.
 */
export function peopleNotReadByAnExtractionLines(
  people: readonly FrozenPeopleNotRead[] = [],
): string[] {
  const lines: string[] = [];
  const notGiven = people.filter(({ past }) => past === undefined);
  if (notGiven.length > 0) {
    const of = notGiven.map((each) =>
      each.people ? `${each.people} of ${each.object}` : each.object,
    );
    lines.push(
      'people and companies its records point at whose name the source did not give: ' +
        `${of.join(', ')}: a text of the dataset may still say them. Give the user the source ` +
        'is read as Read access to them and extract again to have them looked for in the texts',
    );
  }
  const [met] = people.flatMap(({ past }) => (past === undefined ? [] : [past]));
  if (met !== undefined) {
    const of = people.flatMap(({ object, past }) => (past === undefined ? [] : [object]));
    lines.push(
      `its records point at more people than the ${met.toLocaleString('en-US')} an extraction ` +
        `reads the names of: ${of.join(', ')}: a text of the dataset may still say the others. ` +
        'Extract fewer of the records they are tied to at a time to have them looked for in the ' +
        'texts',
    );
  }
  return lines;
}

/**
 * The names a masking replay did not read: those its checkpoint does not
 * hold, and those the other org hides from the user who replays.
 *
 * @param target - The other org, as the command names it.
 */
export function hiddenFromAReplayLines(
  hidden: CheckpointReplaySummary['masked']['hiddenNames'],
  target: string,
): string[] {
  const lines: string[] = [];
  if (hidden !== undefined && hidden.checkpoint.length > 0) {
    lines.push(
      'names of people the checkpoint does not hold, hidden from the user it was taken as: ' +
        `${hidden.checkpoint.join(', ')}: a text may still say them. Give that user Read access ` +
        `to them ${IN_A_PERMISSION_SET} and take the checkpoint again to have them looked for ` +
        'in the texts',
    );
  }
  if (hidden !== undefined && hidden.target.length > 0) {
    lines.push(
      `names of people ${target} hides from the user who replays: ${hidden.target.join(', ')}: ` +
        'not written, and a text may still say them. Give that user Read and Edit access to ' +
        `them ${IN_A_PERMISSION_SET} to have them masked, and looked for in the texts`,
    );
  }
  return lines;
}

/**
 * Whom the records of a replay in the mode `everything` point at, people and
 * companies, and whose name nothing gave it, by object: said once, with what to do of it.
 *
 * @param target - The other org, as the command names it.
 */
export function peopleNotReadByAReplayLines(
  people: CheckpointReplaySummary['masked']['peopleNotRead'],
  target: string,
): string[] {
  if (people === undefined || people.length === 0) return [];
  return [
    `people and companies its records point at whose name neither the checkpoint nor ${target} gives: ` +
      `${people.map((each) => `${each.people} of ${each.object}`).join(', ')}: a text may still ` +
      'say them. Replay a checkpoint that holds their records, or read these texts again once ' +
      'replayed',
  ];
}

/**
 * Whom the records of such a replay point at and whom the other org alone
 * names: the name it holds was looked for, and is not the checkpoint's.
 *
 * @param target - The other org, as the command names it.
 */
export function peopleNamedByTheTargetLines(
  people: CheckpointReplaySummary['masked']['peopleNamedByTarget'],
  target: string,
): string[] {
  if (people === undefined || people.length === 0) return [];
  return [
    `people and companies its records point at whose name ${target} alone gives: ` +
      `${people.map((each) => `${each.people} of ${each.object}`).join(', ')}: the texts are ` +
      'read for the name they have there, which may be made up, as in a sandbox masked before, ' +
      'or changed since: a text may still say the real one. Replay a checkpoint that holds ' +
      'their records, or read these texts again once replayed',
  ];
}
