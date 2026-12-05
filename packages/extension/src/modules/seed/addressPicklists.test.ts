import { describe, it, expect, vi } from 'vitest';
import type { FieldRule, SeedRow } from '@sandforge/shared';
import { addressFittingOf, addressPicklistsOf, type AddressPicklist } from './addressPicklists';
import { LISTED_STATES, addressFields, addressTextFields } from './addressPicklists.fixtures';

const faker = (fieldApiName: string, fakerMethod: string): FieldRule => ({
  fieldApiName,
  ruleType: 'faker',
  config: { fakerMethod },
});

/** An account's address rules, as the built-in templates write them. */
const BILLING_RULES: FieldRule[] = [
  faker('BillingCity', 'location.city'),
  faker('BillingState', 'location.state'),
  faker('BillingCountry', 'location.country'),
];

const [BILLING] = addressPicklistsOf(addressFields('Billing'));

/** The fitting of an account's address against the Developer Edition's lists. */
async function billingFitting(
  rules: FieldRule[] = BILLING_RULES,
  picklists: readonly AddressPicklist[] = [BILLING],
) {
  const fitting = await addressFittingOf(rules, async () => picklists);
  if (!fitting) throw new Error('expected the account address to be fitted');
  return fitting;
}

describe('addressPicklistsOf — the states each country lists, read off a real describe', () => {
  it('lists no state for France, Germany, Spain or the United Kingdom, and the US, Brazil and Japan theirs', () => {
    expect(BILLING.states.get('FR')).toEqual([]);
    expect(BILLING.states.get('DE')).toEqual([]);
    expect(BILLING.states.get('ES')).toEqual([]);
    expect(BILLING.states.get('GB')).toEqual([]);
    expect(BILLING.states.get('US')).toHaveLength(51);
    expect(BILLING.states.get('BR')).toHaveLength(27);
    expect(BILLING.states.get('JP')).toHaveLength(47);
    expect(BILLING.countries).toHaveLength(235);
  });

  it('places every state under the country its validFor names, as decoded apart', () => {
    const placed = new Map<string, string[]>();
    for (const [country, states] of BILLING.states) {
      for (const state of states) {
        placed.set(`${state.code}/${state.label}`, [
          ...(placed.get(`${state.code}/${state.label}`) ?? []),
          country,
        ]);
      }
    }
    for (const [code, label, country] of LISTED_STATES) {
      expect(placed.get(`${code}/${label}`)).toEqual([country]);
    }
  });

  it('keeps a code two countries share apart: SP is São Paulo in Brazil, La Spezia in Italy', () => {
    expect(BILLING.states.get('BR')).toContainEqual({ code: 'SP', label: 'São Paulo' });
    expect(BILLING.states.get('IT')).toContainEqual({ code: 'SP', label: 'La Spezia' });
    expect(BILLING.states.get('BR')).not.toContainEqual({ code: 'SP', label: 'La Spezia' });
  });

  it('names the text fields and the picklists of the address', () => {
    expect(BILLING).toMatchObject({
      countryField: 'BillingCountry',
      stateField: 'BillingState',
      countryCodeField: 'BillingCountryCode',
      stateCodeField: 'BillingStateCode',
    });
  });

  it("reads a lead's address, whose fields have no prefix", () => {
    const [lead] = addressPicklistsOf(addressFields(''));
    expect(lead).toMatchObject({
      countryField: 'Country',
      stateField: 'State',
      countryCodeField: 'CountryCode',
      stateCodeField: 'StateCode',
    });
  });

  it('finds none on an org without state and country picklists', () => {
    expect(addressPicklistsOf(addressTextFields('Billing'))).toEqual([]);
  });

  it('finds none for an address whose picklists the user may not set', () => {
    const fields = addressFields('Billing').map((field) =>
      field.name.endsWith('Code') ? { ...field, createable: false } : field,
    );
    expect(addressPicklistsOf(fields)).toEqual([]);
  });

  it('finds none when the state picklist does not depend on the country', () => {
    const fields = addressFields('Billing').map((field) =>
      field.name === 'BillingStateCode' ? { ...field, controllerName: null } : field,
    );
    expect(addressPicklistsOf(fields)).toEqual([]);
  });

  it('leaves out an inactive state', () => {
    const fields = addressFields('Billing').map((field) =>
      field.name === 'BillingStateCode'
        ? {
            ...field,
            picklistValues: (field.picklistValues ?? []).map((value) =>
              value.label === 'Texas' ? { ...value, active: false } : value,
            ),
          }
        : field,
    );
    const [billing] = addressPicklistsOf(fields);
    expect(billing.states.get('US')?.map((state) => state.label)).not.toContain('Texas');
    expect(billing.states.get('US')).toHaveLength(50);
  });
});

describe('addressFittingOf — the addresses a seed draws, written as the org lists them', () => {
  it('writes a French address by its country code, its region left out and counted', async () => {
    const fitting = await billingFitting();
    const records: Record<string, unknown>[] = [
      { BillingCity: 'Paris', BillingState: 'Ile-de-France', BillingCountry: 'France' },
      { BillingCity: 'Lyon', BillingState: 'Auvergne-Rhone-Alpes', BillingCountry: 'France' },
      { BillingCity: 'Munich', BillingState: 'Bavaria', BillingCountry: 'Germany' },
    ];
    fitting.fit(records, undefined, 0);

    expect(records).toEqual([
      { BillingCity: 'Paris', BillingCountryCode: 'FR' },
      { BillingCity: 'Lyon', BillingCountryCode: 'FR' },
      { BillingCity: 'Munich', BillingCountryCode: 'DE' },
    ]);
    expect(fitting.notes()).toEqual([
      'Written without BillingState on 3 records: this org takes a state only from its ' +
        'picklist (BillingStateCode), which lists no state for France (2), Germany (1).',
    ]);
  });

  it('writes a state the country lists by its code, accents aside', async () => {
    const fitting = await billingFitting();
    const records: Record<string, unknown>[] = [
      { BillingState: 'Sao Paulo', BillingCountry: 'Brazil' },
      { BillingState: 'Ceara', BillingCountry: 'Brazil' },
      { BillingState: 'Texas', BillingCountry: 'United States' },
      { BillingState: 'Tokyo', BillingCountry: 'Japan' },
    ];
    fitting.fit(records, undefined, 0);

    expect(records).toEqual([
      { BillingCountryCode: 'BR', BillingStateCode: 'SP' },
      { BillingCountryCode: 'BR', BillingStateCode: 'CE' },
      { BillingCountryCode: 'US', BillingStateCode: 'TX' },
      { BillingCountryCode: 'JP', BillingStateCode: '13' },
    ]);
    expect(fitting.notes()).toEqual([]);
  });

  it('says apart a country whose states hold none of those drawn', async () => {
    const fitting = await billingFitting();
    const records: Record<string, unknown>[] = [
      { BillingState: 'Nowhere', BillingCountry: 'United States' },
      { BillingState: 'Ile-de-France', BillingCountry: 'France' },
    ];
    fitting.fit(records, undefined, 0);

    expect(records).toEqual([{ BillingCountryCode: 'US' }, { BillingCountryCode: 'FR' }]);
    expect(fitting.notes()).toEqual([
      'Written without BillingState on 2 records: this org takes a state only from its ' +
        'picklist (BillingStateCode), which lists no state for France (1), and none of the ' +
        'states drawn for United States (1).',
    ]);
  });

  it('counts across the slices of an object, one line for all of them', async () => {
    const fitting = await billingFitting();
    fitting.fit([{ BillingState: 'Bavaria', BillingCountry: 'Germany' }], undefined, 0);
    fitting.fit([{ BillingState: 'Saxony', BillingCountry: 'Germany' }], undefined, 1);

    expect(fitting.notes()).toEqual([
      'Written without BillingState on 2 records: this org takes a state only from its ' +
        'picklist (BillingStateCode), which lists no state for Germany (2).',
    ]);
  });

  it('matches a country by its ISO code when the org labels it in another language', async () => {
    const [german] = addressPicklistsOf(
      addressFields('Billing', (code, label) => (code === 'FR' ? 'Frankreich' : label)),
    );
    const fitting = await billingFitting(BILLING_RULES, [german]);
    const records: Record<string, unknown>[] = [
      { BillingState: 'Bretagne', BillingCountry: 'France' },
    ];
    fitting.fit(records, undefined, 0);

    expect(records).toEqual([{ BillingCountryCode: 'FR' }]);
    expect(fitting.notes()[0]).toContain('no state for Frankreich (1)');
  });

  it('leaves the address a row gives as the row gives it', async () => {
    const fitting = await billingFitting();
    const rows: SeedRow[] = [
      { key: 'a', values: { BillingState: 'Ile-de-France' } },
      { key: 'b', values: { Name: 'No address given' } },
    ];
    const records: Record<string, unknown>[] = [
      { BillingState: 'Ile-de-France', BillingCountry: 'France' },
      { BillingState: 'Bretagne', BillingCountry: 'France' },
    ];
    fitting.fit(records, rows, 0);

    expect(records).toEqual([
      { BillingState: 'Ile-de-France', BillingCountry: 'France' },
      { BillingCountryCode: 'FR' },
    ]);
  });

  it('reads the rows from the slice’s place among the object’s', async () => {
    const fitting = await billingFitting();
    const rows: SeedRow[] = [
      { key: 'a', values: {} },
      { key: 'b', values: { BillingCountry: 'France' } },
    ];
    const records: Record<string, unknown>[] = [
      { BillingState: 'Bretagne', BillingCountry: 'France' },
    ];
    fitting.fit(records, rows, 1);

    expect(records).toEqual([{ BillingState: 'Bretagne', BillingCountry: 'France' }]);
  });

  it('leaves a country the org does not list as it is drawn, for the org to say', async () => {
    const [noFrance] = addressPicklistsOf(addressFields('Billing')).map((picklist) => ({
      ...picklist,
      countries: picklist.countries.filter((country) => country.code !== 'FR'),
    }));
    const fitting = await billingFitting(BILLING_RULES, [noFrance]);
    const records: Record<string, unknown>[] = [
      { BillingState: 'Bretagne', BillingCountry: 'France' },
    ];
    fitting.fit(records, undefined, 0);

    expect(records).toEqual([{ BillingState: 'Bretagne', BillingCountry: 'France' }]);
    expect(fitting.notes()).toEqual([]);
  });

  it('writes the codes of the address drawn in place of the random picks the wizard gives its picklists, and says so', async () => {
    // The wizard gives every picklist it describes a random pick among the
    // org's values: a country and a state drawn apart from the city.
    const fitting = await billingFitting([
      ...BILLING_RULES,
      {
        fieldApiName: 'BillingCountryCode',
        ruleType: 'picklist_random',
        config: { picklistValues: ['AQ', 'FR', 'US'] },
      },
      {
        fieldApiName: 'BillingStateCode',
        ruleType: 'picklist_random',
        config: { picklistValues: ['CA', 'SP'] },
      },
    ]);
    const records: Record<string, unknown>[] = [
      {
        BillingState: 'Bavaria',
        BillingCountry: 'Germany',
        BillingCountryCode: 'AQ',
        BillingStateCode: 'CA',
      },
      {
        BillingState: 'Texas',
        BillingCountry: 'United States',
        BillingCountryCode: 'FR',
        BillingStateCode: 'SP',
      },
    ];
    fitting.fit(records, undefined, 0);

    expect(records).toEqual([
      { BillingCountryCode: 'DE' },
      { BillingCountryCode: 'US', BillingStateCode: 'TX' },
    ]);
    expect(fitting.notes()).toEqual([
      'Written without BillingState on 1 record: this org takes a state only from its ' +
        'picklist (BillingStateCode), which lists no state for Germany (1).',
      'Written with BillingCountryCode and BillingStateCode from the address drawn, in place ' +
        "of their random picks: this org takes a state only from the list of the record's country.",
    ]);
  });

  it('fits nothing when the user gives a picklist of the address a value of their own', async () => {
    const fitting = await addressFittingOf(
      [
        ...BILLING_RULES,
        { fieldApiName: 'BillingCountryCode', ruleType: 'static', config: { staticValue: 'FR' } },
      ],
      async () => [BILLING],
    );
    expect(fitting).toBeUndefined();
  });

  it('fits the country alone when no rule names the state', async () => {
    const fitting = await billingFitting([faker('BillingCountry', 'location.country')]);
    const records: Record<string, unknown>[] = [{ BillingCountry: 'Spain' }];
    fitting.fit(records, undefined, 0);

    expect(records).toEqual([{ BillingCountryCode: 'ES' }]);
  });

  it('fits nothing when a rule other than the faker’s gives the state: the value is the user’s', async () => {
    const read = vi.fn(async () => [BILLING]);
    const fitting = await addressFittingOf(
      [
        faker('BillingCountry', 'location.country'),
        { fieldApiName: 'BillingState', ruleType: 'static', config: { staticValue: 'Bavaria' } },
      ],
      read,
    );
    expect(fitting).toBeUndefined();
  });

  it('reads no describe for an object whose rules draw no country', async () => {
    const read = vi.fn(async () => [BILLING]);
    const fitting = await addressFittingOf([faker('Name', 'company.name')], read);
    expect(fitting).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });

  it('fits nothing on an org without the picklists, nor when the describe cannot be read', async () => {
    expect(await addressFittingOf(BILLING_RULES, async () => [])).toBeUndefined();
    expect(
      await addressFittingOf(BILLING_RULES, async () => {
        throw new Error('describe failed');
      }),
    ).toBeUndefined();
    expect(await addressFittingOf(BILLING_RULES, undefined)).toBeUndefined();
  });
});
