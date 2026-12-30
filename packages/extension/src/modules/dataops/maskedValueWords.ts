/**
 * What a masking says, as it ends, of the fields that do not hold what their
 * rule writes: the field, why, how many records hold another value, nothing,
 * or still what they held, and the method that field takes. The org said
 * `DUPLICATE_VALUE` of two contacts and the run its count of refused records:
 * nothing told that a rule was the cause, nor which to change.
 */

import type { AnonymizationMethod, MaskedValueAhead, MaskedValueInstead } from '@sandforge/shared';
import { refusedByTheOrg } from './changedMeanwhile.js';
import { firstNamed } from './heldBySnapshot.js';
import { refusedToStay } from './refusedToStay.js';
import { addValue, type ValueInstead } from './maskedValues.js';
import { notAllowedOf, rowsToResume, type MaskingTally } from './maskingTally.js';
import type { GivenApart } from './valuesApart.js';

/** The Ids a sentence names: a result carries the others. */
const IDS_SAID = 5;

/** Each method as the page and the templates name it. */
const METHOD_NAMES: Readonly<Partial<Record<AnonymizationMethod, string>>> = {
  mask: 'Mask',
  hash: 'Hash',
  fake: 'Fake',
  nullify: 'Nullify',
  shuffle: 'Shuffle',
  truncate: 'Truncate',
  constant: 'Constant',
  preserve_format: 'Preserve format',
  redact: 'Redact',
};

/** A method in a sentence. */
export function methodName(method: AnonymizationMethod): string {
  return METHOD_NAMES[method] ?? method;
}

/** Add to an object's tally what a batch came to. */
export function noteValues(
  tally: Pick<MaskingTally, 'values'>,
  { values, keepsIds }: { values: readonly ValueInstead[]; keepsIds: readonly string[] },
): void {
  if (values.length === 0) return;
  const sum = (tally.values ??= { fields: [], keep: 0, keepIds: [] });
  for (const value of values) addValue(sum.fields, value);
  sum.keep += keepsIds.length;
  sum.keepIds = firstNamed([...sum.keepIds, ...keepsIds]);
}

/** Add to the tallies of a run the values it made up before the org was asked: see `ValuesApart`. */
export function noteGivenApart(
  tallies: readonly MaskingTally[],
  given: readonly GivenApart[],
): void {
  for (const { objectApiName, fieldApiName: field, method, why: by, records, methods } of given) {
    const tally = tallies.find((each) => each.objectApiName === objectApiName);
    if (!tally) continue;
    const sum = (tally.values ??= { fields: [], keep: 0, keepIds: [] });
    addValue(sum.fields, { field, method, by, madeUp: records, emptied: 0, kept: 0, methods });
  }
}

/** Why a field does not hold what its rule writes. */
function why({ method, by, said }: Pick<MaskedValueInstead, 'method' | 'by' | 'said'>): string {
  const name = methodName(method);
  switch (by) {
    case 'repeats':
      return `${name} writes one value for several records, and the org takes each value once`;
    case 'duplicate':
      return `another record holds what ${name} writes, and the org takes each value once`;
    case 'too-long':
      return `${name} writes more characters than the field takes`;
    case 'picklist':
      return `what ${name} writes is not on the field's list`;
    case 'required':
      return 'the org requires a value there';
    case 'rule':
      return `the org refused what ${name} writes${said ? `: "${said.replace(/[.\s]+$/, '')}"` : ''}`;
    default:
      return `the org refused what ${name} writes`;
  }
}

/**
 * What to change, where one method does; what the org would have to, where a
 * record keeps its value and none does. Nothing to say where the run wrote
 * what the org takes and no method would by itself. No method does, of the
 * records tried with every value alone: the others are to be tried.
 */
function whatToChange({ by, kept, untried = 0, methods }: MaskedValueInstead): string {
  const triedAll = kept - untried;
  const change =
    methods.length > 0
      ? ` Give the field ${methodsSaid(by, methods)} in a template.`
      : triedAll > 0
        ? ` No method writes a value the org takes there for ${triedAll} record(s): change in the ` +
          'org what refuses them, then mask these records again.'
        : '';
  return untried > 0
    ? `${change} ${untried} record(s) that keep theirs were not tried with every value: a run ` +
        'stops trying one that 200 records like them were refused. Mask these on their own, by ' +
        'their Ids, and the run tries them all.'
    : change;
}

/** The methods to give a field, in a sentence. */
function methodsSaid(
  by: MaskedValueInstead['by'],
  methods: readonly AnonymizationMethod[],
): string {
  const names = methods.filter((each) => each !== 'constant').map(methodName);
  if (names.length === methods.length) {
    return names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names.at(-1)}` : names[0];
  }
  const value = by === 'picklist' ? 'a value of its list' : 'a value the org takes';
  return `${[...names, ''].join(', ')}${names.length > 0 ? 'or ' : ''}Constant with ${value}`;
}

/** What a run writes in place of what the rule does, by why the org does not take it. */
const AHEAD: Readonly<Record<MaskedValueAhead['by'], string>> = {
  repeats: 'a run gives the others a made-up value there',
  'too-long': 'a run gives each record a made-up value there',
  required: 'a run gives each record a made-up value there',
};

/**
 * Of an object about to be masked, a line per field whose rule the org does
 * not take on every record (`valuesAhead`): why, what a run writes instead,
 * and the method that field takes.
 */
export function valuesAheadLines(
  objectApiName: string,
  ahead: readonly MaskedValueAhead[] = [],
): string[] {
  return ahead.map((value) => {
    const said =
      value.by === 'repeats' && value.method !== 'constant'
        ? `${methodName(value.method)} can write the same value for several records, and the org takes each value once`
        : why(value);
    return (
      `${objectApiName}.${value.field}: ${said}, so ${AHEAD[value.by]}. ` +
      `Give the field ${methodsSaid(value.by, value.methods)} in a template.`
    );
  });
}

/** Of a run, the fields whose records hold another value than their rule writes, and what to change. */
export function maskedValuesSentence(tallies: readonly MaskingTally[]): string {
  return tallies
    .flatMap(({ objectApiName, values }) =>
      (values?.fields ?? []).map((value) => {
        const held = [
          ...(value.madeUp > 0 ? [`${value.madeUp} record(s) hold a made-up value there`] : []),
          ...(value.emptied > 0 ? [`${value.emptied} record(s) hold nothing there`] : []),
          ...(value.kept > 0
            ? [`${value.kept} record(s) keep what they held there, the rest of them masked`]
            : []),
        ];
        return (
          ` ${objectApiName}.${value.field}: ${why(value)}, so ${held.join(', ')}.` +
          whatToChange(value)
        );
      }),
    )
    .join('');
}

/**
 * The records of a run that still hold a real value, named by their Ids: those
 * the org refused, but for the ones it refused any change of, which another
 * sentence names (`notAllowedSentence`), and those that keep one. Those left
 * as someone changed them are named with their own (`changedMeanwhile.ts`).
 */
export function stillHoldSentence(tallies: readonly MaskingTally[]): string {
  const named = (ids: readonly string[], records: number): string =>
    ids.slice(0, IDS_SAID).join(', ') + (records > IDS_SAID ? '…' : '');
  return tallies
    .flatMap((tally) => {
      const { objectApiName, values } = tally;
      const apart = notAllowedOf(tally);
      const refused = tally.refused - (apart?.records ?? 0) - (tally.changedMeanwhile ?? 0);
      const ids = refusedByTheOrg(tally.refusedIds, tally).filter((id) => !apart?.ids.includes(id));
      return [
        ...(refused > 0 && ids.length > 0
          ? [` Refused: ${objectApiName} ${named(ids, refused)}.`]
          : []),
        ...(values && values.keep > 0
          ? [` Still holding a value: ${objectApiName} ${named(values.keepIds, values.keep)}.`]
          : []),
      ];
    })
    .join('');
}

/** What lets a resume mask the records the org refused. */
const REFUSED_AGAIN =
  'would be refused again for the same reason: change in the org what refuses them, then ' +
  'resume, or mask them with a rule the org takes';

/**
 * What a resume of a run would do, said as it ends: it masks what the run
 * left; but the records the org refused for what they hold, or for what the
 * rules write, it refuses the same way until one or the other changes. The run
 * offered Resume for them, and Resume offered itself again.
 *
 * @param history - Whether the run left some of the field history or the
 *   posts it was asked to delete.
 */
export function resumeSentence(
  tallies: readonly MaskingTally[],
  resumable: boolean,
  history = false,
): string {
  const left = rowsToResume(tallies);
  if (!resumable) return '';
  if (left === 0) {
    return history
      ? ' Resume deletes what it left of the history and the feed, and masks nothing again.'
      : '';
  }
  const again = refusedToStay(tallies);
  if (again === 0) return ' Resume masks only what this run left.';
  return again >= left
    ? ` A resume does not help yet: the ${again} record(s) it would mask ${REFUSED_AGAIN}.`
    : ` Resume masks only what this run left; ${again} of the ${left} record(s) ${REFUSED_AGAIN}.`;
}

/** The same of a run in slices, whose set says how it goes on. */
export function refusedAgainSentence(tallies: readonly MaskingTally[]): string {
  const again = refusedToStay(tallies);
  return again > 0 ? ` ${again} record(s) the org refused ${REFUSED_AGAIN}.` : '';
}
