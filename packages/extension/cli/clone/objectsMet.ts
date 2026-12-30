/**
 * What a clone does of the objects it meets only as it reads its records: the
 * source org is asked how it classifies their fields, said on the clone's own
 * lines, and one it does not say it of refuses the clone before its first
 * write, as one of the graph refuses it before its first read.
 */

import type { ForgeClassificationResult } from '@sandforge/shared';

import { classificationOfTheMetLines } from '../../src/modules/forge/forgeClassification.js';
import { ForgeRunGateError } from '../../src/modules/forge/ForgeRunGate.js';
import type { ClassifyMet } from '../../src/modules/forge/objectsMet.js';
import { CLASSIFICATION_UNREAD } from '../../src/core/precheck/unreadClassification.js';
import type { AcceptUnreadClassificationArgs } from '../acceptUnreadClassification.js';
import { nothingWrittenWords, wouldBeRefusedLine, type RunRefusal } from '../runRefused.js';
import { cloneClassificationRefusal } from './classificationRefusal.js';

/** What of a clone's line its objects met are asked and said by. */
export type LineOfTheMet = AcceptUnreadClassificationArgs & {
  anonymize: boolean;
  dryRun: boolean;
  fieldExclusions: Readonly<Record<string, readonly string[]>>;
  /** The fields its file leaves as they are, by object. */
  fieldsAsRead?: Readonly<Record<string, readonly string[]>>;
};

/** Of the fields the org classifies on them, those the clone's file leaves as they are, whatever case it types them in. */
function leftAsRead(
  { objects }: ForgeClassificationResult,
  { fieldsAsRead = {} }: LineOfTheMet,
): Record<string, string[]> {
  const left = new Set(
    Object.entries(fieldsAsRead).flatMap(([object, fields]) =>
      fields.map((field) => `${object}.${field}`.toLowerCase()),
    ),
  );
  return Object.fromEntries(
    objects.map(({ objectApiName, fields }) => [
      objectApiName,
      Object.keys(fields).filter((name) => left.has(`${objectApiName}.${name}`.toLowerCase())),
    ]),
  );
}

/**
 * How a clone asks about the objects it meets (`ForgeRunOptions.classifyMet`);
 * undefined of one that anonymizes nothing.
 *
 * @param args - The clone's line.
 * @param read - The read of the source org (`GraphDiscoveryService.readClassification`).
 * @param say - Prints a line of the clone.
 * @param wouldBeRefused - Told, in a dry run, what a real run would be refused for.
 */
export function askOfTheMet(
  args: LineOfTheMet,
  read: (objectApiNames: readonly string[]) => Promise<ForgeClassificationResult | undefined>,
  say: (line: string) => void,
  wouldBeRefused: (refusal: RunRefusal) => void,
): ClassifyMet | undefined {
  if (!args.anonymize) return undefined;
  return async (objectApiNames) => {
    const answer = await read(objectApiNames);
    if (!answer) return undefined;
    const said = { ...answer, asRead: leftAsRead(answer, args) };
    for (const line of classificationOfTheMetLines(objectApiNames, said, args.fieldExclusions)) {
      say(line);
    }
    const refusal = cloneClassificationRefusal(said, args);
    if (!refusal) return said;
    if (!args.dryRun) {
      throw new ForgeRunGateError(CLASSIFICATION_UNREAD, nothingWrittenWords(refusal.message));
    }
    say(`  ${wouldBeRefusedLine(refusal)}`);
    wouldBeRefused(refusal);
    return said;
  };
}
