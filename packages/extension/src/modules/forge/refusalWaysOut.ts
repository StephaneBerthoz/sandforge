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

/**
 * The ways out of a row refused on `fields`, named as the row was sent: under
 * the target's names.
 */
export function waysOut(
  objectApiName: string,
  fields: readonly string[],
  { byRule, drawn, mayBeLeftOut, renamed = {} }: WaysOutFacts,
): string {
  const sourceNames = new Map(Object.entries(renamed).map(([from, to]) => [to, from]));
  const excluded =
    fields.length > NAMED_FIELDS
      ? `--exclude ${objectApiName}.<Field> for each`
      : fields
          .map((field) => `--exclude ${objectApiName}.${sourceNames.get(field) ?? field}`)
          .join(' ');
  const ways = [
    ...(mayBeLeftOut !== undefined && fields.every(mayBeLeftOut)
      ? [
          `leave ${fields.length === 1 ? fields[0] : 'each of them'} out of ` +
            `${objectApiName}'s fields (${excluded})`,
        ]
      : []),
    ...(fields.every((field) => drawn?.has(field))
      ? ['keep its contact points as read (--keep-contact-points)']
      : []),
  ];
  const ruleOff = "turn the target's duplicate rule off while the run writes";
  if (ways.length > 0) {
    return byRule
      ? `To have it linked, ${ways.join(', ')}; or ${ruleOff}, and it is written as a new record.`
      : `To have it linked, ${ways.join(', or ')}.`;
  }
  const required = mayBeLeftOut ? fields.filter((field) => !mayBeLeftOut(field)) : [];
  return (
    (required.length > 0
      ? `The target requires ${namedFields(required)}, which a row cannot go without. `
      : '') +
    (byRule
      ? `To have it written as a new record, ${ruleOff}.`
      : `To have it linked, have the run write ${namedFields(fields)} as read.`)
  );
}
