/**
 * The state and country picklists of a Developer Edition, as its describe of
 * Account gave them (`fixtures/address-picklists.json`): Salesforce's standard
 * lists, every country in the describe's order, which `validFor` counts by,
 * and the states of a few countries, each with its real `validFor` and the
 * country it decodes to, read apart when the file was made.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SeedDescribeField } from './describedFields';

interface AddressPicklistsFile {
  countries: Array<[code: string, label: string]>;
  states: Array<[code: string, label: string, country: string, validFor: string]>;
}

const read = JSON.parse(
  readFileSync(join(__dirname, 'fixtures', 'address-picklists.json'), 'utf8'),
) as AddressPicklistsFile;

/** The countries, `[code, label]`, in the describe's order. */
export const LISTED_COUNTRIES: ReadonlyArray<readonly [string, string]> = read.countries;

/** The states kept, `[code, label, country, validFor]`. */
export const LISTED_STATES: ReadonlyArray<readonly [string, string, string, string]> = read.states;

/**
 * The fields of one address of a describe on an org with state and country
 * picklists: its two picklists, the state's depending on the country's, and
 * the two text fields the org fills from them.
 *
 * @param prefix - What the address's fields begin with: `Billing`, `Mailing`, nothing for a lead.
 * @param labelOf - The label the org shows a country under; its English name unless told.
 */
export function addressFields(
  prefix: string,
  labelOf: (code: string, label: string) => string = (_code, label) => label,
): SeedDescribeField[] {
  return [
    {
      name: `${prefix}CountryCode`,
      type: 'picklist',
      createable: true,
      controllerName: null,
      picklistValues: LISTED_COUNTRIES.map(([code, label]) => ({
        value: code,
        label: labelOf(code, label),
        active: true,
        validFor: null,
      })),
    },
    {
      name: `${prefix}StateCode`,
      type: 'picklist',
      createable: true,
      controllerName: `${prefix}CountryCode`,
      picklistValues: LISTED_STATES.map(([code, label, , validFor]) => ({
        value: code,
        label,
        active: true,
        validFor,
      })),
    },
    { name: `${prefix}Country`, type: 'string', createable: true, length: 80 },
    { name: `${prefix}State`, type: 'string', createable: true, length: 80 },
  ];
}

/** The same address on an org without the picklists: its two text fields alone. */
export function addressTextFields(prefix: string): SeedDescribeField[] {
  return [
    { name: `${prefix}Country`, type: 'string', createable: true, length: 80 },
    { name: `${prefix}State`, type: 'string', createable: true, length: 80 },
  ];
}

const STATE_REFUSAL =
  "There's a problem with this state, even though it may appear correct. Please select a " +
  'state from the list of valid states.';
const COUNTRY_REFUSAL =
  "There's a problem with this country, even though it may appear correct. Please select a " +
  'country/territory from the list of valid countries.';

/** How such an org answers a record it refuses: as the REST path gives a row. */
export interface AddressRefusal {
  error: string;
  errorDetails: Array<{ statusCode: string; message: string; fields: string[] }>;
}

/**
 * Why an org with state and country picklists refuses a record's address, as
 * a Developer Edition with them answered: a country it does not list, a code
 * and a text that name two countries, and a state its country does not list,
 * by its code or by its text — a text matched to the label, which an org
 * that never changed them holds as its integration value. An empty value
 * sets nothing. Its states are those the fixture decoded apart, not what the
 * code under test reads off `validFor`.
 *
 * @param prefix - What the address's fields begin with: `Billing`, `Mailing`, nothing for a lead.
 */
export function addressRefusal(
  record: Readonly<Record<string, unknown>>,
  prefix: string,
): AddressRefusal | undefined {
  const refused = (field: string, message: string): AddressRefusal => ({
    error: `FIELD_INTEGRITY_EXCEPTION: ${message}`,
    errorDetails: [{ statusCode: 'FIELD_INTEGRITY_EXCEPTION', message, fields: [field] }],
  });
  const valueOf = (field: string): unknown => {
    const value = record[`${prefix}${field}`];
    return value === null || value === '' ? undefined : value;
  };
  let country: string | undefined;
  const code = valueOf('CountryCode');
  if (code !== undefined) {
    if (!LISTED_COUNTRIES.some(([listed]) => listed === code)) {
      return refused(`${prefix}CountryCode`, COUNTRY_REFUSAL);
    }
    country = String(code);
  }
  const text = valueOf('Country');
  if (text !== undefined) {
    const byText = LISTED_COUNTRIES.find(([, label]) => label === text)?.[0];
    if (!byText || (country !== undefined && byText !== country)) {
      return refused(`${prefix}Country`, COUNTRY_REFUSAL);
    }
    country = byText;
  }
  const listed = LISTED_STATES.filter(([, , of]) => of === country);
  const stateCode = valueOf('StateCode');
  if (stateCode !== undefined && !listed.some(([listedCode]) => listedCode === stateCode)) {
    return refused(`${prefix}StateCode`, STATE_REFUSAL);
  }
  const stateText = valueOf('State');
  if (stateText !== undefined && !listed.some(([, label]) => label === stateText)) {
    return refused(`${prefix}State`, STATE_REFUSAL);
  }
  return undefined;
}
