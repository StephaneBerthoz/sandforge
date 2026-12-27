/**
 * The ways out a refused duplicate's note names: how to have a row the target
 * refused as a duplicate linked to the record it holds, or written all the
 * same. Each is offered only where it works.
 *
 * - The fields the run wrote itself left out of the object, when the target
 *   lets a row go without each: optional, or given a default. A field the
 *   target requires is never offered: left out, the row is refused for want
 *   of it. Named by the names `--exclude` reads, the source's: a field
 *   `--map` renames was named by the target's, which the command refused.
 * - The contact points kept as read, when the run drew them all.
 * - The target's duplicate rule turned off while the run writes, when a rule
 *   refused the row: it is then written as a new record.
 * - The fields written as read, when none of these is left.
 */

/** The most fields a note names; the rest are counted. */
const NAMED_FIELDS = 5;

/** The fields a note names, the rest counted. */
export function namedFields(fields: readonly string[]): string {
  const more = fields.length - NAMED_FIELDS;
  return `${fields.slice(0, NAMED_FIELDS).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

/** What says which ways out work for a refused row. */
export interface WaysOutFacts {
  /** Whether a duplicate rule of the target refused the row, rather than a value it holds unique. */
  byRule: boolean;
  /** The fields the contact point stage drew on the row. */
  drawn?: ReadonlySet<string>;
  /**
   * Whether the target lets a row go without a field; absent when its
   * describe could not be read, and none is offered to be left out.
   */
  mayBeLeftOut?: (field: string) => boolean;
  /** The fields `--map` renames on the object, by source name. */
  renamed?: Readonly<Record<string, string>>;
}

/** The fields left out of the object, when the target lets a row go without each; nothing otherwise. */
function leavingOut(
  objectApiName: string,
  fields: readonly string[],
  { mayBeLeftOut, renamed = {} }: Pick<WaysOutFacts, 'mayBeLeftOut' | 'renamed'>,
): string[] {
  if (mayBeLeftOut === undefined || !fields.every(mayBeLeftOut)) return [];
  const sourceNames = new Map(Object.entries(renamed).map(([from, to]) => [to, from]));
  const excluded =
    fields.length > NAMED_FIELDS
      ? `--exclude ${objectApiName}.<Field> for each`
      : fields
          .map((field) => `--exclude ${objectApiName}.${sourceNames.get(field) ?? field}`)
          .join(' ');
  return [
    `leave ${fields.length === 1 ? fields[0] : 'each of them'} out of ` +
      `${objectApiName}'s fields (${excluded})`,
  ];
}

/** What has a row a duplicate rule refused written all the same. */
const RULE_OFF = "turn the target's duplicate rule off while the run writes";

/**
 * The ways to have a row refused on a phone number its source shares with
 * another person written: its own number in the source, which the run then
 * draws a fictional one of its own for, or none.
 */
export function waysToWriteApart(
  objectApiName: string,
  fields: readonly string[],
  facts: Omit<WaysOutFacts, 'drawn'>,
): string {
  const ways = [
    'give it another number in the source',
    ...leavingOut(objectApiName, fields, facts),
    ...(facts.byRule ? [RULE_OFF] : []),
  ];
  return `To have it written as a new record, ${ways.join(', or ')}.`;
}

/**
 * The ways out of a row refused on `fields`, named as the row was sent: under
 * the target's names.
 */
export function waysOut(
  objectApiName: string,
  fields: readonly string[],
  facts: WaysOutFacts,
): string {
  const { byRule, drawn, mayBeLeftOut } = facts;
  const ways = [
    ...leavingOut(objectApiName, fields, facts),
    ...(fields.every((field) => drawn?.has(field))
      ? ['keep its contact points as read (--keep-contact-points)']
      : []),
  ];
  if (ways.length > 0) {
    return byRule
      ? `To have it linked, ${ways.join(', ')}; or ${RULE_OFF}, and it is written as a new record.`
      : `To have it linked, ${ways.join(', or ')}.`;
  }
  const required = mayBeLeftOut ? fields.filter((field) => !mayBeLeftOut(field)) : [];
  return (
    (required.length > 0
      ? `The target requires ${namedFields(required)}, which a row cannot go without. `
      : '') +
    (byRule
      ? `To have it written as a new record, ${RULE_OFF}.`
      : `To have it linked, have the run write ${namedFields(fields)} as read.`)
  );
}
