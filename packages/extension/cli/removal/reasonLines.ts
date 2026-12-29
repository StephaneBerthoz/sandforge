import { refusalAdviceLines } from '@sandforge/shared';

/**
 * Why a removal left records of an object, as the command prints it under the
 * object's counts: the org's words and the removal's own, then what to do
 * about those whose words send the reader the wrong way.
 */
export function reasonLines(reasons: readonly string[]): string[] {
  return [...reasons, ...refusalAdviceLines(reasons)].map((line) => `      ${line}`);
}
