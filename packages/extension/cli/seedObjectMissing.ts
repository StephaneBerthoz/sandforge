/**
 * An object a seed is asked for that its org does not have, named as the
 * command ends on it.
 *
 * `--object Contcat:5` ended on `The requested resource does not exist`, dry
 * run or not: the describe's own words, which name neither the object nor
 * the org, and give nothing to check. An object of a template the org lacks
 * is another matter: the run leaves it out, says so, and writes the rest.
 */
import { isNotFound } from '../src/modules/forge/ForgeMetadataDiff.js';
import { WHAT_TO_CHECK_OF_AN_ABSENT_OBJECT } from '../src/modules/seed/seedObjectAccess.js';
import { refusedLine } from './runRefused.js';

/** The code a seed is refused with for an object its line names and its org does not have. */
export const OBJECT_NOT_FOUND = 'OBJECT_NOT_FOUND';

/**
 * What `describe` answers of `objectApiName`; when the org has no such object
 * for the user who asks, an error whose line names the object, the org and
 * what to check, under its code — which `--json` answers with too
 * (`jsonFailure.ts`). A describe that fails otherwise fails as it did.
 *
 * @param target - The org, as the line names it.
 */
export async function describedOrNamed<T>(
  target: string,
  objectApiName: string,
  describe: () => PromiseLike<T>,
): Promise<T> {
  try {
    return await describe();
  } catch (err: unknown) {
    if (!isNotFound(err)) throw err;
    throw new Error(
      refusedLine({
        code: OBJECT_NOT_FOUND,
        message:
          `${target} has no ${objectApiName} object this seed can see: ` +
          `${WHAT_TO_CHECK_OF_AN_ABSENT_OBJECT}. Nothing was written.`,
      }),
      { cause: err },
    );
  }
}
