/**
 * What an environment reads, in the answer of a clone's removal, of the Bulk
 * API jobs of the run the org was still writing: every record the run is
 * known to have created may be gone by then, and what a job writes after it
 * is there all the same, for the removal played again to take.
 */

import * as z from 'zod';
import type { EnvStepObject, ForgeJobUnderway } from '@sandforge/shared';
import { jobsStillWritingWords } from '../../../src/modules/forge/jobsUnderway.js';
import { countSchema } from './common.js';

/** The `underway` of a removal's result: absent from one that found no job still writing. */
export const forgeJobsUnderwaySchema = z.array(
  z.object({
    objectApiName: z.string().min(1),
    jobId: z.string().min(1),
    rows: countSchema,
    state: z.string().optional(),
    processed: countSchema.optional(),
    openUntil: z.string().optional(),
  }),
) satisfies z.ZodType<ForgeJobUnderway[]>;

const removalSchema = z.object({ result: z.object({ underway: forgeJobsUnderwaySchema }) });

/**
 * A removal step's objects, each job still writing said under the object of
 * its rows. A step that said nothing of it ended partial for no reason its
 * answer gave.
 */
export function withJobsStillWriting(
  objects: readonly EnvStepObject[],
  answer: unknown,
): EnvStepObject[] {
  const read = removalSchema.safeParse(answer);
  if (!read.success) return [...objects];
  return read.data.result.underway.reduce<EnvStepObject[]>(
    (said, job) => {
      const own = said.find(({ object }) => object === job.objectApiName);
      const reason = [
        ...(own?.reason !== undefined ? [own.reason] : []),
        ...jobsStillWritingWords([job], 'take the run back again'),
      ].join('; ');
      return [
        ...said.filter((object) => object !== own),
        {
          object: job.objectApiName,
          created: 0,
          refused: 0,
          deleted: 0,
          kept: 0,
          ...own,
          reason: reason.slice(0, 2_000),
        },
      ];
    },
    [...objects],
  );
}
