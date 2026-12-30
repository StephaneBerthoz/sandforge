/**
 * What is said of the records tied to those a masking masks, which keep what
 * they hold: before the run, as it ends, and by its verification. Counts,
 * object and field names, codes: never a value.
 */

import type {
  MaskingFoundAs,
  MaskingTiedField,
  MaskingTiedObject,
  MaskingTiedVerified,
} from '@sandforge/shared';
import { TIED_PAST_BOUND } from '@sandforge/shared';

/** What a value of the people masked was found as, in words. */
const FOUND_AS: Readonly<Record<MaskingFoundAs, string>> = {
  email: 'email address',
  phone: 'phone number',
  name: "person's name",
  company: 'company name',
};

/** `names` as a sentence lists them: `Task, Event and Case`. */
export function listed(names: readonly string[]): string {
  return names.length < 2
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/** Why records were not read or counted: the bound by what lifts it, a refusal by its code. */
function whyUnread(code: string): string {
  return code === TIED_PAST_BOUND ? 'the bound of requests came first' : code;
}

/** Of each object tied, how many records: `12 Task, at least 40 EmailMessage, Case not counted (…)`. */
export function tiedCounts(tied: readonly MaskingTiedObject[]): string {
  return tied
    .map(({ objectApiName, records, atLeast, unread }) =>
      records === null
        ? `${objectApiName} not counted (${whyUnread(unread ?? 'READ_REFUSED')})`
        : `${atLeast ? 'at least ' : ''}${records} ${objectApiName}`,
    )
    .join(', ');
}

/** The way out of emails, which Salesforce lets no one change. */
export function emailsWay(onPage: boolean): string {
  return (
    'Salesforce lets no one change an email sent or received: delete those emails ' +
    (onPage
      ? '(EmailMessage, on the Emptying tab)'
      : '(sandforge empty --target <alias> --objects EmailMessage)') +
    ', or make the copy again, anonymized'
  );
}

/**
 * What takes away what those records hold: a masking of every object at once,
 * which finds in their texts the names of the people it masks; and, for the
 * emails, what is left to do.
 *
 * @param after - Of a run that ended: the people it masked have another name
 *   by now, and no other run finds the first one in a text.
 */
export function tiedWays(
  tied: readonly MaskingTiedObject[],
  { onPage, after }: { onPage: boolean; after: boolean },
): string[] {
  const maskable = tied.filter((one) => !one.neverChanged).map((one) => one.objectApiName);
  const ways: string[] = [];
  if (maskable.length > 0) {
    const together = onPage
      ? 'the template Recognized personal fields'
      : 'sandforge dataops anonymize --org <alias> --anonymize-everything, with no --object';
    ways.push(
      `${listed(maskable)} ${maskable.length > 1 ? 'are' : 'is'} masked in one run with the ` +
        `people they name, those names found in their texts too, by ${together}` +
        (after
          ? '. The people this run masked are named otherwise by now: restore the values it kept ' +
            'first, or the names stay in those texts'
          : ''),
    );
  }
  if (tied.some((one) => one.neverChanged)) ways.push(emailsWay(onPage));
  return ways;
}

/**
 * What a run says of them as it ends, and a simulation of one; nothing when
 * none is tied.
 */
export function tiedSentence(
  tied: readonly MaskingTiedObject[] | undefined,
  { onPage, after = true }: { onPage: boolean; after?: boolean },
): string {
  if (tied === undefined || tied.length === 0) return '';
  const ways = tiedWays(tied, { onPage, after });
  return (
    ` Not masked: records of other objects tied to these, which keep what they hold, a name or ` +
    `an address of the people masked among it: ${tiedCounts(tied)}.` +
    ways.map((way) => ` ${way}.`).join('')
  );
}

/** What a dry run says of them, a line each; none when none is tied. */
export function tiedLines(tied: readonly MaskingTiedObject[] | undefined): string[] {
  if (tied === undefined || tied.length === 0) return [];
  return [
    `  not masked: records of other objects tied to these, which keep what they hold, a name or ` +
      `an address of the people masked among it: ${tiedCounts(tied)}`,
    ...tiedWays(tied, { onPage: false, after: false }).map((way) => `    ${way}`),
  ];
}

/** A field that holds a value of the people masked, in words: `ToAddress (email address) on 2`. */
export function tiedFieldWords({ fieldApiName, as, records }: MaskingTiedField): string {
  return `${fieldApiName} (${FOUND_AS[as]}) on ${records}`;
}

/** What the tied records read come to: those that hold one, and the objects not read to their end. */
export function tiedTotals(tied: readonly MaskingTiedVerified[]): {
  read: number;
  holding: MaskingTiedVerified[];
  unread: MaskingTiedVerified[];
} {
  return {
    read: tied.reduce((sum, one) => sum + one.read, 0),
    holding: tied.filter((one) => one.holding > 0),
    unread: tied.filter((one) => one.unread !== undefined),
  };
}

/**
 * What a verdict says of the records tied to those verified, after what it
 * says of these: the two apart, as no rule of the masking named the first.
 * Nothing where the verification did not look, and where none is tied.
 */
export function tiedVerdictWords(tied: readonly MaskingTiedVerified[] | undefined): string {
  if (tied === undefined || tied.length === 0) return '';
  const { read, holding, unread } = tiedTotals(tied);
  const notRead =
    unread.length > 0
      ? ` Not read to the end, so more may hold one: ${unread
          .map((one) => `${one.objectApiName} (${whyUnread(one.unread!)})`)
          .join(', ')}.`
      : '';
  if (holding.length > 0) {
    return (
      ' Records of other objects tied to them, which the masking was not asked for, still hold a ' +
      `name, an address or a number it took away: ${holding
        .map((one) => `${one.holding} ${one.objectApiName}`)
        .join(', ')}.${notRead}`
    );
  }
  return (
    (read > 0
      ? ` None of the ${read} record(s) of other objects read that are tied to them holds one.`
      : '') + notRead
  );
}

/** The same in a few words, beside another verdict; undefined where they hold none and were read. */
export function tiedInShort(tied: readonly MaskingTiedVerified[] | undefined): string | undefined {
  const { holding, unread } = tiedTotals(tied ?? []);
  const said = [
    ...(holding.length > 0
      ? [
          'records of other objects tied to them, not masked, still hold a name, an address or a ' +
            `number it took away: ${holding.map((one) => `${one.holding} ${one.objectApiName}`).join(', ')}`,
        ]
      : []),
    ...(unread.length > 0
      ? [`${listed(unread.map((one) => one.objectApiName))} tied to them not read to the end`]
      : []),
  ];
  return said.length > 0 ? said.join('; ') : undefined;
}

/** What a verification says of them on a terminal, object by object and field by field. */
export function tiedVerifiedLines(
  tied: readonly MaskingTiedVerified[] | undefined,
  idsWords: (ids: readonly string[] | undefined, count: number) => string,
): string[] {
  if (tied === undefined) return [];
  if (tied.length === 0) return ['  tied to them: no record of another object'];
  const lines = ['  tied to them, and not masked by this run:'];
  for (const one of tied) {
    lines.push(
      `    ${one.objectApiName}: ${one.read} read, ${one.holding} still hold a name, an address ` +
        'or a number the masking took away' +
        (one.unread !== undefined ? `; not read to the end (${whyUnread(one.unread)})` : ''),
    );
    for (const field of one.fields) {
      lines.push(`      ${tiedFieldWords(field)} record(s)${idsWords(field.ids, field.records)}`);
    }
    for (const again of one.toReadAgain ?? []) {
      lines.push(
        `      to read again: ${again.fieldApiName} holds words that may be the name of someone ` +
          `anonymized, on ${again.records} record(s)${idsWords(again.ids, again.records)}`,
      );
    }
  }
  const holding = tiedTotals(tied).holding.map((one) => ({ ...one, records: one.holding }));
  for (const way of tiedWays(holding, { onPage: false, after: true })) lines.push(`    ${way}`);
  if (tied.some((one) => one.unread === TIED_PAST_BOUND)) {
    lines.push('    --max-requests reads the others');
  }
  return lines;
}
