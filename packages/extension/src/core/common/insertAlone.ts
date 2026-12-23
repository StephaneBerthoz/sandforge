/**
 * One record created in a call of its own (`POST /sobjects/<object>`), its
 * answer read as any other save result.
 *
 * sObject Collections refuse a record a duplicate rule blocks with the code
 * and the rule's message alone, whatever the call asks. Created on its own,
 * the same record is refused with the rule, the record it matched and the
 * fields it compared: what links the row to the record the org holds.
 *
 * The org answers a refusal of such a call with an HTTP error, which jsforce
 * throws. The errors of the record are read out of it as Collections would
 * have listed them; anything else it throws — no connection, a session over,
 * the request limit — is no answer about the record, and is thrown on.
 */

import * as z from 'zod';
import { DUPLICATE_RULE_ERROR, forgeWriteHeaders, type ForgeWriteOptions } from '@sandforge/shared';
import { toSaveOutcome, type SaveOutcome } from './existingRecordMatch.js';

/** The part of a connection that creates a record on its own. */
export interface CreatesOne {
  sobject(objectApiName: string): {
    create(
      record: Record<string, unknown>,
      options: { headers: Record<string, string> },
    ): PromiseLike<unknown>;
  };
}

/**
 * An error the org says of the record it was sent: one that lists the fields
 * it names, none of them included, as every save error does, or a duplicate
 * rule's, which lists what it matched instead. The errors of the call itself
 * (`INVALID_SESSION_ID`, `REQUEST_LIMIT_EXCEEDED`) carry neither.
 */
const recordErrorSchema = z
  .object({ errorCode: z.string(), fields: z.array(z.unknown()).optional() })
  .loose()
  .refine((error) => error.fields !== undefined || error.errorCode === DUPLICATE_RULE_ERROR);

/** What the org refused the record with, read out of what jsforce threw; undefined for any other failure. */
function refusalsIn(thrown: unknown): unknown[] | undefined {
  const data = (thrown as { data?: unknown } | null | undefined)?.data;
  const errors: unknown[] = Array.isArray(data) ? data : [data];
  return errors.length > 0 && errors.every((error) => recordErrorSchema.safeParse(error).success)
    ? errors
    : undefined;
}

/**
 * Create `record` in a call of its own, and hand back its answer as an entry
 * of a call of several: the record's id, or what the org refused it with.
 *
 * @param writes - What the run asks of the target's rules, sent with the same
 *   headers as its other writes: the duplicate rule's says to list the fields
 *   it compared.
 * @throws What the call threw, when it says nothing of the record.
 */
export async function createAlone(
  conn: CreatesOne,
  objectApiName: string,
  record: Record<string, unknown>,
  writes: ForgeWriteOptions,
): Promise<unknown> {
  try {
    return await conn.sobject(objectApiName).create(record, {
      headers: forgeWriteHeaders(writes),
    });
  } catch (thrown) {
    const errors = refusalsIn(thrown);
    if (!errors) throw thrown;
    return { success: false, errors };
  }
}

/** {@link createAlone}, its answer read as a save result. */
export async function insertAlone(
  conn: CreatesOne,
  objectApiName: string,
  record: Record<string, unknown>,
  writes: ForgeWriteOptions,
): Promise<SaveOutcome> {
  return toSaveOutcome(await createAlone(conn, objectApiName, record, writes), objectApiName);
}
