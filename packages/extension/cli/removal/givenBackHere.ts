/**
 * The list of the records a reset gave back, as the environment that runs a
 * removal hands it to the script (`RunOptions.givenBack`): each is read as it
 * was before the reset, so a record of the run the reset gave its values back
 * goes with the run (`asGivenBack`). Run by itself, a script is handed none.
 */

import {
  asGivenBack,
  GivenBack,
  type GivenBackReader,
} from '../../src/modules/checkpoint/givenBack.js';
import { extractErrorMessage } from '../../src/core/common/extractErrorMessage.js';
import type { RemovalOrg } from '../../src/modules/forge/ForgeRunRemoval.js';
import { saidLine } from '../saidLine.js';
import { GIVEN_BACK_VARIABLE } from '../scriptRunner.js';

/**
 * Reads the list `file` keeps, once. One that does not read is said, and the
 * removal goes on without it: it keeps the records given back, as changed
 * since the run, and never takes one it should not.
 */
function readerOf(file: string): GivenBackReader {
  let list: Promise<GivenBack | undefined> | undefined;
  return () =>
    (list ??= GivenBack.read(file).catch((err: unknown) => {
      process.stderr.write(
        `${saidLine(
          `what a reset gave back could not be read (${extractErrorMessage(err)}): those ` +
            'records are read as changed since the run',
        )}\n`,
      );
      return undefined;
    }));
}

/** `org`, the records a reset gave back read as they were before it, when the script was handed their list. */
export function givenBackHere<T extends Pick<RemovalOrg, 'query' | 'queryDeleted'>>(org: T): T {
  const file = process.env[GIVEN_BACK_VARIABLE]?.trim();
  return asGivenBack(org, file === undefined || file === '' ? undefined : readerOf(file));
}
