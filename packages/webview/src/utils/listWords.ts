/**
 * Words joined as the interface language lists them — "a", "a and b",
 * "a, b and c" — with the language's own separators (`common.list.separator`
 * and `common.list.and`): a Japanese list is joined with 「、」, not ", and".
 *
 * @param t - Translates a key in the interface language.
 */
export function listWords(items: readonly string[], t: (key: string) => string): string {
  if (items.length <= 1) return items.join('');
  const separator = t('common.list.separator');
  const and = t('common.list.and');
  return `${items.slice(0, -1).join(separator)}${and}${items[items.length - 1]}`;
}

/**
 * A flow, a process or a rule as a list names it, with the package that hides
 * what it does where one does: no user of the org reads it, and a reader told
 * only that it was not read looked for a permission to give.
 *
 * Kept here, beside what the pages that name one load already: in a module of
 * its own it was a file more for each of them to fetch before it paints.
 *
 * @param name - What it is named by there, quoted or with its object as the list says it.
 * @param hiddenByPackage - The package, by its namespace; absent for one no package hides.
 */
export function withItsPackage(
  t: (key: string, options?: Record<string, unknown>) => string,
  name: string,
  hiddenByPackage: string | undefined,
): string {
  return hiddenByPackage === undefined
    ? name
    : t('common.hiddenByPackage', { name, package: hiddenByPackage });
}
