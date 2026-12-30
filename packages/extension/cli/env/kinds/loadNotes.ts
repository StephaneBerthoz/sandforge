/**
 * What a frozen load, or a replay, does that its counts say nothing of, as an
 * environment says it: the real addresses the dataset holds, the picklist
 * values that are not written as they were read, and the declared defaults
 * given. Of the plan a dry run printed, a note each; of the report of a run,
 * under its step.
 */

import type { FrozenPicklistAdjustment } from '@sandforge/shared';
import { picklistValuesRewritten } from '@sandforge/shared';
import { z } from 'zod';

import { defaultsGivenNotes } from '../../defaultsGiven.js';
import { contactPointsKeptLines } from '../../frozenKeptValues.js';
import { CHOOSE_VALUE, picklistsRewrittenNotes } from '../../picklistsRewritten.js';

const heldSchema = z.object({
  contactPointsKept: z.array(
    z.object({ field: z.string(), kind: z.enum(['email', 'phone']), values: z.number() }),
  ),
});

/** The real addresses and numbers a dataset frozen by an earlier version holds, of a plan or of a report. */
export function contactPointsKeptNotes(said: unknown): string[] {
  const read = heldSchema.safeParse(said);
  return read.success ? contactPointsKeptLines(read.data.contactPointsKept) : [];
}

const adjustmentsSchema = z.object({
  alignment: z.object({
    adjustments: z.array(
      z.object({
        objectApiName: z.string(),
        field: z.string(),
        referenceId: z.string(),
        value: z.string(),
        rule: z.union([
          z.object({ action: z.literal('clear') }),
          z.object({ action: z.literal('replace'), value: z.string() }),
        ]),
        scope: z.enum(['global', 'record-type', 'empty']),
      }) satisfies z.ZodType<FrozenPicklistAdjustment>,
    ),
  }),
});

/** The lines the step of a load, or of a replay, says under it, from the report of the run. */
export function loadNoteLines(report: unknown, chooseValue: string = CHOOSE_VALUE.load): string[] {
  const read = adjustmentsSchema.safeParse(report);
  return [
    ...contactPointsKeptNotes(report),
    ...picklistsRewrittenNotes(
      {
        picklistValuesRewritten: read.success
          ? picklistValuesRewritten(read.data.alignment.adjustments)
          : [],
      },
      chooseValue,
    ),
    ...defaultsGivenNotes(report),
  ].map((note) => `      ${note}`);
}
