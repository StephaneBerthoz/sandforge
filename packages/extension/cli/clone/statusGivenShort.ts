/**
 * What a clone's result says of the orders it gave their status without all of
 * their products (`stages/ShortOfRows.ts`).
 *
 * The clone gives them in a note among its `errors`, counted neither failed
 * nor attempted, as they are written: an environment that read the failures
 * alone named the refused product, and nothing of the order it left short.
 * Read back to the object and how many, never the ids the note names.
 */
import { API_NAME_RE } from '../removal/sweepCli.js';
import { reportSampleSchema, type CloneReports } from './linksLeftEmpty.js';

/** How the note of a record given its status short starts, and the object of the rows it lacks. */
const GIVEN_SHORT =
  /^Given (?:this|their) status without (?:all of their|\d+ of the) (\w+) records\b/;

/** `Order (3 more)`, the last line of a note that names two: how many it stands for. */
const MORE = / \((\d+) more\)$/;

/** What an environment's apply says of them, a line an object. */
export function statusGivenShortNotes(reports: CloneReports | undefined): string[] {
  return (reports ?? []).flatMap(({ objectApiName, failedCount, samples = [] }) => {
    if (failedCount > 0 || !API_NAME_RE.test(objectApiName)) return [];
    let records = 0;
    let lacked: string | undefined;
    for (const each of samples) {
      const sample = reportSampleSchema.safeParse(each);
      const object = sample.success ? GIVEN_SHORT.exec(sample.data.messages[0] ?? '')?.[1] : null;
      if (!sample.success || !object) continue;
      lacked = object;
      records += Number(MORE.exec(sample.data.recordSummary)?.[1] ?? 1);
    }
    if (lacked === undefined) return [];
    const [its, have] = records === 1 ? ['its', 'it has'] : ['their', 'they have'];
    return [
      `${objectApiName}: ${records} given ${its} status without every ${lacked} record ${have} ` +
        'in the source, which the org refused or the clone held back',
    ];
  });
}
