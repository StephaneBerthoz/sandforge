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
 * An address the seed draws a part of is written as the org lists it. Its
 * country is the user's when a row or a rule gives it, else the faker's,
 * else a random pick of its picklist; what the seed chose of the rest — the
 * faker's state, the city's own region, and the random picks the wizard
 * gives the two picklists — is made to agree with that country, by the codes
 * the describe gives, and a state the country does not list is left out,
 * counted and said. What the user gave stays as given, and the org judges
 * it. The org fills the text fields from the codes. An object of an org
 * without the picklists is written as before.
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

/**
 * The value of `values` a name names: by its label, then by its code, both
 * folded, so that "Sao Paulo", "SP" and "sp" name São Paulo. The names are
 * folded once, as the fitting is built: a run folds its records' values, not
 * the org's lists again for each of them.
 */
function lookupOf(values: readonly ListedValue[]): (name: string) => ListedValue | undefined {
  const byName = new Map<string, ListedValue>();
  for (const key of ['label', 'code'] as const) {
    for (const value of values) {
      const name = folded(value[key]);
      if (name !== '' && !byName.has(name)) byName.set(name, value);
    }
  }
  return (name) => byName.get(folded(name));
}

/** An address's lists, folded once for the run. */
interface AddressIndex {
  picklist: AddressPicklist;
  /**
   * The country of the org's list a name is: by its label or code, then by
   * the ISO code of a country a seed draws, for an org whose labels are not
   * the English names drawn.
   */
  country(name: string): ListedValue | undefined;
  /** The state of a country's list a name is, by its label or code; none for a country that lists none. */
  state(country: ListedValue, name: string): ListedValue | undefined;
}

function indexOf(picklist: AddressPicklist): AddressIndex {
  const countries = lookupOf(picklist.countries);
  const byCode = new Map(picklist.countries.map((country) => [country.code, country]));
  const states = new Map(
    [...picklist.states].flatMap(([code, listed]) =>
      listed.length > 0 ? [[code, lookupOf(listed)] as const] : [],
    ),
  );
  return {
    picklist,
    country: (name) => {
      const iso = countryCodeOf(name);
      return countries(name) ?? (iso === undefined ? undefined : byCode.get(iso));
    },
    state: (country, name) => states.get(country.code)?.(name),
  };
}

/**
 * Where a part of an address comes from: `drawn`, the faker's address of the
 * locale, a city in its region; `random`, a random pick among the org's
 * values, which the wizard gives every picklist it describes, drawn apart
 * from the rest of the address; `given`, the user's — a row, a value set in
 * a rule, an AI's answer.
 */
type PartSource = 'drawn' | 'random' | 'given';

/** One part of a record's address, with where it came from. */
interface Part {
  source: PartSource;
  value: string;
}

/** Of one address of an object, where each of its parts comes from by its rules, and what fitting it did. */
interface FittedAddress {
  index: AddressIndex;
  /** By field, where its rule takes its value from; a field no rule names has none. */
  rules: ReadonlyMap<string, PartSource>;
  /** Records drawn without the state their address was drawn with, by the label of their country. */
  statesLeft: Map<string, number>;
  /** Records drawn without a country, nor its state, by the country drawn the org does not list. */
  countriesLeft: Map<string, number>;
  /** The picklists of the address whose random pick a record's other parts replaced. */
  replaced: Set<string>;
}

/** Whether a faker rule draws `method`, as a template names it. */
function drawsBy(rule: FieldRule, method: 'country' | 'state'): boolean {
  return rule.ruleType === 'faker' && resolveFakerMethod(rule.config.fakerMethod ?? '') === method;
}

/** Where each part of an address takes its value from, by the rules of its object. */
function rulesOf(picklist: AddressPicklist, rules: readonly FieldRule[]): Map<string, PartSource> {
  const sources = new Map<string, PartSource>();
  const text = [
    [picklist.countryField, 'country'],
    [picklist.stateField, 'state'],
  ] as const;
  for (const [field, method] of text) {
    const rule = rules.find((r) => r.fieldApiName === field);
    if (rule) sources.set(field, drawsBy(rule, method) ? 'drawn' : 'given');
  }
  for (const field of [picklist.countryCodeField, picklist.stateCodeField]) {
    const rule = rules.find((r) => r.fieldApiName === field);
    if (rule) sources.set(field, rule.ruleType === 'picklist_random' ? 'random' : 'given');
  }
  return sources;
}

/** Whether a rule may draw a part of an address: what decides whether the describe is read. */
function mayDraw(rule: FieldRule): boolean {
  return (
    drawsBy(rule, 'country') ||
    drawsBy(rule, 'state') ||
    (rule.ruleType === 'picklist_random' && /(?:Country|State)Code$/.test(rule.fieldApiName))
  );
}

/** What an object's addresses are fitted to, and what fitting them did, across its slices. */
export interface AddressFitting {
  /**
   * Fit the addresses of a slice of the object's records, in place.
   *
   * @param rows - The object's rows, whose values are the user's.
   * @param from - The place of the slice's first record among the object's.
   */
  fit(records: Record<string, unknown>[], rows: readonly SeedRow[] | undefined, from: number): void;
  /** What the object's result says of what the fitting drew without, or set, a line each. */
  notes(): string[];
}

/**
 * How an object's addresses are fitted to its org's picklists, or undefined
 * when none is: an org without the picklists, an object whose rules draw no
 * part of an address, or a describe that cannot be read, its addresses then
 * written as they are drawn.
 *
 * Every address the describe holds to picklists is fitted whose rules draw
 * a part of it: the faker's country or state, or a random pick of one of its
 * two picklists — a person account's mailing address, a quote's, as much as
 * an account's billing one.
 *
 * @param read - The addresses of the object's describe whose state and country the org holds to picklists.
 */
export async function addressFittingOf(
  rules: readonly FieldRule[],
  read: (() => Promise<readonly AddressPicklist[]>) | undefined,
): Promise<AddressFitting | undefined> {
  if (!read || !rules.some(mayDraw)) return undefined;
  let picklists: readonly AddressPicklist[];
  try {
    picklists = await read();
  } catch {
    return undefined;
  }
  const fitted: FittedAddress[] = picklists.flatMap((picklist) => {
    const sources = rulesOf(picklist, rules);
    return [...sources.values()].some((source) => source !== 'given')
      ? [
          {
            index: indexOf(picklist),
            rules: sources,
            statesLeft: new Map(),
            countriesLeft: new Map(),
            replaced: new Set(),
          },
        ]
      : [];
  });
  if (fitted.length === 0) return undefined;
  return {
    fit(records, rows, from) {
      for (const [index, record] of records.entries()) {
        const given = rows?.[from + index]?.values;
        for (const address of fitted) fitOne(record, address, given);
      }
    },
    notes() {
      return fitted.flatMap(notesOf);
    },
  };
}

/** Add one record to a count by name. */
function count(counts: Map<string, number>, name: string): void {
  counts.set(name, (counts.get(name) ?? 0) + 1);
}

/**
 * Fit one address of one record to the org's lists.
 *
 * The country is the user's when a row or a rule gives it, as a code or as a
 * text; else the faker's; else a random pick of the country picklist. What
 * the seed chose of the address — the faker's parts, the random picks — is
 * then made to agree with it, and what the user gave stays as given:
 *
 * - the address goes by codes, unless the user gave its country as a text
 *   alone, when it goes by texts, the user's form, the state by the label
 *   its country lists it under;
 * - the state is the user's when given — written by its code when the
 *   address goes by codes and the country lists it, as it stands otherwise —;
 *   else the faker's, the city's own region; else a random pick; one the
 *   country does not list is left out and counted;
 * - a country the org does not list leaves the address without what the seed
 *   chose of it: the user's is the org's to judge, the faker's is counted.
 *
 * Two random picks never go side by side: a state picked apart from its
 * country is kept only when that country lists it.
 */
function fitOne(
  record: Record<string, unknown>,
  address: FittedAddress,
  row: Readonly<Record<string, unknown>> | undefined,
): void {
  const { countryField, stateField, countryCodeField, stateCodeField } = address.index.picklist;
  const part = (field: string): Part | undefined => {
    const value = record[field];
    if (value === undefined || value === null || value === '') return undefined;
    const source = row && field in row ? 'given' : (address.rules.get(field) ?? 'given');
    return { source, value: String(value) };
  };
  const countryText = part(countryField);
  const countryCode = part(countryCodeField);
  const stateText = part(stateField);
  const stateCode = part(stateCodeField);
  const parts: ReadonlyArray<readonly [string, Part | undefined]> = [
    [countryField, countryText],
    [countryCodeField, countryCode],
    [stateField, stateText],
    [stateCodeField, stateCode],
  ];
  if (!parts.some(([, p]) => p !== undefined && p.source !== 'given')) return;
  /** Take out what the seed chose of the address, the user's parts kept. */
  const dropChosen = (): void => {
    for (const [field, p] of parts) if (p && p.source !== 'given') delete record[field];
  };

  const givenCountry =
    countryCode?.source === 'given'
      ? countryCode
      : countryText?.source === 'given'
        ? countryText
        : undefined;
  const chosenCountry = countryText?.source === 'drawn' ? countryText : countryCode;
  const from = givenCountry ?? chosenCountry;
  if (!from) return;
  const country = address.index.country(from.value);
  if (!country) {
    dropChosen();
    if (!givenCountry && from === countryText) count(address.countriesLeft, from.value);
    return;
  }
  const byText = givenCountry === countryText && givenCountry !== undefined;

  // The country, in the address's form.
  if (countryText && countryText.source !== 'given') delete record[countryField];
  if (countryCode?.source !== 'given') {
    if (countryCode?.source === 'random' && (byText || countryCode.value !== country.code)) {
      address.replaced.add(countryCodeField);
    }
    if (byText) delete record[countryCodeField];
    else record[countryCodeField] = country.code;
  }

  // The state: the user's, else the faker's, else a random pick the country lists.
  const givenState =
    stateCode?.source === 'given'
      ? stateCode
      : stateText?.source === 'given'
        ? stateText
        : undefined;
  const drawnState = stateText?.source === 'drawn' ? stateText : undefined;
  const randomState = stateCode?.source === 'random' ? stateCode : undefined;
  if (drawnState) delete record[stateField];
  if (randomState) delete record[stateCodeField];
  if (givenState) {
    if (randomState) address.replaced.add(stateCodeField);
    // The user's state, by its code where the address goes by codes and the
    // country lists it: one form for the whole address.
    const listed = byText ? undefined : address.index.state(country, givenState.value);
    if (givenState === stateText && listed) {
      delete record[stateField];
      record[stateCodeField] = listed.code;
    }
    return;
  }
  const chosenState = drawnState ?? randomState;
  if (!chosenState) return;
  const state = address.index.state(country, chosenState.value);
  if (!state) {
    count(address.statesLeft, country.label);
    return;
  }
  if (randomState && drawnState) address.replaced.add(stateCodeField);
  if (byText) record[stateField] = state.label;
  else record[stateCodeField] = state.code;
}

/** "A and B", "A, B and C". */
function listOf(names: readonly string[]): string {
  return names.length <= 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** The records a count holds. */
function totalOf(counts: ReadonlyMap<string, number>): number {
  return [...counts.values()].reduce((sum, n) => sum + n, 0);
}

/** Names with their records, "France (12), Germany (3)". */
function named(counts: ReadonlyMap<string, number>, names: readonly string[]): string {
  return names.map((name) => `${name} (${counts.get(name) ?? 0})`).join(', ');
}

/**
 * What an object's result says of one address's fitting: the records drawn
 * without a state, with each country, a country that lists no state at all
 * said apart from one that lists none of those drawn; the records drawn
 * without a country the org does not list; and the random picks the rest of
 * the address replaced. Counted as the records are drawn, before the org
 * answers them: "drawn", not "written".
 */
function notesOf(address: FittedAddress): string[] {
  const { countryField, stateField, countryCodeField, stateCodeField, states, countries } =
    address.index.picklist;
  const notes: string[] = [];
  const records = (n: number): string => `${n} ${n === 1 ? 'record' : 'records'}`;

  const { statesLeft, countriesLeft } = address;
  if (totalOf(statesLeft) > 0) {
    const listsNone = (label: string): boolean => {
      const code = countries.find((country) => country.label === label)?.code;
      return (states.get(code ?? '') ?? []).length === 0;
    };
    const none = [...statesLeft.keys()].filter(listsNone);
    const some = [...statesLeft.keys()].filter((label) => !listsNone(label));
    const parts = [
      ...(none.length > 0 ? [`no state for ${named(statesLeft, none)}`] : []),
      ...(some.length > 0 ? [`none of the states drawn for ${named(statesLeft, some)}`] : []),
    ];
    notes.push(
      `Drawn without ${stateField} on ${records(totalOf(statesLeft))}: this org takes a ` +
        `state only from its picklist (${stateCodeField}), which lists ${parts.join(', and ')}.`,
    );
  }

  if (totalOf(countriesLeft) > 0) {
    notes.push(
      `Drawn without ${countryField} or ${stateField} on ${records(totalOf(countriesLeft))}: ` +
        `this org's picklist (${countryCodeField}) does not list ` +
        `${named(countriesLeft, [...countriesLeft.keys()])}.`,
    );
  }

  const replaced = [countryCodeField, stateCodeField].filter((field) =>
    address.replaced.has(field),
  );
  if (replaced.length > 0) {
    notes.push(
      `${listOf(replaced)} set from the rest of the address, in place of ` +
        `${replaced.length === 1 ? 'its random pick' : 'their random picks'}: this org takes ` +
        "a state only from the list of the record's country.",
    );
  }
  return notes;
}
