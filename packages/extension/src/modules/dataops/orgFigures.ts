/**
 * The org's own figures of how many records its objects hold
 * (`/limits/recordCount`): approximate, and answered in one request whatever
 * the number of objects.
 */

import type { Connection } from 'jsforce';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { tooHeavyToRead } from './countRefusal.js';

/** The connection the figures are read through. */
export type FiguresConnection = Pick<Connection, 'request' | 'version'>;

/**
 * Read the figures of `objects`, or of every object of the org.
 *
 * @returns Each figure by object name; undefined where the answer does not read.
 */
export async function orgFigures(
  conn: FiguresConnection,
  objects?: readonly string[],
): Promise<ReadonlyMap<string, number> | undefined> {
  const of = objects === undefined ? '' : `?sObjects=${objects.join(',')}`;
  const answer = await conn.request<unknown>(
    `/services/data/v${conn.version}/limits/recordCount${of}`,
  );
  const { recordCountsOf } = await import('../forge/WholeOrgDiscovery.js');
  return recordCountsOf(answer);
}

/**
 * The org's figure of an object's records, standing in for a count it gave up
 * on as too heavy, for a run in slices that reads by Id and needs a count only
 * to plan: approximate, said so. Undefined for any other refusal, or when the
 * org says nothing.
 */
export async function approximateCount(
  conn: FiguresConnection,
  objectApiName: string,
  err: unknown,
  log: (line: string) => void,
): Promise<number | undefined> {
  if (!tooHeavyToRead(err)) return undefined;
  try {
    const figure = (await orgFigures(conn, [objectApiName]))?.get(objectApiName);
    if (figure !== undefined) {
      log(
        `[INFO] dataops:anonymize: the org gave up counting ${objectApiName}; its own figure, ` +
          `${figure}, plans the slices, approximate.`,
      );
    }
    return figure;
  } catch (readErr: unknown) {
    log(
      `[WARN] dataops:anonymize: the org's figure of ${objectApiName} was not read: ` +
        extractErrorMessage(readErr),
    );
    return undefined;
  }
}
