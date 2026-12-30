/**
 * What the command line says of the defaults the configuration declares
 * (`requiredFieldDefaults`), and of the records each fills: of a dry run, of
 * a load or a replay that ended, and in an environment's plan. The value is
 * the configuration's own, and is not repeated.
 */

import type { FrozenDefaultPerRecord } from '@sandforge/shared';
import { z } from 'zod';
import { startedByTheServer } from './relayWords.js';

/** A declared default, as a plan or a report counts what it fills. */
export interface DefaultGiven {
  readonly objectApiName: string;
  readonly field: string;
  readonly affectedRecords: number;
  readonly perRecord?: FrozenDefaultPerRecord;
  /** The first record's own value, as a dry run made it. */
  readonly example?: string;
}

/** How each record a default fills gets a value of its own, in words. */
function perRecordNote(perRecord: FrozenDefaultPerRecord, example?: string): string {
  const how =
    perRecord === 'token'
      ? 'each record its own, from the token the value carries'
      : `each record its own, its rank appended: the field is ${perRecord === 'unique' ? 'unique in the target' : 'the record name'}`;
  // Made from the value a tool was given, which the server's log does not hold.
  return example === undefined || startedByTheServer() ? how : `${how} (first: "${example}")`;
}

/** A line per default, with the records it fills; none of one that fills none. */
export function defaultsGivenLines(defaults: readonly DefaultGiven[]): string[] {
  return defaults
    .filter(({ affectedRecords }) => affectedRecords > 0)
    .map(
      ({ objectApiName, field, affectedRecords, perRecord, example }) =>
        `default for ${objectApiName}.${field}: ${affectedRecords} record(s)` +
        (perRecord ? `, ${perRecordNote(perRecord, example)}` : ''),
    );
}

const planSchema = z.object({
  requiredDefaults: z.array(
    z.object({ objectApiName: z.string(), field: z.string(), affectedRecords: z.number() }),
  ),
});

/** The same of the plan a dry run printed, a note a field, for an environment's plan. */
export function defaultsGivenNotes(plan: unknown): string[] {
  const parsed = planSchema.safeParse(plan);
  return parsed.success
    ? defaultsGivenLines(parsed.data.requiredDefaults).map(
        (line) => `declared in requiredFieldDefaults — ${line}`,
      )
    : [];
}
