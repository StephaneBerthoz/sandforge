/**
 * What the errors of a channel say, by the page they are sent to.
 *
 * The hooks every page waits on its requests with (`useMessageResponse.ts`)
 * come with the shell, which holds the words of what every page may be
 * refused. What one page alone is refused is said by that page, whose words
 * load with it.
 */

/** What a page says of an error, in the interface language; nothing of one it does not know. */
export type SaidByPage = (
  code: string | null,
  payload: Record<string, unknown>,
) => string | undefined;

const pages = new Map<string, Set<SaidByPage>>();

/** Have `say` asked first of each error sent on `errorType`, from now on. */
export function sayErrorsOf(errorType: string, say: SaidByPage): void {
  const known = pages.get(errorType) ?? new Set();
  pages.set(errorType, known.add(say));
}

/** What a page loaded says of an error of the channel, or nothing. */
export function saidByPage(
  errorType: string,
  code: string | null,
  payload: Record<string, unknown>,
): string | undefined {
  for (const say of pages.get(errorType) ?? []) {
    const said = say(code, payload);
    if (said !== undefined) return said;
  }
  return undefined;
}
