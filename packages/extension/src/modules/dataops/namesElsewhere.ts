/**
 * What a masking leaves of the names it masked where it does not look: a
 * record whose lookup went from one person to another keeps both names, in
 * its field history and in the post its feed makes of the change — the case
 * whose contact changed —, and Field Audit Trail keeps the lines the org moved
 * there. Neither is of a record the run writes, and its verification reads the
 * same records. An erasure finds them for its person (`personNamedElsewhere.ts`);
 * a masking says that they are there, as it ends.
 */
import type { AnonymizationTemplateRule } from '@sandforge/shared';

/** Of a run, one object: what masks it, and how many of its records it masked. */
interface ObjectMasked {
  objectName: string;
  objectRules: readonly Pick<AnonymizationTemplateRule, 'fieldPattern'>[];
  personRules: readonly Pick<AnonymizationTemplateRule, 'fieldPattern'>[];
  tally: { masked: number };
}

/** The rules of a name a lookup at its record shows: of the field, or of every field. */
const MASKS_A_NAME = /(?:^|\.)(?:\*|Name|FirstName|LastName)$/i;

/** The objects of a run whose records it masked the names of, which records pointing at them may keep. */
export function namesElsewhereOf(work: readonly ObjectMasked[]): { namesElsewhere?: string[] } {
  const objects = work
    .filter(
      ({ objectRules, personRules, tally }) =>
        tally.masked > 0 &&
        [...objectRules, ...personRules].some(({ fieldPattern }) =>
          MASKS_A_NAME.test(fieldPattern),
        ),
    )
    .map(({ objectName }) => objectName);
  return objects.length > 0 ? { namesElsewhere: objects } : {};
}

/** The same, where no page says it: a command's end, a pipeline's step. */
export function namesElsewhereSaid(objects: readonly string[] | undefined): string {
  if (!objects || objects.length === 0) return '';
  return (
    `Not read: records that point at a masked ${objects.join(' or ')} keep the names from before ` +
    'where that lookup changed, as a case does for its contact, in their field history and their ' +
    'feed; and Field Audit Trail. A verification does not read them either: the page of DataOps, ' +
    'under "Out of reach", says how to delete them.'
  );
}
