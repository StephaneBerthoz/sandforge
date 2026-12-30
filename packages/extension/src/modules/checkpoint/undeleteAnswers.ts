/**
 * What the org answers an undelete, one answer per id in their order: a list,
 * or one answer alone, each refusal's errors a list or one error.
 */

import { neverByItsOwnUndelete } from '../../core/removal/recycleBin.js';

/** The answers of `batch`, in its order: what is no answer reads as nothing. */
function answersTo(
  answer: unknown,
  batch: readonly string[],
): Array<{ id: string; success?: unknown; errors?: unknown }> {
  const answers: unknown[] = Array.isArray(answer) ? answer : [answer];
  return batch.map((id, place) => {
    const one = answers[place];
    if (typeof one !== 'object' || one === null) return { id };
    const { success, errors } = one as { success?: unknown; errors?: unknown };
    return { id, success, errors };
  });
}

/** The ids of `batch` whose undelete the org refused as not in the recycle bin. */
export function answeredNotInBin(answer: unknown, batch: readonly string[]): string[] {
  return answersTo(answer, batch).flatMap(({ id, success, errors }) => {
    if (success === true || errors === undefined) return [];
    const said = (Array.isArray(errors) ? errors : [errors]).some((error) => {
      const words =
        typeof error === 'string'
          ? error
          : typeof error === 'object' && error !== null
            ? String((error as { message?: unknown }).message ?? '')
            : '';
      return neverByItsOwnUndelete(words) !== undefined;
    });
    return said ? [id] : [];
  });
}

/**
 * The ids of `batch` whose undelete the org answered refused, whatever its
 * words: not brought back. A call that threw, or an answer missing or that
 * says neither, names none: the org may have brought them back all the same.
 */
export function answeredRefused(answer: unknown, batch: readonly string[]): string[] {
  return answersTo(answer, batch).flatMap(({ id, success }) => (success === false ? [id] : []));
}

/** The ids of `batch` the org answered it brought back. */
export function answeredBack(answer: unknown, batch: readonly string[]): string[] {
  return answersTo(answer, batch).flatMap(({ id, success }) => (success === true ? [id] : []));
}
