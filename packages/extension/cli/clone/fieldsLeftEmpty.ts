/**
 * What a clone's result says of the fields its records went without though the
 * target has them: those that hold a file's content, whose address alone a
 * read gives (`fileContentFieldsLeftOut`), those read masked from the source
 * (`encryptedFieldsLeftOut`), those refused by the target as the records went
 * in and left out of them (`writtenWithoutFields`), or lookups a lookup filter
 * refused, as they went in or once every record was there
 * (`lookupsLeftEmptyByFilter`). Those the target takes no value of at all are
 * in `fieldsNotWritten.ts`.
 *
 * The clone reads them back to verify a run; an environment says them of a
 * clone it ran. In one place, so that a name changed is changed for both.
 */
import { z } from 'zod';
import {
  encryptedViewWords,
  type ForgeFieldRefusal,
  type ForgeFieldsLeftOut,
  type ForgeWrittenWithoutFields,
} from '@sandforge/shared';
import { theFirstValue } from '../../src/core/common/refusedFields.js';
import { API_NAME_RE, summaryIdSchema } from '../removal/sweepCli.js';

const apiNameSchema = z.string().regex(API_NAME_RE);
const countSchema = z.number().int().nonnegative();

/** What refused a field rows were written again without, as the summary says it. */
export const REFUSED_IT: Readonly<Record<ForgeFieldRefusal, string>> = {
  'validation-rule': 'a validation rule refused it',
  'restricted-picklist': 'a restricted picklist refused its value',
  'lookup-filter': 'a lookup filter refused the record it names',
  'inactive-owner': 'the target holds the owner it names inactive',
  'invalid-email': 'the target does not take its value as an email address',
};

/**
 * Why encrypted fields are left out of the records, as the summary says it:
 * `unread` is why the source would not say whether its user views them.
 */
export function leftOutEncrypted(unread: string | undefined): string {
  return (
    'encrypted, never copied as masks: ' +
    encryptedViewWords(unread, 'the user the source is read as')
  );
}

/**
 * What a clone's results, and an Autopilot run's, say of the encrypted fields
 * read masked: a line for why, one per object. None when it left none out.
 */
export function encryptedLeftOutLines(
  leftOut: readonly ForgeFieldsLeftOut[] | undefined,
): string[] {
  if (!leftOut || leftOut.length === 0) return [];
  return [
    `left out, ${leftOutEncrypted(leftOut[0].encryptedUnread)} (${leftOut.length} object(s)):`,
    ...leftOut.map(({ objectApiName, fields }) => `  ${objectApiName}  ${fields.join(', ')}`),
  ];
}

/** Each refusal a clone tells, all of them: one added to its type is one to add here. */
const REFUSALS = {
  'validation-rule': 'validation-rule',
  'restricted-picklist': 'restricted-picklist',
  'lookup-filter': 'lookup-filter',
  'inactive-owner': 'inactive-owner',
  'invalid-email': 'invalid-email',
} as const satisfies { [Refusal in ForgeFieldRefusal]: Refusal };

/** `result.fileContentFieldsLeftOut` of a clone: by object, the fields it left out of every record. */
export const fileContentFieldsLeftOutSchema = z.array(
  z.object({ objectApiName: apiNameSchema, fields: z.array(apiNameSchema) }),
);

/** `result.encryptedFieldsLeftOut` of a clone. */
export const encryptedFieldsLeftOutSchema = z.array(
  z.object({
    objectApiName: apiNameSchema,
    fields: z.array(apiNameSchema),
    encryptedUnread: z.string().optional(),
  }),
);

/**
 * `result.writtenWithoutFields` of a clone: `reason` is the org's own
 * message, which may quote the value it refused.
 */
export const writtenWithoutFieldsSchema = z.array(
  z.object({
    objectApiName: apiNameSchema,
    rows: countSchema.optional(),
    fields: z.array(
      z.object({
        field: apiNameSchema,
        refusedBy: z.enum(REFUSALS).optional(),
        reason: z.string().optional(),
        rows: countSchema.optional(),
        replacedWith: z.string().optional(),
        firstOf: z.enum(['record-type', 'list']).optional(),
      }),
    ),
  }),
);

/** One of `result.lookupsLeftEmptyByFilter` of a clone. */
export const lookupLeftEmptySchema = z.object({
  objectApiName: apiNameSchema,
  field: apiNameSchema,
  records: countSchema,
  recordIds: z.array(summaryIdSchema),
});

/** What a clone's result holds of them, each list absent when it has none. */
export interface FieldsLeftEmpty {
  fileContentFieldsLeftOut?: z.infer<typeof fileContentFieldsLeftOutSchema> | undefined;
  encryptedFieldsLeftOut?: z.infer<typeof encryptedFieldsLeftOutSchema> | undefined;
  writtenWithoutFields?: z.infer<typeof writtenWithoutFieldsSchema> | undefined;
  lookupsLeftEmptyByFilter?:
    | ReadonlyArray<Omit<z.infer<typeof lookupLeftEmptySchema>, 'recordIds'>>
    | undefined;
}

/**
 * What a clone's summary says of the records refused by a validation rule on
 * the fields it named, by a restricted picklist on their value, or by the
 * lookup filter of a lookup the target lets be empty, and written again
 * without them: in the target, each short of a value the source held. Each
 * field says which refused it; one recorded before a picklist's refusal was
 * written again is a rule's.
 */
export function writtenAgainLines(withoutFields: readonly ForgeWrittenWithoutFields[]): string[] {
  if (withoutFields.length === 0) return [];
  return [
    '',
    `written again without a field the target refused (${withoutFields.length} object(s)):`,
    ...withoutFields.flatMap(({ objectApiName, fields }) =>
      fields.map(
        ({ field, refusedBy = 'validation-rule', reason, rows, replacedWith, firstOf }) => {
          const now =
            replacedWith === undefined
              ? ''
              : ` — written with "${replacedWith}", ${theFirstValue(firstOf)}`;
          return `  ${objectApiName}.${field}  ${rows} record(s) — ${REFUSED_IT[refusedBy]}${now} — ${reason}`;
        },
      ),
    ),
  ];
}

/**
 * What an environment's plan and its apply say of them, a line a field and
 * what refused it. Never the org's message: it may quote what the record
 * holds, and these lines end in the log of a pipeline, which others read.
 */
export function fieldsLeftEmptyNotes(left: FieldsLeftEmpty, dryRun: boolean): string[] {
  const files = (left.fileContentFieldsLeftOut ?? []).map(
    ({ objectApiName, fields }) =>
      `${objectApiName}: ${dryRun ? 'would be left empty' : 'left empty'}, as they hold a ` +
      `file's content: ${fields.join(', ')}`,
  );
  const masked = (left.encryptedFieldsLeftOut ?? []).map(
    ({ objectApiName, fields, encryptedUnread }) =>
      `${objectApiName}: ${dryRun ? 'would be sent' : 'sent'} without ${fields.join(', ')}: ` +
      leftOutEncrypted(encryptedUnread),
  );
  const refused = new Map<string, { said: string; rows: number; why: string }>();
  const at = (
    objectApiName: string,
    field: string,
    refusedBy: ForgeFieldRefusal,
    how = `written without ${field}`,
  ) => {
    const key = `${objectApiName}.${how} ${refusedBy}`;
    const entry = refused.get(key) ?? {
      said: `${objectApiName}: ${how}`,
      rows: 0,
      why: REFUSED_IT[refusedBy],
    };
    refused.set(key, entry);
    return entry;
  };
  for (const { objectApiName, fields } of left.writtenWithoutFields ?? []) {
    for (const refusal of fields) {
      const { field, refusedBy = 'validation-rule', reason, rows = 0 } = refusal;
      const how =
        refusal.replacedWith === undefined
          ? undefined
          : `written with ${theFirstValue(refusal.firstOf)} in ${field}`;
      const entry = at(objectApiName, field, refusedBy, how);
      entry.rows += rows;
      if (reason !== undefined) {
        entry.why = `${REFUSED_IT[refusedBy]}; --json gives the org's message`;
      }
    }
  }
  // Every lookup a filter refused, those named above among them.
  for (const { objectApiName, field, records } of left.lookupsLeftEmptyByFilter ?? []) {
    const entry = at(objectApiName, field, 'lookup-filter');
    entry.rows = Math.max(entry.rows, records);
  }
  return [
    ...files,
    ...masked,
    ...[...refused.values()].map(
      ({ said, rows, why }) =>
        `${said}${rows > 0 ? ` on ${rows} row${rows === 1 ? '' : 's'}` : ''}: ${why}`,
    ),
  ];
}
