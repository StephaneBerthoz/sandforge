import type { RewindDiffObject, RewindMaskedSince } from '../types/checkpoint.types.js';

/** What a preview says of the required fields set aside of the records it counts to make again. */
type RemadeRequired = NonNullable<RewindDiffObject['toRecreateRequired']>;

/** How many of the records a preview counts to make again Salesforce refuses, every object together. */
export function remadeRefused(
  objects: ReadonlyArray<Pick<RewindDiffObject, 'toRecreateRequired'>>,
): number {
  return objects.reduce((sum, object) => sum + (object.toRecreateRequired?.refused?.count ?? 0), 0);
}

/**
 * What a preview says of the required fields set aside, once a rewind of some
 * objects makes again `toRecreate` of the records it was counted on: nothing
 * when it makes none, and never more records than it makes.
 */
export function remadeRequiredWithin(
  required: RemadeRequired | undefined,
  toRecreate: number,
): RemadeRequired | undefined {
  if (required === undefined || toRecreate === 0) return undefined;
  const { madeUp, refused } = required;
  return {
    ...(madeUp ? { madeUp: { ...madeUp, count: Math.min(madeUp.count, toRecreate) } } : {}),
    ...(refused ? { refused: { ...refused, count: Math.min(refused.count, toRecreate) } } : {}),
  };
}

/**
 * What has a rewind write what the checkpoint holds of `fields` on a record
 * of `objectApiName` it makes again: those to compare again, and whether it
 * is to give back what was masked. A field both masked since and not compared
 * needs the two.
 *
 * @param masked - Of `fields`, those masked since.
 */
export function waysToWriteBack(
  objectApiName: string,
  fields: readonly string[],
  masked: readonly string[],
  maskedSince: Pick<RewindMaskedSince, 'notCompared'> | undefined,
): { untick: string[]; unmask: boolean } {
  const notCompared = new Set((maskedSince?.notCompared ?? []).map((field) => field.toLowerCase()));
  return {
    untick: fields.filter(
      (field) =>
        !masked.includes(field) || notCompared.has(`${objectApiName}.${field}`.toLowerCase()),
    ),
    unmask: masked.length > 0,
  };
}
