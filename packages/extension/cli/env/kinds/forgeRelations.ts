/**
 * What an environment reads, in the answers of a clone's removal and of its
 * preview, of the relations of contacts the org held whose empty fields the
 * clone had filled: emptied of them again, none deleted, and so in no count
 * of the records taken back.
 */

import * as z from 'zod';
import {
  relationsLeftOf,
  type EnvStepObject,
  type ForgeRelationsGivenBack,
} from '@sandforge/shared';
import { ACCOUNT_CONTACT_RELATION } from '../../../src/core/common/platformRecords.js';
import { relationsGivenBackWords } from '../../../src/modules/forge/relationsGivenBack.js';
import { countSchema } from './common.js';

/** The `relations` of a removal's result, and of a preview: absent from one that had none to empty. */
export const forgeRelationsSchema = z.object({
  planned: countSchema,
  givenBack: countSchema,
  alreadyEmpty: countSchema,
  keptChanged: countSchema,
  refused: countSchema,
  notVisible: countSchema.optional(),
  binUnread: z.literal(true).optional(),
  notReached: countSchema.optional(),
  reasons: z.array(z.string()),
}) satisfies z.ZodType<ForgeRelationsGivenBack>;

const removalSchema = z.object({ result: z.object({ relations: forgeRelationsSchema }) });
const previewSchema = z.object({ preview: z.object({ relations: forgeRelationsSchema }) });

/** Their words on one line, without the object's name. */
function wordsOf(said: ForgeRelationsGivenBack, what: 'removal' | 'preview'): string {
  return relationsGivenBackWords(said, what)
    .map((line) => line.trim())
    .join('; ')
    .replace(`${ACCOUNT_CONTACT_RELATION}: `, '');
}

/**
 * A removal step's objects, the relations among them: beside the records of
 * the same object the removal took, when it took some. A step that said
 * nothing of them ended partial for no reason its answer gave.
 */
export function withRelationsGivenBack(
  objects: readonly EnvStepObject[],
  answer: unknown,
): EnvStepObject[] {
  const read = removalSchema.safeParse(answer);
  if (!read.success) return [...objects];
  const said = read.data.result.relations;
  const own = objects.find(({ object }) => object === ACCOUNT_CONTACT_RELATION);
  const words = wordsOf(said, 'removal');
  const reason = [...(own?.reason !== undefined ? [own.reason] : []), words].join('; ');
  return [
    ...objects.filter((object) => object !== own),
    {
      object: ACCOUNT_CONTACT_RELATION,
      created: 0,
      deleted: 0,
      ...own,
      refused: (own?.refused ?? 0) + said.refused,
      kept: (own?.kept ?? 0) + relationsLeftOf(said),
      reason: reason.slice(0, 2_000),
    },
  ];
}

/** The relations a removal gave back, which it wrote to: none from another script's answer. */
export function relationsWritten(answer: unknown): number {
  const read = removalSchema.safeParse(answer);
  return read.success ? read.data.result.relations.givenBack : 0;
}

/** What the plan of a destroy says of them, from each run's preview. */
export function relationsPreviewNotes(previews: readonly unknown[]): string[] {
  return previews.flatMap((preview) => {
    const read = previewSchema.safeParse(preview);
    return read.success && read.data.preview.relations.planned > 0
      ? [
          `${ACCOUNT_CONTACT_RELATION}: ${wordsOf(read.data.preview.relations, 'preview')}, which ` +
            'are not deleted',
        ]
      : [];
  });
}
