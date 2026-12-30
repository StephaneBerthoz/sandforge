/**
 * What a gap's detail says on its line in a clone's dry run
 * (`simulationGapLines`).
 *
 * In a module of its own so that the clone only calls it.
 */
import type { ForgeGap } from '@sandforge/shared';
import { notLinkedNote } from '../../src/modules/forge/uniquePersonalFields.js';

/**
 * Why a real run links none of the rows of a gap whose value the run writes
 * itself, in the words of the refusal the writer leaves each of them with
 * (`notLinkedNote`): the dry run said "N value(s) already in the target" and
 * no more, and the rows went refused. Nothing for a gap without a field.
 */
function notLinkedClause(
  field: string | undefined,
  wrote: 'anonymized' | 'contact-point',
): string | undefined {
  if (field === undefined) return undefined;
  const note = notLinkedNote(field, wrote);
  return `${note.charAt(0).toLowerCase()}${note.slice(1).replace(/\.$/, '')}`;
}

/**
 * What a validation rule does of the lookups the run fills in once every
 * record is written, as the dry run judged it: the records it refuses then,
 * and those it may, its formula being one only the target evaluates.
 */
function ofTheSecondPass(detail: NonNullable<ForgeGap['detail']>): string[] {
  const lookups = detail['secondPassLookups'];
  if (!Array.isArray(lookups)) return [];
  const when = `as the run fills in ${lookups.join(', ')} once every record is written`;
  const refused = detail['secondPassRefused'];
  const unknown = detail['secondPassUnknown'];
  return [
    ...(typeof refused === 'number'
      ? [`refuses ${refused} record(s) ${when}, which stay without what the rule refused`]
      : []),
    ...(typeof unknown === 'number'
      ? [`may refuse ${unknown} record(s) ${when}: its formula cannot be evaluated before the run`]
      : []),
  ];
}

/**
 * What a gap's detail says on its line: a length, digits, the value written
 * instead, the values the target holds already and whether a real run links
 * the rows holding them, where to map.
 */
export function gapDetail(gap: ForgeGap): string {
  const detail = gap.detail ?? {};
  const parts: string[] = [];
  if (typeof detail['longest'] === 'number' && typeof detail['length'] === 'number') {
    parts.push(`longest ${detail['longest']} of ${detail['length']} characters`);
  }
  if (typeof detail['precision'] === 'number') {
    parts.push(`precision ${detail['precision']}, scale ${String(detail['scale'] ?? 0)}`);
  }
  if (typeof detail['replacement'] === 'string')
    parts.push(`written as "${detail['replacement']}"`);
  const converted = detail['amountsConverted'];
  if (Array.isArray(converted) && converted.length > 0) {
    parts.push(`amounts converted into it: ${converted.join(', ')}`);
  }
  if (detail['amountsAsRead'] === true)
    parts.push('amounts written as read, no rate converts them');
  if (typeof detail['colliding'] === 'number') {
    parts.push(`${detail['colliding']} value(s) already in the target`);
  }
  if (detail['linkedToTheRecordItNames'] === true) {
    parts.push('a real run links each row to the record the target holds');
  }
  if (detail['linkedIfSameName'] === true) {
    parts.push(
      'one holding a phone number kept for fiction only when that record carries its name, ' +
        'and refuses it otherwise',
    );
  }
  if (detail['nameReplaced'] === true) {
    parts.push(
      'a real run links a row holding a phone number kept for fiction only to a record that ' +
        'carries the name read, and refuses it otherwise: this run replaces the names, so ' +
        'nothing tells whether that record is its copy',
    );
  }
  // A number the run drew is said as one, never as a field it anonymizes.
  const wrote = detail['contactPointDrawn'] === true ? 'contact-point' : 'anonymized';
  const notLinked = detail['notLinked'] === true ? notLinkedClause(gap.field, wrote) : undefined;
  if (notLinked !== undefined) parts.push(notLinked);
  const mapTo = detail['mapTo'];
  if (Array.isArray(mapTo) && mapTo.length > 0) parts.push(`may map to ${mapTo.join(', ')}`);
  parts.push(...ofTheSecondPass(detail));
  if (detail['ignored'] === true) parts.push('ignored');
  return parts.length > 0 ? ` (${parts.join('; ')})` : '';
}

/**
 * What a real run does with a row the target refused in the rehearsal, on the
 * refusal's line: the row again without the field, once the other forms of an
 * address or a number the run made unreachable are tried; or those of the
 * fields the rule reads, when it names none.
 */
export function sentAgainWords(gap: ForgeGap): string {
  const detail = gap.detail ?? {};
  const reads = detail['readsUnreachable'];
  return (
    (detail['otherFormsFirst'] === true
      ? ' (a real run first tries it again with another form of the address or the number, ' +
        'which reaches no one either, then without the field unless the target requires it)'
      : detail['writtenWithoutTheField'] === true
        ? ' (a real run writes it again without the field)'
        : '') +
    (Array.isArray(reads)
      ? ` (its rule reads ${reads.join(', ')}, which the run writes ` +
        'unreachable: a real run tries it again with another form that reaches no one, then ' +
        'without the field unless the target requires it; refused each time, the row stays out)'
      : '')
  );
}
