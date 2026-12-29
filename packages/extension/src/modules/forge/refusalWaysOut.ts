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
 *   Where the source has a field of the target's name too, both are named:
 *   without the mapped one, the other goes in its place, and the refusal
 *   comes back.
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

/** What names a field as `--exclude` reads it. */
export interface NamesToExclude {
  /** The fields `--map` renames on the object, by source name. */
  renamed?: Readonly<Record<string, string>>;
  /** The names of the object's fields in the source, in lower case. */
  sourceFields?: ReadonlySet<string>;
}

/** What says which ways out work for a refused row. */
export interface WaysOutFacts extends NamesToExclude {
  /** Whether a duplicate rule of the target refused the row, rather than a value it holds unique. */
  byRule: boolean;
  /** The fields the contact point stage drew on the row. */
  drawn?: ReadonlySet<string>;
  /**
   * Whether the target lets a row go without a field; absent when its
   * describe could not be read, and none is offered to be left out.
   */
  mayBeLeftOut?: (field: string) => boolean;
}

/**
 * The names of the source's fields to leave out for the object to go without
 * `field`, one of the target's: the field mapped to it, and the source's own
 * of that name, which goes in once the mapped one no longer does.
 */
function sourceNamesOf(field: string, { renamed = {}, sourceFields }: NamesToExclude): string[] {
  const from = Object.keys(renamed).filter((name) => renamed[name] === field);
  if (from.length === 0) return [field];
  const itsOwn = sourceFields?.has(field.toLowerCase()) === true && renamed[field] === undefined;
  return itsOwn ? [...from, field] : from;
}

/** The fields left out of the object, when the target lets a row go without each; nothing otherwise. */
function leavingOut(
  objectApiName: string,
  fields: readonly string[],
  { mayBeLeftOut, ...names }: Omit<WaysOutFacts, 'byRule' | 'drawn'>,
): string[] {
  if (mayBeLeftOut === undefined || !fields.every(mayBeLeftOut)) return [];
  const excluded =
    fields.length > NAMED_FIELDS
      ? `--exclude ${objectApiName}.<Field> for each`
      : fields
          .flatMap((field) => sourceNamesOf(field, names))
          .map((name) => `--exclude ${objectApiName}.${name}`)
          .join(' ');
  return [
    `leave ${fields.length === 1 ? fields[0] : 'each of them'} out of ` +
      `${objectApiName}'s fields (${excluded})`,
  ];
}

/** What has a row a duplicate rule refused written all the same. */
const RULE_OFF = "turn the target's duplicate rule off while the run writes";

/** What clones again a record whose copy an earlier clone, which drew it another name, left in the target. */
const CLONED_BEFORE =
  'If that record is the copy an earlier clone made of it, delete what that clone created first, or match the ' +
  'records by an External ID (--upsert).';

/**
 * The ways to have a row refused on a phone number its source shares with
 * another person written: its own number in the source, which the run then
 * draws a fictional one of its own for, or none. One whose name the run
 * replaces (`nameReplaced`) may be cloned a second time, which nothing in the
 * target tells: what clones it again is said too.
 */
export function waysToWriteApart(
  objectApiName: string,
  fields: readonly string[],
  facts: Omit<WaysOutFacts, 'drawn'> & { nameReplaced?: boolean },
): string {
  const ways = [
    'give it another number in the source',
    ...leavingOut(objectApiName, fields, facts),
    ...(facts.byRule ? [RULE_OFF] : []),
  ];
  return (
    `To have it written as a new record, ${ways.join(', or ')}.` +
    (facts.nameReplaced === true ? ` ${CLONED_BEFORE}` : '')
  );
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
