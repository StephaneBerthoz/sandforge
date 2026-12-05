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
