import { describe, it, expect, vi } from 'vitest';
import { MINIMAL_DEMO } from '@sandforge/shared';
import type { FieldRule, SeedRow, SeedTemplate } from '@sandforge/shared';
import { SeedOrchestrator } from './SeedOrchestrator';
import type { InsertFn, InsertedRow, SeedOrchestratorDependencies } from './SeedOrchestrator';
import { SeedValidator } from './SeedValidator';
import { DataPlanBuilder } from './DataPlanBuilder';
import { FieldMapper } from './FieldMapper';
import { FakerFallback } from './FakerFallback';
import { AIDataGenerator } from './AIDataGenerator';
import { ReferenceLinker } from './ReferenceLinker';
import { GEO_DATA } from './GeoCoherentGenerator';
import { describedFieldsOf, type SeedDescribe, type SeedDescribeField } from './describedFields';
import {
  LISTED_COUNTRIES,
  LISTED_STATES,
  addressFields,
  addressRefusal,
  addressTextFields,
} from './addressPicklists.fixtures';

/** The addresses of each object of the template the org holds to its picklists. */
const ADDRESSES_OF: Readonly<Record<string, readonly string[]>> = {
  Account: ['Billing', 'PersonMailing'],
  Contact: ['Mailing'],
};

/**
 * A target answering per row, as the REST path does, that keeps every row it
 * is sent. With the picklists, it refuses an address they do not take; its
 * describe gives an account's and a contact's addresses with them or without.
 *
 * @param fieldsOf - The fields of an address the describe gives, the
 *   picklists' or the text fields alone.
 */
function target(
  options: { picklists: boolean },
  fieldsOf: (prefix: string) => SeedDescribeField[] = options.picklists
    ? (prefix) => addressFields(prefix)
    : addressTextFields,
) {
  const sent = new Map<string, Record<string, unknown>[]>();
  let next = 0;
  const insert = vi.fn<InsertFn>(async (_orgId, objectApiName, records) => {
    sent.set(objectApiName, [
      ...(sent.get(objectApiName) ?? []),
      ...records.map((r) => ({ ...r })),
    ]);
    const prefixes = options.picklists ? (ADDRESSES_OF[objectApiName] ?? []) : [];
    const rows = records.map((record): InsertedRow => {
      const refusal = prefixes
        .map((prefix) => addressRefusal(record, prefix))
        .find((found) => found !== undefined);
      return refusal ?? { id: `a0X${String(++next).padStart(15, '0')}` };
    });
    return {
      successIds: rows.flatMap((r) => (r.id ? [r.id] : [])),
      errors: rows.flatMap((r) => (r.id ? [] : [r.error ?? ''])),
      rows,
    };
  });
  const describe = vi.fn(async (objectApiName: string): Promise<SeedDescribe> => ({
    fields: (ADDRESSES_OF[objectApiName] ?? []).flatMap(fieldsOf),
  }));
  return { insert, describe, sent };
}

function seedDeps(
  org: Pick<ReturnType<typeof target>, 'insert' | 'describe'>,
  locale: string,
  withAddresses = true,
): SeedOrchestratorDependencies {
  return {
    validator: new SeedValidator(),
    planBuilder: new DataPlanBuilder(),
    fieldMapper: new FieldMapper({
      aiGenerator: new AIDataGenerator(() => {
        throw new Error('no AI here');
      }),
      fakerFallback: new FakerFallback(locale),
    }),
    referenceLinker: new ReferenceLinker(),
    insert: org.insert,
    generateId: () => 'op-1',
    now: () => '2026-12-05T00:00:00.000Z',
    ...(withAddresses
      ? { describeAddressPicklists: describedFieldsOf(org.describe).addressPicklists }
      : {}),
  };
}

function resultOf(result: Awaited<ReturnType<SeedOrchestrator['execute']>>, name: string) {
  const found = result.objectResults.find((o) => o.objectApiName === name);
  if (!found) throw new Error(`no result for ${name}`);
  return found;
}

const faker = (fieldApiName: string, fakerMethod: string): FieldRule => ({
  fieldApiName,
  ruleType: 'faker',
  config: { fakerMethod },
});

/** The rules the built-in templates give an account's billing address. */
const BILLING_RULES: FieldRule[] = [
  faker('Name', 'company'),
  faker('BillingCity', 'city'),
  faker('BillingState', 'state'),
  faker('BillingCountry', 'country'),
];

/** The random picks the wizard gives the two picklists of an address, among every value listed. */
function picksOf(prefix: string): FieldRule[] {
  return [
    {
      fieldApiName: `${prefix}CountryCode`,
      ruleType: 'picklist_random',
      config: { picklistValues: LISTED_COUNTRIES.map(([code]) => code) },
    },
    {
      fieldApiName: `${prefix}StateCode`,
      ruleType: 'picklist_random',
      config: { picklistValues: LISTED_STATES.map(([code]) => code) },
    },
  ];
}

/** A template of accounts alone, with `rules`, and the rows that give some of their values. */
function accounts(count: number, rules: FieldRule[], rows?: SeedRow[]): SeedTemplate {
  return {
    ...MINIMAL_DEMO,
    objects: [
      {
        objectApiName: 'Account',
        recordCount: count,
        fieldRules: rules,
        excludedFields: [],
        insertOrder: 0,
        batchSize: 200,
        ...(rows ? { rows } : {}),
      },
    ],
    relations: [],
  };
}

const REPLACED =
  'BillingCountryCode and BillingStateCode set from the rest of the address, in place of ' +
  "their random picks: this org takes a state only from the list of the record's country.";

describe('SeedOrchestrator — an org with state and country picklists', () => {
  it.each(['fr_FR', 'de_DE', 'es_ES', 'en_US', 'pt_BR', 'ja_JP'])(
    'writes every account, contact and opportunity of the template seeded in %s',
    async (locale) => {
      const org = target({ picklists: true });
      const result = await new SeedOrchestrator(seedDeps(org, locale)).execute(MINIMAL_DEMO, 'org');

      expect(resultOf(result, 'Account')).toMatchObject({ recordsCreated: 50, recordsFailed: 0 });
      expect(resultOf(result, 'Contact')).toMatchObject({ recordsCreated: 100, recordsFailed: 0 });
      expect(resultOf(result, 'Opportunity')).toMatchObject({
        recordsCreated: 200,
        recordsFailed: 0,
      });
      expect(result.status).toBe('success');
    },
  );

  it('writes a French account by its country code, without the region the org does not list', async () => {
    const org = target({ picklists: true });
    await new SeedOrchestrator(seedDeps(org, 'fr_FR')).execute(MINIMAL_DEMO, 'org');

    for (const account of org.sent.get('Account') ?? []) {
      expect(account.BillingCountryCode).toBe('FR');
      expect(account).not.toHaveProperty('BillingCountry');
      expect(account).not.toHaveProperty('BillingState');
      expect(account).not.toHaveProperty('BillingStateCode');
      expect(GEO_DATA.fr_FR.map((tuple) => tuple.city)).toContain(account.BillingCity);
    }
  });

  it('writes a Brazilian state by the code its country lists, the city still in it', async () => {
    const org = target({ picklists: true });
    await new SeedOrchestrator(seedDeps(org, 'pt_BR')).execute(MINIMAL_DEMO, 'org');

    const byCity = new Map(GEO_DATA.pt_BR.map((tuple) => [tuple.city, tuple.state]));
    const codeOf = (state: string) =>
      LISTED_STATES.find(
        ([, label, country]) =>
          country === 'BR' &&
          label.normalize('NFD').replace(/\p{M}/gu, '') === state.normalize('NFD'),
      )?.[0];
    for (const account of org.sent.get('Account') ?? []) {
      expect(account.BillingCountryCode).toBe('BR');
      expect(account.BillingStateCode).toBe(codeOf(byCity.get(String(account.BillingCity)) ?? ''));
    }
  });

  it('writes every account of a wizard template, whose picklists of the address it picks at random', async () => {
    const org = target({ picklists: true });
    const result = await new SeedOrchestrator(seedDeps(org, 'en_US')).execute(
      accounts(30, [...BILLING_RULES, ...picksOf('Billing')]),
      'org',
    );

    expect(resultOf(result, 'Account')).toMatchObject({ recordsCreated: 30, recordsFailed: 0 });
    expect(resultOf(result, 'Account').errors).toEqual([REPLACED]);
  });

  it('writes every account of a wizard template whose state the user fixed', async () => {
    const org = target({ picklists: true });
    const result = await new SeedOrchestrator(seedDeps(org, 'en_US')).execute(
      accounts(20, [
        faker('Name', 'company'),
        faker('BillingCountry', 'country'),
        { fieldApiName: 'BillingState', ruleType: 'static', config: { staticValue: 'California' } },
        ...picksOf('Billing'),
      ]),
      'org',
    );

    expect(resultOf(result, 'Account')).toMatchObject({ recordsCreated: 20, recordsFailed: 0 });
    for (const account of org.sent.get('Account') ?? []) {
      expect(account).toMatchObject({ BillingCountryCode: 'US', BillingStateCode: 'CA' });
    }
  });

  it('writes every account whose row or rule gives its country, what the faker drew following it', async () => {
    // A row names the country by its code or by its text, or a rule sets its
    // code: the faker's French country and region went beside it, and the
    // org refused the record.
    const rows: SeedRow[] = [
      { key: 'a', values: { Name: 'Code', BillingCountryCode: 'FR' } },
      { key: 'b', values: { Name: 'Text', BillingCountry: 'France' } },
      { key: 'c', values: { Name: 'Elsewhere', BillingCountry: 'United States' } },
      { key: 'd', values: { Name: 'Drawn' } },
    ];
    const byRow = target({ picklists: true });
    const fromRows = await new SeedOrchestrator(seedDeps(byRow, 'fr_FR')).execute(
      accounts(4, BILLING_RULES, rows),
      'org',
    );
    const byRule = target({ picklists: true });
    const fromRule = await new SeedOrchestrator(seedDeps(byRule, 'de_DE')).execute(
      accounts(10, [
        ...BILLING_RULES,
        { fieldApiName: 'BillingCountryCode', ruleType: 'static', config: { staticValue: 'DE' } },
      ]),
      'org',
    );

    expect(resultOf(fromRows, 'Account')).toMatchObject({ recordsCreated: 4, recordsFailed: 0 });
    expect(byRow.sent.get('Account')).toEqual([
      expect.objectContaining({ BillingCountryCode: 'FR' }),
      expect.objectContaining({ BillingCountry: 'France' }),
      expect.objectContaining({ BillingCountry: 'United States' }),
      expect.objectContaining({ BillingCountryCode: 'FR' }),
    ]);
    expect(resultOf(fromRule, 'Account')).toMatchObject({ recordsCreated: 10, recordsFailed: 0 });
  });

  it('writes the random picks of a person account’s mailing address only where they agree', async () => {
    // The wizard leaves the texts blank and picks the two picklists at
    // random: a country and a state of another, refused together.
    const org = target({ picklists: true });
    const result = await new SeedOrchestrator(seedDeps(org, 'en_US')).execute(
      accounts(40, [
        faker('Name', 'company'),
        { fieldApiName: 'PersonMailingCountry', ruleType: 'static', config: {} },
        { fieldApiName: 'PersonMailingState', ruleType: 'static', config: {} },
        ...picksOf('PersonMailing'),
      ]),
      'org',
    );

    expect(resultOf(result, 'Account')).toMatchObject({ recordsCreated: 40, recordsFailed: 0 });
    expect(resultOf(result, 'Account').errors[0]).toMatch(
      /^Drawn without PersonMailingState on \d+ records: this org takes a state only from its picklist \(PersonMailingStateCode\)/,
    );
  });

  it('writes the accounts of a country the org does not list without it, and says so', async () => {
    const noFrance = (prefix: string): SeedDescribeField[] =>
      addressFields(prefix).map((field) =>
        field.name === `${prefix}CountryCode`
          ? {
              ...field,
              picklistValues: (field.picklistValues ?? []).map((value) =>
                value.value === 'FR' ? { ...value, active: false } : value,
              ),
            }
          : field,
      );
    const org = target({ picklists: true }, noFrance);
    const result = await new SeedOrchestrator(seedDeps(org, 'fr_FR')).execute(
      accounts(5, [...BILLING_RULES, ...picksOf('Billing')]),
      'org',
    );

    // The fake org still lists France; what is checked is what went.
    expect(resultOf(result, 'Account')).toMatchObject({ recordsCreated: 5, recordsFailed: 0 });
    for (const account of org.sent.get('Account') ?? []) {
      expect(Object.keys(account).filter((key) => /Billing(Country|State)/.test(key))).toEqual([]);
    }
    expect(resultOf(result, 'Account').errors).toEqual([
      "Drawn without BillingCountry or BillingState on 5 records: this org's picklist " +
        '(BillingCountryCode) does not list France (5).',
    ]);
  });

  it('says on each object how many records were drawn without their state, and for which country', async () => {
    const org = target({ picklists: true });
    const result = await new SeedOrchestrator(seedDeps(org, 'de_DE')).execute(MINIMAL_DEMO, 'org');

    expect(resultOf(result, 'Account').errors).toContain(
      'Drawn without BillingState on 50 records: this org takes a state only from its ' +
        'picklist (BillingStateCode), which lists no state for Germany (50).',
    );
    expect(resultOf(result, 'Contact').errors).toContain(
      'Drawn without MailingState on 100 records: this org takes a state only from its ' +
        'picklist (MailingStateCode), which lists no state for Germany (100).',
    );
  });

  it('says nothing of states when every one drawn is listed', async () => {
    const org = target({ picklists: true });
    const result = await new SeedOrchestrator(seedDeps(org, 'en_US')).execute(MINIMAL_DEMO, 'org');

    expect(resultOf(result, 'Account').errors).toEqual([]);
    expect(resultOf(result, 'Contact').errors).toEqual([]);
  });

  it('says it on a run whose insert answers every record and checks none, as a dry run does', async () => {
    let next = 0;
    const dry = target({ picklists: true });
    const dryRun = {
      describe: dry.describe,
      insert: vi.fn<InsertFn>(async (_o, _n, records) => {
        const ids = records.map(() => `dry-${next++}`);
        return { successIds: ids, errors: [], rows: ids.map((id) => ({ id })) };
      }),
    };
    const result = await new SeedOrchestrator(seedDeps(dryRun, 'fr_FR')).execute(
      MINIMAL_DEMO,
      'org',
    );

    expect(resultOf(result, 'Account').errors).toEqual([
      'Drawn without BillingState on 50 records: this org takes a state only from its ' +
        'picklist (BillingStateCode), which lists no state for France (50).',
    ]);
  });

  it('reads the describe it already reads, once an object, and none for an object without an address', async () => {
    const org = target({ picklists: true });
    await new SeedOrchestrator(seedDeps(org, 'fr_FR')).execute(MINIMAL_DEMO, 'org');

    expect(org.describe.mock.calls.map(([name]) => name).sort()).toEqual(['Account', 'Contact']);
  });
});

describe('SeedOrchestrator — an org without state and country picklists', () => {
  it('writes the addresses as it drew them, as it did before', async () => {
    const org = target({ picklists: false });
    const result = await new SeedOrchestrator(seedDeps(org, 'fr_FR')).execute(MINIMAL_DEMO, 'org');

    expect(resultOf(result, 'Account')).toMatchObject({ recordsCreated: 50, recordsFailed: 0 });
    const regions = GEO_DATA.fr_FR.map((tuple) => tuple.state);
    for (const account of org.sent.get('Account') ?? []) {
      expect(account.BillingCountry).toBe('France');
      expect(regions).toContain(account.BillingState);
      expect(account).not.toHaveProperty('BillingCountryCode');
      expect(account).not.toHaveProperty('BillingStateCode');
    }
    for (const contact of org.sent.get('Contact') ?? []) {
      expect(contact.MailingCountry).toBe('France');
      expect(regions).toContain(contact.MailingState);
    }
    expect(resultOf(result, 'Account').errors).toEqual([]);
  });

  it('sends the same fields as a run that is not given the picklists at all', async () => {
    const read = target({ picklists: false });
    const unread = target({ picklists: false });
    await new SeedOrchestrator(seedDeps(read, 'de_DE')).execute(MINIMAL_DEMO, 'org');
    await new SeedOrchestrator(seedDeps(unread, 'de_DE', false)).execute(MINIMAL_DEMO, 'org');

    const fields = (org: ReturnType<typeof target>, name: string) =>
      (org.sent.get(name) ?? []).map((record) => Object.keys(record).sort());
    expect(fields(read, 'Account')).toEqual(fields(unread, 'Account'));
    expect(fields(read, 'Contact')).toEqual(fields(unread, 'Contact'));
  });
});
