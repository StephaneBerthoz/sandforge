/**
 * The fields masked since a checkpoint a rewind sets aside: those the preview
 * it acts on set aside, and said.
 *
 * Which of them a value from before the masking would be written back in is
 * read of the org (`maskedInDoubt.ts`), and answers another way once someone
 * changed a record: asked again as the rewind began, a field its preview had
 * compared was set aside for every record of the object, and the rewind ended
 * well having left the changes it had said it would give back, without a word
 * of them. So the preview keeps its answer in its folder, and the rewind holds
 * to it. A record changed since is no longer as it was confirmed: it is left,
 * and named (`changedSincePreview`).
 *
 * One change is not told that way: a masking that ended after the preview. It
 * reads live records alone, and one the preview had in the recycle bin would
 * come back with what it never read. The rewind is refused then, for another
 * preview to say it, unless nothing of that masking is left in the org.
 */

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as z from 'zod';
import type { CheckpointRefusal, RewindMaskedSince } from '@sandforge/shared';
import { changedSince, latest, minuteOf, type DataChangeMark } from './dataChangeMarks.js';
import { maskedInDoubt, type MaskedInDoubtInput } from './maskedInDoubt.js';
import { CHECKPOINT_FILE_MODE, makePrivateDir } from './OrgCheckpointStore.js';

/** The file of a preview's folder that keeps what it set aside. */
export const MASKED_SHOWN_FILE = 'masked-since.json';

const shownSchema = z.object({
  /** When the last masking or erasure kept of the org by then ended; none when none was kept. */
  upTo: z.iso.datetime().optional(),
  /** What the preview said of the fields masked since (`RewindDiff.maskedSince`). */
  maskedSince: z
    .object({
      fields: z.array(z.string()),
      madeAgain: z.array(z.string()).optional(),
      notCompared: z.array(z.string()).optional(),
      at: z.iso.datetime(),
      maskedAt: z.record(z.string(), z.iso.datetime()).optional(),
      givenBack: z.literal(true).optional(),
    })
    .optional(),
});

/** Keep, in a preview's folder, what it said of the fields masked since, read of `marks`. */
export async function keepMaskedShown(
  previewDir: string,
  marks: readonly DataChangeMark[],
  maskedSince: RewindMaskedSince | undefined,
): Promise<void> {
  const upTo = marks.reduce<string | undefined>((last, { at }) => latest(last, at), undefined);
  await makePrivateDir(previewDir);
  await writeFile(
    join(previewDir, MASKED_SHOWN_FILE),
    JSON.stringify({ upTo, maskedSince } satisfies z.input<typeof shownSchema>),
    { encoding: 'utf8', mode: CHECKPOINT_FILE_MODE },
  );
}

/** What a preview kept; undefined for one an earlier version read. */
async function keptShown(previewDir: string): Promise<z.output<typeof shownSchema> | undefined> {
  let kept: string;
  try {
    kept = await readFile(join(previewDir, MASKED_SHOWN_FILE), 'utf8');
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
  return shownSchema.parse(JSON.parse(kept));
}

/** What the answer is read from: what the doubt is, the preview's folder, and the org's name. */
export interface MaskedShownInput extends MaskedInDoubtInput {
  previewDir: string;
  orgName: string;
}

/**
 * The fields masked since a rewind sets aside, as its preview did; or its
 * refusal, once a masking ended after that preview whose values are still in
 * the org.
 *
 * @throws {OrgReadStopped} When the run was stopped.
 * @throws When what the preview kept does not read: taken for nothing, it
 *   would have masked values written over.
 */
export async function maskedAsShown(
  input: MaskedShownInput,
): Promise<{ masked?: RewindMaskedSince } | { refusal: CheckpointRefusal }> {
  const { previewDir, orgName, marks, checkpoint } = input;
  const shown = await keptShown(previewDir);
  // An earlier version set aside, and named, all that the marks alone say.
  if (shown === undefined) return input.maskedSince ? { masked: input.maskedSince } : {};
  const { upTo, maskedSince } = shown;
  const later = marks.filter(
    ({ at }) => upTo === undefined || !(Date.parse(at) <= Date.parse(upTo)),
  );
  const since = changedSince(later, checkpoint).maskedSince;
  // Asked to give back what was masked, a preview is not one to a rewind that
  // is not: its yes was said to a list this masking is not on.
  const left =
    maskedSince?.givenBack === true
      ? since
      : await maskedInDoubt({ ...input, marks: later, maskedSince: since });
  if (left !== undefined) return { refusal: maskedAfterPreviewRefusal(orgName, left) };
  return maskedSince ? { masked: maskedSince } : {};
}

/** The refusal of a rewind for the fields `masked` after its preview was read. */
function maskedAfterPreviewRefusal(orgName: string, masked: RewindMaskedSince): CheckpointRefusal {
  const { fields, madeAgain = [], notCompared = [], at } = masked;
  const named = [...new Set([...fields, ...madeAgain, ...notCompared])];
  return {
    code: 'REWIND_PREDATES_ERASURE',
    message:
      `DataOps masked ${named.join(', ')} in ${orgName} on ${minuteOf(at)}, after the preview ` +
      'was read: it does not say what the rewind would leave of them. Rewind refused; preview ' +
      'it again, then rewind on what the new one says. No record was written.',
    reasons: [{ code: 'maskedAfterPreview', names: named, at }],
  };
}
