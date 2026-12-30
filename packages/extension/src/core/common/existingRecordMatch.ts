/**
 * Which record the target org already holds, read from the error it refused a
 * write with.
 *
 * A copy writes rows the target often has already: a sandbox is a copy of the
 * org the rows come from, and an earlier run may have written them. Salesforce
 * refuses such a row and, in the refusal, names the record it collided with —
 * a unique index says `duplicate value found: <field> duplicates value on
 * record with id: <id>`, a duplicate rule lists what it matched in
 * `duplicateResult`. Counting the refusal and nothing more left every child of
 * that row pointing at nothing: the parent was in the target, the run did not
 * know where. Run between two real sandboxes, that is how the relations of a
 * contact and a product's selling model lost the records they hang from.
 *
 * Strict on purpose. A child linked to the wrong parent is worse than a child
 * whose lookup is left empty, so an id is taken only when the refusal names
 * exactly one record, the id is well formed and its checksum holds, and — when
 * the object's key prefix is known — it belongs to the object being written.
 * The existing record is only pointed at, never written to.
 */

import * as z from 'zod';
import {
  ALREADY_EXISTS_ERROR,
  DUPLICATE_RULE_ERROR,
  isAlreadyExistsError,
  isDuplicateRuleError,
} from '@sandforge/shared';
import { onOneLine } from './onOneLine.js';
import { refusalWords } from './refusalWords.js';
import { isValidSalesforceId18, to18 } from './salesforceId.js';

/** One save error as the platform gave it: its code, its message, the fields it named. */
export interface SaveErrorDetail {
  /** Salesforce's status code, or `UNKNOWN_ERROR` when it gave none. */
  statusCode: string;
  /** The message, in the running user's language. */
  message: string;
  /** The fields the error named; empty when it named none. */
  fields: string[];
}

/** One record's save result, as the writers hand it to the stages. */
export interface SaveOutcome {
  /** Id of the record written; empty when the write was refused. */
  id: string;
  /** Whether the write succeeded. */
  success: boolean;
  /**
   * What an upsert did with the row, as Salesforce answered it: `false` when it
   * matched a record by its external id and updated it. Absent on an insert,
   * whose answer does not say, since an insert only ever creates.
   */
  created?: boolean;
  /**
   * One entry per error, `STATUS_CODE: message` whenever Salesforce gave a
   * code, followed by the fields it named: see {@link formatSaveError}.
   */
  errors: string[];
  /**
   * The same errors, each with its code and the fields it named, for a caller
   * that reports why a record was refused. Index-aligned with `errors`.
   */
  errorDetails?: SaveErrorDetail[];
  /**
   * Records a duplicate rule matched when it refused the row, read from the
   * error's `duplicateResult` and kept only when they are of the object
   * written. Absent when no rule named any.
   */
  duplicateMatchIds?: string[];
  /**
   * What the duplicate rule matched the row on, read with those records:
   * absent when no rule named any.
   */
  duplicateMatch?: DuplicateMatch;
}

/**
 * What a duplicate rule that refused a row says it matched it on, by name
 * alone: never a value, though the answer carries the matched record's.
 */
export interface DuplicateMatch {
  /**
   * The fields its matching rules compared, as `fieldDiffs` lists them.
   * Empty when the answer lists none: a write that did not ask for them
   * (`includeRecordDetails=true`), or a path that does not give them.
   */
  fields: string[];
  /**
   * Of `fields`, those the answer does not say the matched record holds the
   * same value of: another one (`difference` `Different`), one a fuzzy method
   * finds alike (`Similar`), or none on either side (`Null`). Absent when
   * none is.
   */
  differing?: string[];
  /** Of `differing`, those a fuzzy method found alike. Absent when none is. */
  near?: string[];
  /** The matching rules that matched, by DeveloperName (`matchResults[].rule`). */
  rules: string[];
}

/**
 * What a refused row says about the record the target already holds.
 *
 * - `linked`: the refusal names exactly one existing record, by an id that
 *   passes every check. The source row is that record.
 * - `unidentified`: refused as a duplicate, but without one record that can be
 *   trusted — `<unknown>` in place of the id, several candidates, an id of
 *   another object.
 * - `none`: not refused as a duplicate at all, a duplicate of another record
 *   that a trigger or a flow of the target relays included.
 */
export type ExistingRecordVerdict =
  | { kind: 'linked'; id: string }
  | { kind: 'unidentified' }
  | { kind: 'none' };

/**
 * The record a unique index names, in any of the forms the message reaches us
 * in: the REST message alone, `DUPLICATE_VALUE: <message>` as the writers
 * format it, or `DUPLICATE_VALUE:<message>:<fields> --` as Bulk API writes it
 * in `sf__Error`. An id is 15 or 18 characters and must not run on into more
 * of them: sixteen characters is not a shorter id, it is not an id.
 *
 * The message is in the running user's language, so the id is found by the
 * label every language puts in front of it and not by the English sentence
 * around it. Matched on that sentence, a French org — "valeur en double
 * trouvée : … dans l'enregistrement ID : …" — never had a duplicate linked.
 * Whether the error is a duplicate at all is the code's to say, never this.
 */
const DUPLICATE_VALUE_ID_RE = /\bid\.?\s*:\s*([A-Za-z0-9]{18}|[A-Za-z0-9]{15})(?![A-Za-z0-9])/i;

/**
 * The 18-character form of `id`, or `undefined` when it is not one to trust.
 *
 * A 15-character id is extended with its checksum; an 18-character one must
 * already carry the right one — a suffix that does not match its first fifteen
 * characters is a string that looks like an id. With `keyPrefix`, the id must
 * also belong to that object.
 *
 * @param id - Candidate id, as a message or a result gave it.
 * @param keyPrefix - Key prefix of the object the id should belong to, when known.
 */
export function canonicalRecordId(id: string, keyPrefix?: string | null): string | undefined {
  let canonical: string;
  if (/^[A-Za-z0-9]{15}$/.test(id)) {
    canonical = to18(id);
  } else if (isValidSalesforceId18(id)) {
    canonical = id;
  } else {
    return undefined;
  }
  if (keyPrefix && !canonical.startsWith(keyPrefix)) return undefined;
  return canonical;
}

/**
 * The id a unique-index refusal names, as written in the message — unchecked.
 * `undefined` when the message names none, which Salesforce does with
 * `<unknown>` when the running user cannot see the record it collided with.
 */
export function recordIdInDuplicateValue(message: string): string | undefined {
  return DUPLICATE_VALUE_ID_RE.exec(message)?.[1];
}

/**
 * A save error as the REST API returns it: `statusCode` from sObject
 * Collections, `errorCode` from a single write. What a duplicate rule matched
 * comes with a single write alone, whose answers have spelled its key
 * `duplicateResut`: read under either.
 */
const saveErrorSchema = z
  .object({
    statusCode: z.string().optional(),
    errorCode: z.string().optional(),
    message: z.string().optional(),
    fields: z.array(z.unknown()).optional(),
    duplicateResult: z.unknown().optional(),
    duplicateResut: z.unknown().optional(),
  })
  .loose();

/** The code a save error carries when Salesforce gave none. */
export const NO_STATUS_CODE = 'UNKNOWN_ERROR';

/**
 * One save error with its code and the fields it named. The code is what a
 * caller decides on; the fields say where to look, which the message alone
 * often does not: "invalid cross reference id" names no field.
 *
 * An error is the org's answer, its words read here as their author wrote
 * them ({@link refusalWords}); a text was read already, and stays as it is.
 */
export function saveErrorDetail(error: unknown): SaveErrorDetail {
  if (typeof error === 'string') {
    return { statusCode: NO_STATUS_CODE, message: onOneLine(error), fields: [] };
  }
  const parsed = saveErrorSchema.safeParse(error);
  if (!parsed.success) return { statusCode: NO_STATUS_CODE, message: 'Unknown error', fields: [] };
  return {
    statusCode: parsed.data.statusCode ?? parsed.data.errorCode ?? NO_STATUS_CODE,
    message: refusalWords(parsed.data.message ?? ''),
    fields: (parsed.data.fields ?? []).filter((f): f is string => typeof f === 'string'),
  };
}

/**
 * One error as the Bulk API writes it in a failed row's `sf__Error`:
 * `STATUS_CODE:message:fields --`, the fields the error named separated by
 * spaces, and none before the closing dashes when it named none. Run against a
 * real target: `REQUIRED_FIELD_MISSING:Required fields are missing: [Name,
 * StageName, CloseDate]:Name StageName CloseDate --`, and a restricted
 * picklist's `INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST:<label>: bad value for
 * restricted picklist field: <value>:<field> --`. The message holds colons of
 * its own: the fields follow the last one.
 */
const BULK_ERROR_RE = /^([A-Z][A-Z0-9_]*):([\s\S]*):([A-Za-z0-9_]+(?: [A-Za-z0-9_]+)*)? ?--$/;

/**
 * One Bulk API error with its code and the fields it named, read from the text
 * of `sf__Error` — the only form that path gives it in. Nothing for a text that
 * is not exactly one error: a row refused for several reasons is written in a
 * form no run has shown, and read as one it would name the fields of another
 * error than its code's. Its words stay as they come: the text is read as its
 * author wrote it with the results of the job (`normalizeBulkJobResults`).
 */
export function bulkSaveErrorDetail(sfError: string): SaveErrorDetail | undefined {
  const text = sfError.trim();
  // One error ends at its closing dashes, and no other pair comes before them.
  if (!text.endsWith('--') || text.slice(0, -2).includes('--')) return undefined;
  const match = BULK_ERROR_RE.exec(text);
  if (!match) return undefined;
  return {
    statusCode: match[1],
    message: onOneLine(match[2]),
    fields: match[3] === undefined ? [] : match[3].split(' '),
  };
}

/**
 * The part of a duplicate rule's `duplicateResult` that names the matched
 * records, the matching rule and the fields it compared.
 */
const duplicateResultSchema = z
  .object({
    matchResults: z
      .array(
        z
          .object({
            entityType: z.string().optional(),
            rule: z.string().optional(),
            matchRecords: z
              .array(
                z
                  .object({
                    fieldDiffs: z
                      .array(
                        z
                          .object({
                            name: z.string().optional(),
                            difference: z.string().optional(),
                          })
                          .loose(),
                      )
                      .optional(),
                    record: z
                      .object({
                        Id: z.string().optional(),
                        attributes: z.object({ type: z.string().optional() }).loose().optional(),
                      })
                      .loose()
                      .optional(),
                  })
                  .loose(),
              )
              .optional(),
          })
          .loose(),
      )
      .optional(),
  })
  .loose();

/** One record's save result, as jsforce hands back `create` and `upsert`. */
const saveResultSchema = z
  .object({
    id: z.string().nullish(),
    success: z.boolean(),
    created: z.boolean().optional(),
    errors: z.array(z.unknown()).optional(),
  })
  .loose();

/** `STATUS_CODE: message`, or the message alone when Salesforce gave no code. */
export function codeAndMessage(detail: Pick<SaveErrorDetail, 'statusCode' | 'message'>): string {
  return detail.statusCode === NO_STATUS_CODE
    ? detail.message
    : `${detail.statusCode}: ${detail.message}`;
}

/**
 * `STATUS_CODE: message [Field, Other]`: the form the error translators and
 * the command line read, the fields the error named listed after it as
 * Salesforce lists the fields a record is missing.
 *
 * The code is what says a row already exists; a writer that kept only the
 * message handed on "duplicate value found: …" with nothing that named it.
 * The fields are what say where to look: a restricted picklist's refusal names
 * the value it refused and not the field, and a clone between two real orgs
 * reported "bad value for restricted picklist field: <value>" of rows whose
 * field it never said. A message that already lists them so — a required
 * field's — is not given them twice. Whatever reads the code still reads it
 * first, and the message after it.
 */
export function formatSaveError(error: unknown): string {
  return detailLine(saveErrorDetail(error));
}

/** The line {@link formatSaveError} writes of an error, of one read already. */
export function detailLine(detail: SaveErrorDetail): string {
  const line = codeAndMessage(detail);
  if (detail.fields.length === 0) return line;
  const named = `[${detail.fields.join(', ')}]`;
  if (line.includes(named)) return line;
  return line ? `${line} ${named}` : named;
}

/** The most errors kept for one refused record; the rest are counted. */
const MAX_ERRORS_PER_RECORD = 5;

/**
 * What the org said about one refused record, as one entry: a seed counts
 * refused records by the entries. Every error is kept, up to
 * {@link MAX_ERRORS_PER_RECORD}. Only the first used to be: a row refused for
 * a missing name and a bad email said only the first, and the run that fixed
 * it met the second.
 *
 * Each error is written with its code and the fields it named
 * (`formatSaveError`), as a Bulk API job's `sf__Error` carries them: the
 * message alone was kept, and the results could neither group the refusals of
 * a run by what refused them nor say what to do about one. The panel and the
 * command line write them alike.
 */
export function recordErrorText(errors: readonly unknown[] | undefined): string {
  const messages = (errors ?? [])
    .map((error) => formatSaveError(error))
    .filter((message) => message !== '' && message !== 'Unknown error');
  if (messages.length === 0) return 'Unknown insert error';
  const kept = messages.slice(0, MAX_ERRORS_PER_RECORD).join('; ');
  const more = messages.length - MAX_ERRORS_PER_RECORD;
  return more > 0 ? `${kept} (and ${more} more)` : kept;
}

/**
 * The records a duplicate rule matched when it refused a row, kept only when
 * they are of `objectApiName`.
 *
 * A rule may match across objects — a lead rule matching contacts is the
 * usual one — and a contact is not the lead the run was writing. A match that
 * does not say which object it is of is not kept either.
 */
export function duplicateRuleMatchIds(error: unknown, objectApiName: string): string[] {
  return duplicateRuleMatchOf(error, objectApiName).ids;
}

/**
 * The records a duplicate rule matched when it refused a row, of
 * `objectApiName` alone ({@link duplicateRuleMatchIds}), with the matching
 * rules that matched them and the names of the fields those compared: what
 * tells a match on a value the run wrote itself from one on a value read.
 */
export function duplicateRuleMatchOf(
  error: unknown,
  objectApiName: string,
): { ids: string[] } & DuplicateMatch {
  const none = { ids: [], fields: [], rules: [] };
  const parsed = saveErrorSchema.safeParse(error);
  if (!parsed.success) return none;
  if ((parsed.data.statusCode ?? parsed.data.errorCode) !== DUPLICATE_RULE_ERROR) return none;
  const result = duplicateResultSchema.safeParse(
    parsed.data.duplicateResult ?? parsed.data.duplicateResut,
  );
  if (!result.success) return none;
  const ids: string[] = [];
  const fields = new Set<string>();
  /** Fields an entry says the record holds as the row does, or does not say how. */
  const same = new Set<string>();
  /** Fields an entry says a fuzzy method found alike. */
  const near = new Set<string>();
  const rules = new Set<string>();
  for (const match of result.data.matchResults ?? []) {
    for (const { record, fieldDiffs } of match.matchRecords ?? []) {
      const types = [match.entityType, record?.attributes?.type].filter(
        (t): t is string => typeof t === 'string',
      );
      if (types.length === 0 || types.some((t) => t !== objectApiName)) continue;
      if (!record?.Id) continue;
      ids.push(record.Id);
      if (match.rule) rules.add(match.rule);
      for (const { name, difference } of fieldDiffs ?? []) {
        if (!name) continue;
        fields.add(name);
        if (difference === undefined || difference === 'Same') same.add(name);
        else if (difference === 'Similar') near.add(name);
      }
    }
  }
  const differing = [...fields].filter((name) => !same.has(name));
  const alike = differing.filter((name) => near.has(name));
  return {
    ids,
    fields: [...fields],
    ...(differing.length > 0 ? { differing } : {}),
    ...(alike.length > 0 ? { near: alike } : {}),
    rules: [...rules],
  };
}

/**
 * One record's save result in the form the stages read. Anything that is not
 * a save result is reported as a refusal rather than read as a success.
 *
 * @param raw - One entry of what jsforce's `create` or `upsert` returned.
 * @param objectApiName - The object written, to keep only its duplicate matches.
 */
export function toSaveOutcome(raw: unknown, objectApiName: string): SaveOutcome {
  const parsed = saveResultSchema.safeParse(raw);
  if (!parsed.success) {
    const message = 'Salesforce returned a save result of an unexpected shape';
    return {
      id: '',
      success: false,
      errors: [message],
      errorDetails: [saveErrorDetail(message)],
    };
  }
  const errors = parsed.data.errors ?? [];
  const ruled = errors.map((error) => duplicateRuleMatchOf(error, objectApiName));
  const matches = ruled.flatMap(({ ids }) => ids);
  const fields = [...new Set(ruled.flatMap((match) => match.fields))];
  // Different only where no error's answer found it the same.
  const same = new Set(
    ruled.flatMap((match) => match.fields.filter((f) => !match.differing?.includes(f))),
  );
  const differing = [...new Set(ruled.flatMap((match) => match.differing ?? []))].filter(
    (field) => !same.has(field),
  );
  const near = differing.filter((field) => ruled.some((match) => match.near?.includes(field)));
  const rules = [...new Set(ruled.flatMap((match) => match.rules))];
  return {
    id: parsed.data.id ?? '',
    success: parsed.data.success,
    // An upsert says whether it created the row or wrote over one the target
    // held; dropped here, every updated row read as one the run created.
    ...(parsed.data.created !== undefined ? { created: parsed.data.created } : {}),
    errors: errors.map(formatSaveError),
    errorDetails: errors.map(saveErrorDetail),
    ...(matches.length > 0 ? { duplicateMatchIds: matches } : {}),
    ...(fields.length + rules.length > 0
      ? {
          duplicateMatch: {
            fields,
            ...(differing.length > 0 ? { differing } : {}),
            ...(near.length > 0 ? { near } : {}),
            rules,
          },
        }
      : {}),
  };
}

/** Every save result of a call, whether jsforce returned an array or a single one. */
export function toSaveOutcomes(raw: unknown, objectApiName: string): SaveOutcome[] {
  return (Array.isArray(raw) ? raw : [raw]).map((entry) => toSaveOutcome(entry, objectApiName));
}

/** The code an error's text opens with, as the writers and a Bulk API job write it. */
const LEADING_CODE = /^\s*([A-Z][A-Z0-9_]*)\s*:/;

/** The code of a refused row's error itself, never one its message quotes; nothing when it has none. */
function ownCodeOf(
  outcome: Pick<SaveOutcome, 'errors' | 'errorDetails'>,
  index: number,
): string | undefined {
  const code = outcome.errorDetails?.[index]?.statusCode;
  if (code !== undefined && code !== NO_STATUS_CODE) return code;
  return LEADING_CODE.exec(outcome.errors[index])?.[1];
}

/** Whether an error's own code is a duplicate's: a unique index's, or a duplicate rule's. */
const isDuplicateCode = (code: string): boolean =>
  code === ALREADY_EXISTS_ERROR || code === DUPLICATE_RULE_ERROR;

/** Whether a refusal's words quote a duplicate's, whatever the code it came under. */
export function quotesADuplicate(message: string): boolean {
  return isAlreadyExistsError(message) || isDuplicateRuleError(message);
}

/**
 * Whether a row was refused under another code than a duplicate's, by a
 * message that quotes a duplicate all the same. A trigger or a flow of the
 * target relays so what refused a record it wrote itself: the record named is
 * the one that automation met, which may be of the row's own object.
 */
export function relaysADuplicate(
  outcome: Pick<SaveOutcome, 'success' | 'errors' | 'errorDetails'>,
): boolean {
  if (outcome.success) return false;
  return outcome.errors.some((message, i) => {
    if (!quotesADuplicate(message)) return false;
    const code = ownCodeOf(outcome, i);
    return code !== undefined && !isDuplicateCode(code);
  });
}

/** What a row refused so says besides the target's words. */
export const RELAYED_DUPLICATE_NOTE =
  'Not linked to the record this refusal names: a trigger or a flow of the target relays it, and ' +
  'that record is the one the automation met, which may not be this one.';

/**
 * What a refused row says about the record the target already holds.
 *
 * Every error must be a duplicate refusal: a row refused for anything else as
 * well is a row that could not have been written, whatever else exists. It is
 * read by the error's own code: the duplicate a trigger or a flow relays
 * ({@link relaysADuplicate}) named the record that automation met, and the
 * children of the row went under it. Every
 * id named must pass {@link canonicalRecordId}, a rule refusal must name at
 * least one record of the object, and all of them together must come down to
 * one record — two candidates is a guess.
 *
 * @param outcome - The row's save result.
 * @param keyPrefix - Key prefix of the object written, when known.
 */
export function existingRecordOf(
  outcome: Pick<SaveOutcome, 'success' | 'errors' | 'errorDetails' | 'duplicateMatchIds'>,
  keyPrefix?: string | null,
): ExistingRecordVerdict {
  if (outcome.success || outcome.errors.length === 0) return { kind: 'none' };
  if (!outcome.errors.every(quotesADuplicate) || relaysADuplicate(outcome)) {
    return { kind: 'none' };
  }

  const candidates = new Set<string>();
  let untrusted = false;
  for (const [i, message] of outcome.errors.entries()) {
    if (!message.includes(ALREADY_EXISTS_ERROR)) continue;
    // Without a code of its own, the message may quote another's refusal.
    const named =
      ownCodeOf(outcome, i) === undefined ? undefined : recordIdInDuplicateValue(message);
    const id = named ? canonicalRecordId(named, keyPrefix) : undefined;
    if (id) candidates.add(id);
    else untrusted = true;
  }
  const matches = outcome.duplicateMatchIds ?? [];
  if (outcome.errors.some((m) => m.includes(DUPLICATE_RULE_ERROR)) && matches.length === 0) {
    untrusted = true;
  }
  for (const named of matches) {
    const id = canonicalRecordId(named, keyPrefix);
    if (id) candidates.add(id);
    else untrusted = true;
  }

  if (untrusted || candidates.size !== 1) return { kind: 'unidentified' };
  return { kind: 'linked', id: [...candidates][0] };
}
