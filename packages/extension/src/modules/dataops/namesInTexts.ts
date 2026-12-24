/**
 * What a run in the mode `everything` says of the names it read its texts
 * for (`NamesInTexts`), as the command line prints it: how many people and
 * companies, what its bound left out, and the objects whose names an org
 * refused. A bounded read is not said as a whole one: a text may then still
 * name someone.
 */

import type { NamesInTexts } from '@sandforge/shared';

/** The report as the lines read it: one read back from storage may lack what is not a count. */
type Report = Readonly<NamesInTexts>;

/** What a text keeps of a name whatever the run holds. */
const STAYS =
  'a first or a last name alone stays, and so does the name of someone the run does not copy';

/** What the bound left out, as a phrase. */
function pastWords({ people, companies }: NonNullable<Report['past']>): string {
  return [...(people ? ['people'] : []), ...(companies ? ['companies'] : [])].join(' and ');
}

/**
 * The lines of a run's results on the names of its other records.
 *
 * @param dryRun - A dry run says what it would read.
 * @param finder - What finds a name left in a copy, where the command has it.
 */
export function namesInTextsLines(
  report: Report | undefined,
  dryRun: boolean,
  finder?: string,
): string[] {
  if (!report) return [];
  const finds = finder ? `; ${finder} finds those left in a copy` : '';
  const lines = [
    `texts ${dryRun ? 'it would read' : 'read'} for the names of the run: ` +
      `${report.people} people by first and last name, ${report.companies} company name(s) on ` +
      `the records tied to them (${STAYS})`,
  ];
  if (report.past) {
    lines.push(
      `  more ${pastWords(report.past)} than the ${report.past.most} a run keeps the names of: a ` +
        `text may still name one of the others${finds}`,
    );
  }
  if (report.unread && report.unread.length > 0) {
    lines.push(
      '  names not read before the write: ' +
        `${report.unread.map(({ objectApiName, code }) => `${objectApiName} (${code})`).join(', ')}: ` +
        `a text written before those records may still name one${finds}`,
    );
  }
  return lines;
}
