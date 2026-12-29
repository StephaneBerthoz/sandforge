/**
 * The fields the records of a `forge` resource went without, read from the
 * answer of its clone: those the org to fill takes no value of
 * (`result.fieldsNotWritten`), that hold a file's content, read masked from
 * the source, or refused as the records went in (`clone/fieldsLeftEmpty.ts`),
 * and the links whose record is
 * not in the clone (`clone/linksLeftEmpty.ts`).
 *
 * The clone names each, with why, and ends with 0: its records are there,
 * those fields empty. Its answer was read without them, so an apply that
 * filled an org short of the permission set of its fields said "applied" and
 * no more. The plan names those the dry run knows, the apply names them all
 * under the step that ran the clone, and its `--json` keeps them there. With
 * them, the Knowledge articles it published, or would
 * (`clone/publishedArticles.ts`), and the orders it gave their status without
 * all of their products (`clone/statusGivenShort.ts`).
 */
import { z } from 'zod';
import type {
  ForgeDirectRelations,
  ForgeFieldNotWritten,
  ForgeFieldNotWrittenReason,
} from '@sandforge/shared';
import { ACCOUNT_CONTACT_RELATION } from '../../../src/core/common/platformRecords.js';
import { forgeDirectRelationsWords } from '../../../src/modules/forge/stages/DirectRelations.js';
import {
  encryptedFieldsLeftOutSchema,
  fieldsLeftEmptyNotes,
  fileContentFieldsLeftOutSchema,
  lookupLeftEmptySchema,
  writtenWithoutFieldsSchema,
} from '../../clone/fieldsLeftEmpty.js';
import { fieldsNotWrittenNotes } from '../../clone/fieldsNotWritten.js';
import { cloneReportsSchema, linksLeftEmptyNotes } from '../../clone/linksLeftEmpty.js';
import { articleNotes, articlesSchema } from '../../clone/publishedArticles.js';
import { statusGivenShortNotes } from '../../clone/statusGivenShort.js';
import { countSchema } from './common.js';

/** Each reason a clone gives, all of them: one added to its type is one to add here. */
const REASONS = {
  absent: 'absent',
  hidden: 'hidden',
  'not-creatable': 'not-creatable',
  unclassified: 'unclassified',
} as const satisfies { [Reason in ForgeFieldNotWrittenReason]: Reason };

const relationsFields = z.object({ records: countSchema, fields: z.array(z.string()) });

/** What a clone gave the relations it linked to those the platform makes of a contact with its account. */
const directRelationsSchema = z.object({
  records: countSchema,
  given: countSchema,
  refusal: z.string().optional(),
  without: relationsFields.extend({ refusal: z.string() }).optional(),
  kept: relationsFields.optional(),
  wouldGive: relationsFields.optional(),
}) satisfies z.ZodType<Omit<ForgeDirectRelations, 'filled'>>;

/**
 * What the `result` of a clone holds of them, a dry run's too: each list
 * absent when it names none, and from a clone made before it was given.
 */
export const forgeFieldsLeftOut = {
  fieldsNotWritten: z
    .array(
      z.object({
        objectApiName: z.string().min(1),
        field: z.string().min(1),
        reason: z.enum(REASONS),
        rows: countSchema,
        unclassifiedBecause: z.string().optional(),
      }) satisfies z.ZodType<ForgeFieldNotWritten>,
    )
    .optional(),
  fileContentFieldsLeftOut: fileContentFieldsLeftOutSchema.optional(),
  encryptedFieldsLeftOut: encryptedFieldsLeftOutSchema.optional(),
  writtenWithoutFields: writtenWithoutFieldsSchema.optional(),
  // The ids of the records are the clone's to verify, no one else's to read.
  lookupsLeftEmptyByFilter: z.array(lookupLeftEmptySchema.omit({ recordIds: true })).optional(),
  // The relations linked to those the platform makes; the ids of those it filled are the removal's to read.
  directRelations: directRelationsSchema.optional(),
  // Not fields: the articles published, or that would be, said under the same step.
  articles: articlesSchema.optional(),
};

const resultSchema = z.object({
  ...forgeFieldsLeftOut,
  // What the clone reports, a failure or not: a dry run read before it gives none.
  errors: cloneReportsSchema.optional(),
});

const notesOf = (result: z.infer<typeof resultSchema>, dryRun: boolean): string[] => [
  ...fieldsNotWrittenNotes(result.fieldsNotWritten, dryRun),
  ...fieldsLeftEmptyNotes(result, dryRun),
  ...linksLeftEmptyNotes(result.errors, dryRun),
  ...statusGivenShortNotes(result.errors),
  ...forgeDirectRelationsWords(result.directRelations).map(
    (words) => `${ACCOUNT_CONTACT_RELATION}: ${words}`,
  ),
  ...articleNotes(result.articles, dryRun),
];

/** What a plan says of them, from the result of the resource's dry run: nothing when it names none. */
export function forgeFieldNotes(result: z.infer<typeof resultSchema>): string[] {
  return notesOf(result, true);
}

/** The lines a step of a forge resource's run says under it; none for the answer of another script. */
export function forgeFieldLines(answer: unknown): string[] {
  const read = z.object({ result: resultSchema }).safeParse(answer);
  return read.success ? notesOf(read.data.result, false).map((note) => `      ${note}`) : [];
}
