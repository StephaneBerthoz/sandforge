/**
 * The ways on a resume gives for the rows of its calls it could not tell the
 * records of (`uncertainRefusal`).
 *
 * A record that holds the values of a row, with nothing to say who wrote it,
 * was named beside `--write-uncertain` alone, which writes its row a second
 * time: right for a record someone typed in, a double of the run's own. Whoever
 * looks at it can tell, and each case has a way that leaves one.
 */
import { idsNamed, type InFlightReconciliation } from '../../src/modules/forge/ForgeInFlight.js';

/**
 * What to do of the rows `target` may hold, which no wait and no job settles.
 *
 * @param rows - How many they are, those of the records named among them.
 */
export function waysOnWords(
  { alike = [] }: Pick<InFlightReconciliation, 'alike'>,
  target: string,
  rows: number,
): string {
  const named = alike.filter(({ ids }) => ids.length > 0);
  const records = named.reduce((sum, { ids }) => sum + ids.length, 0);
  const said: string[] = [];
  if (records > 0) {
    const which = named.map(({ objectApiName, ids }) => `${objectApiName} ${idsNamed(ids)}`);
    said.push(
      `Look at the record(s) of the same values in ${target}: ${which.join('; ')}. Those the ` +
        "run's calls made: delete them there, then run the same --resume again, which writes " +
        'their rows. Those someone else made: run the same --resume with --write-uncertain, ' +
        'which writes the rows beside them. --remove the run leaves them where they are.',
    );
  }
  if (rows > records) {
    said.push(
      `Look at the ${records > 0 ? 'other ' : ''}records of those objects the run's user ` +
        `created in ${target} as the run stopped; run the same --resume with --write-uncertain ` +
        'to write those rows all the same (one already there is then there twice), or --remove ' +
        'the run.',
    );
  }
  return said.join(' ');
}
