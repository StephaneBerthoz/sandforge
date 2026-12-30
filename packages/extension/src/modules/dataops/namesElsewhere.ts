/**
 * What a masking leaves of the names it masked where it does not look: a
 * record whose lookup went from one person to another keeps both names, in
 * its field history and in the post its feed makes of the change — the case
 * whose contact changed —, and Field Audit Trail keeps the lines the org moved
 * there. Neither is of a record the run writes, and its verification reads the
 * same records. An erasure finds them for its person (`personNamedElsewhere.ts`);
 * a masking says that they are there, as it ends. So it does of the history of
 * the activities it masked, a big object that is read an activity at a time.
 */
import type { AnonymizationTemplateRule, DataOpsAnonymizeResponse } from '@sandforge/shared';

/** Of a run, one object: what masks it, and how many of its records it masked. */
interface ObjectMasked {
  objectName: string;
  objectRules: readonly Pick<AnonymizationTemplateRule, 'fieldPattern'>[];
  personRules: readonly Pick<AnonymizationTemplateRule, 'fieldPattern'>[];
  tally: { masked: number };
}

/** The rules of a name a lookup at its record shows: of the field, or of every field. */
const MASKS_A_NAME = /(?:^|\.)(?:\*|Name|FirstName|LastName)$/i;

/** The activities, whose history the org keeps in an object of its own (`ActivityFieldHistory`). */
const ACTIVITIES: ReadonlySet<string> = new Set(['Task', 'Event']);

/** What a masking's answer says of where values from before it may stay that it does not read. */
export type ElsewhereSaid = Pick<
  DataOpsAnonymizeResponse['payload'],
  'namesElsewhere' | 'activitiesElsewhere'
>;

/**
 * Of a run, the objects whose records it masked the names of, which records
 * pointing at them may keep; and the activities it masked.
 */
export function namesElsewhereOf(work: readonly ObjectMasked[]): ElsewhereSaid {
  const masked = work.filter(({ tally }) => tally.masked > 0);
  const named = masked.filter(({ objectRules, personRules }) =>
    [...objectRules, ...personRules].some(({ fieldPattern }) => MASKS_A_NAME.test(fieldPattern)),
  );
  const names = named.map(({ objectName }) => objectName);
  const activities = masked
    .map(({ objectName }) => objectName)
    .filter((name) => ACTIVITIES.has(name));
  return {
    ...(names.length > 0 ? { namesElsewhere: names } : {}),
    ...(activities.length > 0 ? { activitiesElsewhere: activities } : {}),
  };
}

/** Where the page of DataOps says how to delete them. */
const HOW = 'the page of DataOps, under "Out of reach", says how to delete them.';

/** The same, where no page says it: a command's end, a pipeline's step. */
export function namesElsewhereSaid({
  namesElsewhere = [],
  activitiesElsewhere = [],
}: ElsewhereSaid): string {
  const said: string[] = [];
  if (namesElsewhere.length > 0) {
    said.push(
      `Not read: records that point at a masked ${namesElsewhere.join(' or ')} keep the names ` +
        'from before where that lookup changed, as a case does for its contact, in their field ' +
        'history and their feed; and Field Audit Trail. A verification does not read them either: ' +
        HOW,
    );
  }
  if (activitiesElsewhere.length > 0) {
    said.push(
      'Not read: the history of activities (ActivityFieldHistory), where Setup tracks it: the ' +
        `fields it tracks of ${activitiesElsewhere.join(' and ')} keep there their values from ` +
        `before; ${HOW}`,
    );
  }
  return said.join(' ');
}
