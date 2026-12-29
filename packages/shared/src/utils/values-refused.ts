import type { ValueRefused } from '../types/sync.types.js';

/** The Ids a line names before it counts the rest. */
const IDS_NAMED = 10;

/**
 * The first of `ids`, and how many more there are, `count` in all: `003…,
 * 003… (+12)`. In no language: the page and the command line both print it.
 */
export function idsNamed(ids: readonly string[], count = ids.length): string {
  const named = ids.slice(0, IDS_NAMED);
  const more = Math.max(0, count - named.length);
  return [named.join(', '), ...(more > 0 ? [`(+${more})`] : [])].filter((part) => part).join(' ');
}

/** `Contact.Email: 003…, 003…`: a value an org no longer takes, and the records it was refused on. */
export function valueRefusedOn(value: ValueRefused): string {
  return `${value.objectApiName}.${value.field}: ${idsNamed(value.ids, value.count)}`;
}
