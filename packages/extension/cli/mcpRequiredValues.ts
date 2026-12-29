/**
 * The value of a field only the target of a clone requires, given by a call
 * of the MCP server: `defaultValues`, a list of {object, field, value}.
 *
 * A clone reads such values from the file its `--config` names, so the
 * server writes them to one as the script starts and takes it away as it
 * ends: `<handle>.config.json` beside the files of its run, its owner's
 * alone. The line the server logs and answers names the file, never a value.
 * The dry run says which fields to ask the person about
 * ({@link requiredFieldWords}). Told until then to clone from a terminal, an
 * agent could do nothing about the one refusal that stops every record of an
 * object.
 */

import { rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { forgeConfigSchema, type ForgeDefaultValue } from '@sandforge/shared';
import * as z from 'zod';
import { makePrivateDir } from '../src/modules/checkpoint/OrgCheckpointStore.js';
import { configPathOf, writePrivate } from './mcpRuns.js';

/** What `--config`, named by a clone's lines, is to the tools that take `defaultValues`. */
export const CONFIG_WORDS =
  "is the file the server writes this tool's defaultValues to for the run, taken away once it " +
  'has ended.';

/** The argument that gives the fields only the target requires their values. */
export const defaultValuesOf = () =>
  forgeConfigSchema.shape.defaultValues.describe(
    'Values for fields target requires and the clone leaves empty, each {object, field, value}, ' +
      'as {"object":"Account","field":"Region__c","value":"EMEA"}: every record of object that ' +
      'reaches the field empty is created with it. A dry run names the fields to give one; ask ' +
      'the person using you for each value, and give the real run what its dry run was given.',
  );

/** An object of an answer's list and the records it counts, or nothing when it does not read as one. */
const countedSchema = z
  .object({
    objectApiName: z.string(),
    rows: z.number().optional().catch(undefined),
    read: z.number().optional().catch(undefined),
  })
  .nullable()
  .catch(null);

const listOf = <S extends z.ZodType>(item: S) => z.array(item).catch([]);

/** What a clone's `--json` answer says of what it writes, and of the fields it leaves empty. */
const answerSchema = z.object({
  writePlan: z
    .object({ objects: listOf(countedSchema).optional() })
    .optional()
    .catch(undefined),
  result: z
    .object({ readByObject: listOf(countedSchema).optional() })
    .optional()
    .catch(undefined),
  targetGaps: z
    .object({
      gaps: listOf(
        z
          .object({
            kind: z.string(),
            objectApiName: z.string(),
            field: z.string(),
            answeredBy: z.string().optional(),
            detail: z
              .object({ personAccountsOnly: z.boolean().optional() })
              .optional()
              .catch(undefined),
          })
          .nullable()
          .catch(null),
      ),
    })
    .optional()
    .catch(undefined),
});

/**
 * The objects a clone's answer says it writes records of: of a dry run, those
 * its write plan holds rows of (`writePlan.objects`); of a run, those it read
 * rows of to clone (`result.readByObject`). None when it says neither.
 */
export function objectsTheCloneWrites(answer: unknown): Set<string> {
  const said = answerSchema.safeParse(answer).data;
  const listed =
    said?.writePlan?.objects?.filter((o) => (o?.rows ?? 0) > 0) ??
    said?.result?.readByObject?.filter((o) => (o?.read ?? 0) > 0) ??
    [];
  return new Set(listed.flatMap((o) => o?.objectApiName ?? []));
}

/**
 * What the answer of a clone says of the fields only its target requires,
 * which the clone does not write and no decision of its gives a value
 * (`targetGaps`, `required_field_missing` with no `answeredBy`): every record
 * of their object refused by a real run, and the `defaultValues` that give
 * them one, to ask the person for. Of a field only a person account holds,
 * every person account (`personAccountsOnly`).
 *
 * Of the objects the clone writes alone ({@link objectsTheCloneWrites}): the
 * gaps are read of every object of the graph, those it reaches and writes
 * nothing of too. Run for real, a clone of three leads said a field of
 * Account, an object it wrote no record of, would have every account
 * refused, for a clone that went through.
 *
 * Of a dry run given values, the call that writes is told to give them
 * again: nothing keeps them from one call of `clone_record` or
 * `clone_records` to the next, as the plan of `clone_org_plan` does
 * (`kept`), and a run without them has every record refused that its dry run
 * said would go.
 */
export function requiredFieldWords(
  call: {
    tool: string;
    target: string;
    dryRun: boolean;
    defaultValues?: readonly ForgeDefaultValue[] | undefined;
    kept?: true;
  },
  answer: unknown,
): string[] {
  const written = objectsTheCloneWrites(answer);
  const unanswered = (answerSchema.safeParse(answer).data?.targetGaps?.gaps ?? []).flatMap((gap) =>
    gap?.kind === 'required_field_missing' &&
    gap.answeredBy === undefined &&
    written.has(gap.objectApiName)
      ? [
          {
            object: gap.objectApiName,
            field: gap.field,
            personsOnly: gap.detail?.personAccountsOnly === true,
          },
        ]
      : [],
  );
  const given = call.defaultValues ?? [];
  if (unanswered.length === 0) {
    return given.length > 0 && call.dryRun && call.kept !== true
      ? [
          `This dry run was given defaultValues for ${given.map((v) => `${v.object}.${v.field}`).join(', ')}: ` +
            `give ${call.tool} the same with dryRun: false, or its run goes without them.`,
        ]
      : [];
  }
  const defaultValues = unanswered.map(({ object, field }) => ({ object, field, value: '…' }));
  return [
    ...unanswered.map(
      ({ object, field, personsOnly }) =>
        `${object}.${field} is a field ${call.target} requires that the clone does not write: a ` +
        `real run sees every ${personsOnly ? 'person account' : `record of ${object}`} refused, ` +
        `unless defaultValues gives it a value${personsOnly ? "; a company's account goes in without it" : ''}.`,
    ),
    `Ask the person using you for ${unanswered.length === 1 ? 'the value' : 'each value'}, then ` +
      `call ${call.tool} again${call.kept === true ? '' : ', its dry run first,'} with ` +
      `defaultValues: ${JSON.stringify(defaultValues)}` +
      `${given.length > 0 ? ', beside those this call gave' : ''}.`,
  ];
}

/** The values of a call as its script reads them: the words of its line, and the file taken away. */
export interface ValuesKept {
  /** `--config <file>`, or nothing for a call that gave none. */
  line: string[];
  remove: () => Promise<void>;
}

/**
 * Write the values a call gave to the file its script reads them from,
 * beside the summary its run may write, its owner's alone. A server killed
 * before it could take the file away leaves it to the sweep of the next one
 * (`McpRuns.sweep`).
 */
export async function valuesKept(
  values: readonly ForgeDefaultValue[] | undefined,
  launch: { handle: string; summary: string },
): Promise<ValuesKept> {
  if (values === undefined || values.length === 0) {
    return { line: [], remove: () => Promise.resolve() };
  }
  const dir = dirname(launch.summary);
  const file = configPathOf(dir, launch.handle);
  await makePrivateDir(dir);
  await writePrivate(file, `${JSON.stringify({ defaultValues: values })}\n`);
  return {
    line: ['--config', file],
    remove: () => rm(file, { force: true }).catch(() => undefined),
  };
}
