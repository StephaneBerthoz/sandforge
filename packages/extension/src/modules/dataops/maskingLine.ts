/**
 * What tells two maskings of one org and one template apart: the objects each
 * addresses, and the filter it holds its rows to.
 *
 * Where a masking stopped was kept by its org and its template alone. A
 * masking of one lead, with the template of a masking of contacts that had
 * stopped, took its place and ended: five contacts kept their real values,
 * and `--resume` and `--abandon` answered that no masking had stopped. Every
 * state a masking keeps of where it stands (`MaskingCheckpointStore`, its
 * journal) is kept under its line, so that a run ends its own and no other.
 *
 * The rules, and the size of a run's slices, are left out: the same line run
 * again with a template edited since masks every one of its rows, and takes
 * the place of the run that stopped.
 */

import { createHash } from 'node:crypto';

import * as z from 'zod';

/** What a line is told by, as a key and the name of a file hold it. */
export const MASKING_LINE = /^[0-9a-f]{32}$/;

/**
 * The line of a masking: a digest of its objects, whatever their order and
 * their case, and of its filter.
 *
 * @param objects - The objects the run addresses, those its template names among them.
 * @param where - Its filter, as it was given; absent or blank for none.
 */
export function maskingLineOf(objects: readonly string[], where?: string): string {
  const names = [...new Set(objects.map((name) => name.toLowerCase()))].sort();
  return createHash('sha256')
    .update(JSON.stringify([names, where?.trim() ?? '']))
    .digest('hex')
    .slice(0, 32);
}

/**
 * What a masking was asked for, kept with each note of where it stands: its
 * line, and what its request named, so that another is asked for the same.
 * Absent from what an earlier version kept.
 */
export const maskingAskedSchema = z.object({
  line: z.string().regex(MASKING_LINE),
  /** The objects its request named; absent when it named none, and its template's were masked. */
  objects: z.array(z.string().min(1).max(255)).max(1_000).optional(),
  where: z.string().max(2_000).optional(),
});

/** What a masking was asked for: see {@link maskingAskedSchema}. */
export type AskedOfMasking = z.infer<typeof maskingAskedSchema>;

/**
 * What a masking is asked for, to keep with where it stands.
 *
 * @param request - What its request named.
 * @param planned - The objects the run addresses, once planned.
 */
export function askedOfMasking(
  request: { objects?: readonly string[]; where?: string },
  planned: readonly string[],
): AskedOfMasking {
  const where = request.where?.trim();
  return {
    line: maskingLineOf(planned, where),
    ...(request.objects ? { objects: [...request.objects] } : {}),
    ...(where ? { where } : {}),
  };
}
