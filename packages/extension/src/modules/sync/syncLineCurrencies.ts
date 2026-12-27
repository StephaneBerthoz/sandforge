/**
 * The lines of a Sync whose price goes in another currency than their
 * opportunity.
 *
 * The platform refuses such a line, row by row: `FIELD_INTEGRITY_EXCEPTION:
 * pricebook entry currency code does not match opportunity currency code`. A
 * run writes both in the currency the source holds them in, or in the
 * target's corporate one when it does not hold that one active, by the same
 * rule: they go in one currency. A mapping, a transformation or an add-on
 * that sets `CurrencyIsoCode` of one of them alone takes them apart, and the
 * simulation counted every line written.
 */

import { PRICEBOOK_ENTRY_CURRENCY_FIELD, PRICEBOOK_ENTRY_OBJECT } from '@sandforge/shared';

const OPPORTUNITY = 'Opportunity';
const OPPORTUNITY_LINE = 'OpportunityLineItem';

/** Whether the lines of a run are held against the currency a record of `objectApiName` goes in. */
export function isPricedByCurrency(objectApiName: string): boolean {
  return objectApiName === OPPORTUNITY || objectApiName === PRICEBOOK_ENTRY_OBJECT;
}

/**
 * What a run and a simulation say of the lines the target refuses for the
 * currency of their price: one line of text per pair of currencies.
 *
 * @param lines - The rows sent, as the source read them.
 * @param currencyOf - The currency a source record goes in with in this run;
 *   nothing for one it does not write, which holds no line to anything.
 */
export function linesPricedApart(
  objectApiName: string,
  lines: ReadonlyArray<Readonly<Record<string, unknown>> | undefined>,
  currencyOf: (sourceId: unknown) => string | undefined,
): string[] {
  if (objectApiName !== OPPORTUNITY_LINE) return [];
  const apart = new Map<string, { priced: string; sold: string; rows: number }>();
  for (const line of lines) {
    const sold = currencyOf(line?.['OpportunityId']);
    const priced = currencyOf(line?.['PricebookEntryId']);
    if (sold === undefined || priced === undefined || sold === priced) continue;
    const pair = `${priced}|${sold}`;
    const known = apart.get(pair);
    if (known) known.rows++;
    else apart.set(pair, { priced, sold, rows: 1 });
  }
  return [...apart.values()].map(
    ({ priced, sold, rows }) =>
      `${rows} ${OPPORTUNITY_LINE} record${rows === 1 ? '' : 's'}: ` +
      `${rows === 1 ? 'its price goes' : 'their prices go'} in ${priced} and ` +
      `${rows === 1 ? 'its opportunity' : 'their opportunities'} in ${sold}, and the target org ` +
      `refuses a line priced in another currency than its opportunity. Set ` +
      `${PRICEBOOK_ENTRY_CURRENCY_FIELD} by no mapping, transformation or add-on of ` +
      `${OPPORTUNITY} or ${PRICEBOOK_ENTRY_OBJECT}: both then go in one currency.`,
  );
}
