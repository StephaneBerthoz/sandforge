import { describe, it, expect, vi } from 'vitest';
import type { FieldRule, SeedRow } from '@sandforge/shared';
import { addressFittingOf, addressPicklistsOf, type AddressPicklist } from './addressPicklists';
import {
  LISTED_STATES,
  addressFields,
  addressRefusal,
  addressTextFields,
} from './addressPicklists.fixtures';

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

  it('reads every address the describe holds to picklists, a person account’s and a quote’s too', () => {
    const fields = ['PersonMailing', 'PersonOther', 'QuoteTo', 'Additional'].flatMap((prefix) =>
      addressFields(prefix),
    );
    expect(
      addressPicklistsOf(fields).map((picklist) => [
        picklist.countryField,
        picklist.stateCodeField,
      ]),
    ).toEqual([
      ['PersonMailingCountry', 'PersonMailingStateCode'],
      ['PersonOtherCountry', 'PersonOtherStateCode'],
      ['QuoteToCountry', 'QuoteToStateCode'],
      ['AdditionalCountry', 'AdditionalStateCode'],
    ]);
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

const random = (fieldApiName: string, values: string[]): FieldRule => ({
  fieldApiName,
  ruleType: 'picklist_random',
  config: { picklistValues: values },
});

const fixed = (fieldApiName: string, staticValue?: string): FieldRule => ({
  fieldApiName,
  ruleType: 'static',
  config: staticValue === undefined ? {} : { staticValue },
});

/** The random picks the wizard gives an account's two address picklists. */
const BILLING_PICKS: FieldRule[] = [
  random('BillingCountryCode', ['AQ', 'FR', 'US']),
  random('BillingStateCode', ['CA', 'SP', 'TO']),
];

/** What the org answers each record: nothing for a record it takes. */
function answers(records: ReadonlyArray<Record<string, unknown>>, prefix = 'Billing') {
  return records.map((record) => addressRefusal(record, prefix)?.errorDetails[0].fields);
}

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
    expect(answers(records)).toEqual([undefined, undefined, undefined]);
    expect(fitting.notes()).toEqual([
      'Drawn without BillingState on 3 records: this org takes a state only from its ' +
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
    expect(answers(records)).toEqual([undefined, undefined, undefined, undefined]);
    expect(fitting.notes()).toEqual([]);
  });

  it('knows a state by its code as well as by its label, case and accents aside', async () => {
    // A text "California" went in on such an org before the fitting: a state
    // named by its code, or in capitals, is not lost for want of the label.
    const fitting = await billingFitting();
    const records: Record<string, unknown>[] = [
      { BillingState: 'tx', BillingCountry: 'United States' },
      { BillingState: 'CALIFORNIA', BillingCountry: 'united states' },
      { BillingState: 'SÃO PAULO', BillingCountry: 'Brazil' },
      { BillingState: 'sp', BillingCountry: 'Brazil' },
    ];
    fitting.fit(records, undefined, 0);

    expect(records).toEqual([
      { BillingCountryCode: 'US', BillingStateCode: 'TX' },
      { BillingCountryCode: 'US', BillingStateCode: 'CA' },
      { BillingCountryCode: 'BR', BillingStateCode: 'SP' },
      { BillingCountryCode: 'BR', BillingStateCode: 'SP' },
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
      'Drawn without BillingState on 2 records: this org takes a state only from its ' +
        'picklist (BillingStateCode), which lists no state for France (1), and none of the ' +
        'states drawn for United States (1).',
    ]);
  });

  it('counts across the slices of an object, one line for all of them', async () => {
    const fitting = await billingFitting();
    fitting.fit([{ BillingState: 'Bavaria', BillingCountry: 'Germany' }], undefined, 0);
    fitting.fit([{ BillingState: 'Saxony', BillingCountry: 'Germany' }], undefined, 1);

    expect(fitting.notes()).toEqual([
      'Drawn without BillingState on 2 records: this org takes a state only from its ' +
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

  it('makes what the faker drew follow the country a row gives, the row’s value as it gives it', async () => {
    // A row names the country by its code or by its text: the faker's
    // country and region of a French seed went beside it, and the org
    // refused "France, Provence-Alpes-Cote d'Azur" as it refused it alone.
    const fitting = await billingFitting();
    const rows: SeedRow[] = [
      { key: 'a', values: { BillingCountryCode: 'FR' } },
      { key: 'b', values: { BillingCountry: 'France' } },
      { key: 'c', values: { BillingCountry: 'United States' } },
      { key: 'd', values: { Name: 'No address given' } },
    ];
    // As the run hands them over: drawn in French, each row's values over them.
    const records: Record<string, unknown>[] = [
      { BillingState: 'Bretagne', BillingCountry: 'France', BillingCountryCode: 'FR' },
      { BillingState: "Provence-Alpes-Cote d'Azur", BillingCountry: 'France' },
      { BillingState: 'Occitanie', BillingCountry: 'United States' },
      { Name: 'No address given', BillingState: 'Bretagne', BillingCountry: 'France' },
    ];
    fitting.fit(records, rows, 0);

    expect(records).toEqual([
      { BillingCountryCode: 'FR' },
      { BillingCountry: 'France' },
      { BillingCountry: 'United States' },
      { Name: 'No address given', BillingCountryCode: 'FR' },
    ]);
    expect(answers(records)).toEqual([undefined, undefined, undefined, undefined]);
    expect(fitting.notes()).toEqual([
      'Drawn without BillingState on 4 records: this org takes a state only from its ' +
        'picklist (BillingStateCode), which lists no state for France (3), and none of the ' +
        'states drawn for United States (1).',
    ]);
  });

  it('writes the state drawn in the form of the country a row gives as a text', async () => {
    const fitting = await billingFitting();
    const rows: SeedRow[] = [{ key: 'a', values: { BillingCountry: 'United States' } }];
    const records: Record<string, unknown>[] = [
      { BillingState: 'texas', BillingCountry: 'United States' },
    ];
    fitting.fit(records, rows, 0);

    expect(records).toEqual([{ BillingCountry: 'United States', BillingState: 'Texas' }]);
    expect(answers(records)).toEqual([undefined]);
  });

  it('writes a state a row gives by its code, beside the country the faker drew', async () => {
    const fitting = await billingFitting();
    const rows: SeedRow[] = [{ key: 'a', values: { BillingState: 'Texas' } }];
    const records: Record<string, unknown>[] = [
      { BillingState: 'Texas', BillingCountry: 'United States' },
    ];
    fitting.fit(records, rows, 0);

    expect(records).toEqual([{ BillingCountryCode: 'US', BillingStateCode: 'TX' }]);
    expect(answers(records)).toEqual([undefined]);
  });

  it('leaves a row that gives the whole address as it gives it', async () => {
    const fitting = await billingFitting();
    const rows: SeedRow[] = [
      { key: 'a', values: { BillingCountry: 'United States', BillingState: 'Texas' } },
    ];
    const records: Record<string, unknown>[] = [
      { BillingCountry: 'United States', BillingState: 'Texas' },
    ];
    fitting.fit(records, rows, 0);

    expect(records).toEqual([{ BillingCountry: 'United States', BillingState: 'Texas' }]);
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

    expect(records).toEqual([{ BillingCountry: 'France' }]);
    expect(answers(records)).toEqual([undefined]);
  });

  it('makes what the faker drew follow the country a rule sets', async () => {
    const fitting = await billingFitting([...BILLING_RULES, fixed('BillingCountryCode', 'DE')]);
    const records: Record<string, unknown>[] = [
      { BillingState: 'Saxony', BillingCountry: 'Germany', BillingCountryCode: 'DE' },
      { BillingState: 'Bretagne', BillingCountry: 'France', BillingCountryCode: 'US' },
    ];
    fitting.fit(records, undefined, 0);

    expect(records).toEqual([{ BillingCountryCode: 'DE' }, { BillingCountryCode: 'US' }]);
    expect(answers(records)).toEqual([undefined, undefined]);
  });

  it('sets the random picks of the wizard to the rest of the address, and says so', async () => {
    // The wizard gives every picklist it describes a random pick among the
    // org's values: a country and a state drawn apart from the city.
    const fitting = await billingFitting([...BILLING_RULES, ...BILLING_PICKS]);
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
    expect(answers(records)).toEqual([undefined, undefined]);
    expect(fitting.notes()).toEqual([
      'Drawn without BillingState on 1 record: this org takes a state only from its ' +
        'picklist (BillingStateCode), which lists no state for Germany (1).',
      'BillingCountryCode and BillingStateCode set from the rest of the address, in place of ' +
        "their random picks: this org takes a state only from the list of the record's country.",
    ]);
  });

  it('sets the random picks to a state the user fixed, beside the country the faker drew', async () => {
    const fitting = await billingFitting([
      faker('BillingCountry', 'location.country'),
      fixed('BillingState', 'California'),
      ...BILLING_PICKS,
    ]);
    const records: Record<string, unknown>[] = [
      {
        BillingState: 'California',
        BillingCountry: 'United States',
        BillingCountryCode: 'AQ',
        BillingStateCode: 'TO',
      },
    ];
    fitting.fit(records, undefined, 0);

    expect(records).toEqual([{ BillingCountryCode: 'US', BillingStateCode: 'CA' }]);
    expect(answers(records)).toEqual([undefined]);
    expect(fitting.notes()).toEqual([
      'BillingCountryCode and BillingStateCode set from the rest of the address, in place of ' +
        "their random picks: this org takes a state only from the list of the record's country.",
    ]);
  });

  it('never leaves two random picks side by side: a state is kept only where its country lists it', async () => {
    // The wizard leaves a person account's mailing address blank and picks
    // its two picklists at random: France and São Paulo, refused together.
    const [mailing] = addressPicklistsOf(addressFields('PersonMailing'));
    const fitting = await billingFitting(
      [
        fixed('PersonMailingCountry'),
        fixed('PersonMailingState'),
        random('PersonMailingCountryCode', ['FR', 'BR', 'US']),
        random('PersonMailingStateCode', ['SP']),
      ],
      [mailing],
    );
    const blank = { PersonMailingCountry: null, PersonMailingState: null };
    const records: Record<string, unknown>[] = [
      { ...blank, PersonMailingCountryCode: 'FR', PersonMailingStateCode: 'SP' },
      { ...blank, PersonMailingCountryCode: 'BR', PersonMailingStateCode: 'SP' },
      { ...blank, PersonMailingCountryCode: 'US', PersonMailingStateCode: 'SP' },
    ];
    fitting.fit(records, undefined, 0);

    expect(records).toEqual([
      { ...blank, PersonMailingCountryCode: 'FR' },
      { ...blank, PersonMailingCountryCode: 'BR', PersonMailingStateCode: 'SP' },
      { ...blank, PersonMailingCountryCode: 'US' },
    ]);
    expect(answers(records, 'PersonMailing')).toEqual([undefined, undefined, undefined]);
    expect(fitting.notes()).toEqual([
      'Drawn without PersonMailingState on 2 records: this org takes a state only from its ' +
        'picklist (PersonMailingStateCode), which lists no state for France (1), and none of ' +
        'the states drawn for United States (1).',
    ]);
  });

  it('draws no address part of a country the org does not list, and says so', async () => {
    const [noFrance] = addressPicklistsOf(addressFields('Billing')).map((picklist) => ({
      ...picklist,
      countries: picklist.countries.filter((country) => country.code !== 'FR'),
    }));
    const fitting = await billingFitting([...BILLING_RULES, ...BILLING_PICKS], [noFrance]);
    const records: Record<string, unknown>[] = [
      {
        BillingCity: 'Rennes',
        BillingState: 'Bretagne',
        BillingCountry: 'France',
        BillingCountryCode: 'US',
        BillingStateCode: 'CA',
      },
    ];
    fitting.fit(records, undefined, 0);

    expect(records).toEqual([{ BillingCity: 'Rennes' }]);
    expect(fitting.notes()).toEqual([
      "Drawn without BillingCountry or BillingState on 1 record: this org's picklist " +
        '(BillingCountryCode) does not list France (1).',
    ]);
  });

  it('leaves what the user gave for the org to judge, what the seed drew of it taken out', async () => {
    const fitting = await billingFitting([
      fixed('BillingCountry', 'Atlantis'),
      faker('BillingState', 'location.state'),
    ]);
    const states = await billingFitting([
      faker('BillingCountry', 'location.country'),
      fixed('BillingState', 'Bavaria'),
    ]);
    const records: Record<string, unknown>[] = [
      { BillingCountry: 'Atlantis', BillingState: 'Bretagne' },
    ];
    const bavaria: Record<string, unknown>[] = [
      { BillingCountry: 'Germany', BillingState: 'Bavaria' },
    ];
    fitting.fit(records, undefined, 0);
    states.fit(bavaria, undefined, 0);

    expect(records).toEqual([{ BillingCountry: 'Atlantis' }]);
    expect(answers(records)).toEqual([['BillingCountry']]);
    expect(bavaria).toEqual([{ BillingCountryCode: 'DE', BillingState: 'Bavaria' }]);
    expect(answers(bavaria)).toEqual([['BillingState']]);
    expect(fitting.notes()).toEqual([]);
  });

  it('fits the country alone when no rule names the state', async () => {
    const fitting = await billingFitting([faker('BillingCountry', 'location.country')]);
    const records: Record<string, unknown>[] = [{ BillingCountry: 'Spain' }];
    fitting.fit(records, undefined, 0);

    expect(records).toEqual([{ BillingCountryCode: 'ES' }]);
  });

  it('folds the org’s lists once, not again for each record', async () => {
    const fitting = await billingFitting();
    const records = Array.from({ length: 1000 }, () => ({
      BillingState: 'Texas',
      BillingCountry: 'United States',
    }));
    const normalize = vi.spyOn(String.prototype, 'normalize');
    try {
      fitting.fit(records, undefined, 0);
      // Each record folds its own country and state: two names, not the
      // 235 countries and the 51 states of its country.
      expect(normalize.mock.calls.length).toBeLessThanOrEqual(2 * records.length);
    } finally {
      normalize.mockRestore();
    }
  });

  it('reads no describe for an object whose rules draw no part of an address', async () => {
    const read = vi.fn(async () => [BILLING]);
    expect(await addressFittingOf([faker('Name', 'company.name')], read)).toBeUndefined();
    expect(
      await addressFittingOf(
        [fixed('BillingCountry', 'France'), fixed('BillingCountryCode', 'FR')],
        read,
      ),
    ).toBeUndefined();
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
