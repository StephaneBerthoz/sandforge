/**
 * The addresses a seed draws, made to fit an org that holds states and
 * countries to its picklists.
 *
 * Such an org takes a state only from the list the record's country gives,
 * and Salesforce's own lists give none for France, Germany, Spain or the
 * United Kingdom. Asked for an account in France, Ile-de-France, a Developer
 * Edition with the picklists on refused it ("There's a problem with this
 * state, even though it may appear correct"), and so it refused Germany,
 * Bavaria; France with no state it took. Every account a French, German or
 * Spanish seed draws carries such a state: each would be refused, and every
 * contact and opportunity under them skipped. The orgs the gates ran on have
 * no such picklists, so nothing showed it.
 *
 * An address whose country the faker draws is written by its codes, as the
 * describe gives them: the country by the code its picklist lists the drawn
 * country under, the state by the code its country lists the drawn state
 * under, which is the city's own region, or by none when the country lists no
 * such state, its record then counted and said. The org fills the text fields
 * from the codes. A value a row gives, or a rule other than a random pick of
 * the address's picklists, is the user's, and goes as it is: the org judges
 * it. An object of an org without the picklists is written as before.
 */

import { resolveFakerMethod } from '@sandforge/shared';
import type { FieldRule, SeedRow } from '@sandforge/shared';
import { countryCodeOf } from './GeoCoherentGenerator.js';
import type { SeedDescribeField } from './describedFields.js';

/** One value of a picklist: what is written, and what the org shows. */
export interface ListedValue {
  code: string;
  label: string;
}

/** An address of an object whose state and country the org holds to its picklists. */
export interface AddressPicklist {
  /** The text fields a template names: `BillingCountry`, `BillingState`. */
  countryField: string;
  stateField: string;
  /** The picklists the org holds them to: `BillingCountryCode`, `BillingStateCode`. */
  countryCodeField: string;
  stateCodeField: string;
  /** The countries the org lists, its active ones. */
  countries: readonly ListedValue[];
  /** The active states each country lists, by the country's code; none for a country that lists none. */
  states: ReadonlyMap<string, readonly ListedValue[]>;
}

/** The name of a country's picklist, and what comes before it: `Billing`, `Mailing`, nothing for a lead. */
const COUNTRY_CODE_FIELD = /^(.*)CountryCode$/;

/** The active values of a picklist field, in the describe's order. */
function listed(field: SeedDescribeField): ListedValue[] {
  return (field.picklistValues ?? []).flatMap((entry) =>
    entry.active !== false && typeof entry.value === 'string' && entry.value !== ''
      ? [{ code: entry.value, label: typeof entry.label === 'string' ? entry.label : entry.value }]
      : [],
  );
}

/**
 * The places, among the controlling field's values in the describe's order,
 * a dependent value's `validFor` sets: one bit a value, the first the high
 * bit of the first byte.
 */
function validForPlaces(validFor: string | null | undefined): number[] {
  if (typeof validFor !== 'string' || validFor === '') return [];
  const bytes = Buffer.from(validFor, 'base64');
  const places: number[] = [];
  for (let i = 0; i < bytes.length * 8; i++) {
    if ((bytes[i >> 3] & (0x80 >> (i & 7))) !== 0) places.push(i);
  }
  return places;
}

/**
 * The addresses of an object whose state and country its org holds to
 * picklists, read off its describe: a `…CountryCode` picklist the user may
 * set, and the `…StateCode` picklist that depends on it. None on an org
 * without the picklists, nor for an address the user may not write.
 */
export function addressPicklistsOf(fields: readonly SeedDescribeField[]): AddressPicklist[] {
  const byName = new Map(fields.map((field) => [field.name, field]));
  const picklist = (field: SeedDescribeField | undefined): field is SeedDescribeField =>
    field !== undefined && field.type === 'picklist' && field.createable === true;
  return fields.flatMap((country): AddressPicklist[] => {
    const prefix = COUNTRY_CODE_FIELD.exec(country.name)?.[1];
    if (prefix === undefined || !picklist(country)) return [];
    const state = byName.get(`${prefix}StateCode`);
    if (!picklist(state) || state.controllerName !== country.name) return [];
    // validFor counts the controlling values as the describe lists them,
    // inactive ones included.
    const controlling = country.picklistValues ?? [];
    const countries = listed(country);
    const states = new Map<string, ListedValue[]>(countries.map(({ code }) => [code, []]));
    for (const entry of state.picklistValues ?? []) {
      if (entry.active === false || typeof entry.value !== 'string' || entry.value === '') continue;
      const value = {
        code: entry.value,
        label: typeof entry.label === 'string' ? entry.label : entry.value,
      };
      for (const place of validForPlaces(entry.validFor)) {
        const code = controlling[place]?.value;
        if (typeof code === 'string') states.get(code)?.push(value);
      }
    }
    return [
      {
        countryField: `${prefix}Country`,
        stateField: `${prefix}State`,
        countryCodeField: country.name,
        stateCodeField: state.name,
        countries,
        states,
      },
    ];
  });
}

/** A name as its spellings compare: accents, case, spaces and punctuation aside. */
function folded(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

/** The value of `values` a name names, by its label, accents aside. */
function byLabel(values: readonly ListedValue[], name: string): ListedValue | undefined {
  const key = folded(name);
  return key === '' ? undefined : values.find((value) => folded(value.label) === key);
}

/**
 * The country of the org's list a drawn country is: by its label, then by
 * the ISO code of the country drawn, for an org whose labels are in another
 * language. Undefined for a country the org does not list.
 */
function countryOf(picklist: AddressPicklist, name: string): ListedValue | undefined {
  const code = countryCodeOf(name);
  return (
    byLabel(picklist.countries, name) ?? picklist.countries.find((value) => value.code === code)
  );
}

/** Whether a faker rule of `rules` draws `field` by `method`. */
function draws(rules: readonly FieldRule[], field: string, method: 'country' | 'state'): boolean {
  return rules.some(
    (rule) =>
      rule.fieldApiName === field &&
      rule.ruleType === 'faker' &&
      resolveFakerMethod(rule.config.fakerMethod ?? '') === method,
  );
}

/** Of an address fitted, the records written without their state, by the country drawn. */
interface StatesLeftOut {
  picklist: AddressPicklist;
  /** Records, by the label of their country. */
  byCountry: Map<string, number>;
  /** The address's picklists a random pick of the template fills, which the address drawn replaces. */
  picked: readonly string[];
  /** Records whose address was fitted. */
  fitted: number;
}

/** What an object's addresses are fitted to, and what fitting them left out, across its slices. */
export interface AddressFitting {
  /**
   * Fit the addresses of a slice of the object's records, in place.
   *
   * @param rows - The object's rows, whose values are the user's.
   * @param from - The place of the slice's first record among the object's.
   */
  fit(records: Record<string, unknown>[], rows: readonly SeedRow[] | undefined, from: number): void;
  /** What the object's result says of the states left out, a line an address. */
  notes(): string[];
}

/**
 * How an object's addresses are fitted to its org's picklists, or undefined
 * when none is: an org without the picklists, an object whose rules draw no
 * country, or a describe that cannot be read, its addresses then written as
 * they are drawn.
 *
 * An address is fitted when the faker draws its country, and its state or no
 * rule names the state. Its picklists are the address drawn's: one no rule
 * names, or one a random pick fills, as the wizard gives every picklist it
 * describes one, a country and a state drawn apart from the city, which the
 * org refuses together. A picklist the template gives a value of its own
 * leaves the address as it is.
 *
 * @param read - The addresses of the object's describe whose state and country the org holds to picklists.
 */
export async function addressFittingOf(
  rules: readonly FieldRule[],
  read: (() => Promise<readonly AddressPicklist[]>) | undefined,
): Promise<AddressFitting | undefined> {
  if (!read || !rules.some((rule) => draws([rule], rule.fieldApiName, 'country'))) {
    return undefined;
  }
  let picklists: readonly AddressPicklist[];
  try {
    picklists = await read();
  } catch {
    return undefined;
  }
  const ruleOf = (field: string): FieldRule | undefined =>
    rules.find((rule) => rule.fieldApiName === field);
  const codes = (picklist: AddressPicklist): string[] => [
    picklist.countryCodeField,
    picklist.stateCodeField,
  ];
  const fitted = picklists.filter(
    (picklist) =>
      draws(rules, picklist.countryField, 'country') &&
      (draws(rules, picklist.stateField, 'state') || !ruleOf(picklist.stateField)) &&
      codes(picklist).every((field) => {
        const rule = ruleOf(field);
        return !rule || rule.ruleType === 'picklist_random';
      }),
  );
  if (fitted.length === 0) return undefined;
  const leftOut: StatesLeftOut[] = fitted.map((picklist) => ({
    picklist,
    byCountry: new Map(),
    picked: codes(picklist).filter((field) => ruleOf(field) !== undefined),
    fitted: 0,
  }));
  return {
    fit(records, rows, from) {
      for (const [index, record] of records.entries()) {
        const given = rows?.[from + index]?.values;
        for (const out of leftOut) fitOne(record, out, given);
      }
    },
    notes() {
      return leftOut.flatMap((out) => {
        const note = statesLeftOutNote(out);
        return [...(note ? [note] : []), ...(out.fitted > 0 ? pickedNote(out.picked) : [])];
      });
    },
  };
}

/**
 * Fit one address of one record: its country written by its code, its state
 * by its code, or left out and counted. A record whose row gives a part of
 * the address, or whose country the org does not list, is left as it is.
 */
function fitOne(
  record: Record<string, unknown>,
  out: StatesLeftOut,
  given: Readonly<Record<string, unknown>> | undefined,
): void {
  const { countryField, stateField, countryCodeField, stateCodeField } = out.picklist;
  const parts = [countryField, stateField, countryCodeField, stateCodeField];
  if (given && parts.some((field) => field in given)) return;
  const drawn = record[countryField];
  if (typeof drawn !== 'string') return;
  const country = countryOf(out.picklist, drawn);
  if (!country) return;
  out.fitted++;
  delete record[countryField];
  record[countryCodeField] = country.code;
  const region = record[stateField];
  delete record[stateField];
  delete record[stateCodeField];
  if (typeof region !== 'string' || region === '') return;
  const state = byLabel(out.picklist.states.get(country.code) ?? [], region);
  if (state) {
    record[stateCodeField] = state.code;
    return;
  }
  out.byCountry.set(country.label, (out.byCountry.get(country.label) ?? 0) + 1);
}

/**
 * The line an object's result says of the records its fitting wrote without
 * a state, with how many of them and each country: a country that lists no
 * state at all is said apart from one that lists none of those drawn.
 */
function statesLeftOutNote(out: StatesLeftOut): string | undefined {
  const { stateField, stateCodeField, states, countries } = out.picklist;
  const total = [...out.byCountry.values()].reduce((sum, n) => sum + n, 0);
  if (total === 0) return undefined;
  const codeOf = (label: string): string | undefined =>
    countries.find((country) => country.label === label)?.code;
  const none: string[] = [];
  const unmatched: string[] = [];
  for (const [label, count] of out.byCountry) {
    const listsNone = (states.get(codeOf(label) ?? '') ?? []).length === 0;
    (listsNone ? none : unmatched).push(`${label} (${count})`);
  }
  const parts = [
    ...(none.length > 0 ? [`no state for ${none.join(', ')}`] : []),
    ...(unmatched.length > 0 ? [`none of the states drawn for ${unmatched.join(', ')}`] : []),
  ];
  return (
    `Written without ${stateField} on ${total} ${total === 1 ? 'record' : 'records'}: ` +
    `this org takes a state only from its picklist (${stateCodeField}), which lists ` +
    `${parts.join(', and ')}.`
  );
}

/** The line an object's result says of the random picks the address drawn replaced, if any. */
function pickedNote(picked: readonly string[]): string[] {
  if (picked.length === 0) return [];
  const [one, two] = picked;
  return [
    `Written with ${two ? `${one} and ${two}` : one} from the address drawn, in place of ` +
      `${two ? 'their random picks' : 'its random pick'}: this org takes a state only from ` +
      "the list of the record's country.",
  ];
}
