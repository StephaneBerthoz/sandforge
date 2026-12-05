import { describe, it, expect, vi } from 'vitest';
import { MINIMAL_DEMO } from '@sandforge/shared';
import { SeedOrchestrator } from './SeedOrchestrator';
import type { InsertFn, InsertedRow, SeedOrchestratorDependencies } from './SeedOrchestrator';
import { SeedValidator } from './SeedValidator';
import { DataPlanBuilder } from './DataPlanBuilder';
import { FieldMapper } from './FieldMapper';
import { FakerFallback } from './FakerFallback';
import { AIDataGenerator } from './AIDataGenerator';
import { ReferenceLinker } from './ReferenceLinker';
import { GEO_DATA } from './GeoCoherentGenerator';
import { describedFieldsOf, type SeedDescribe } from './describedFields';
import {
  LISTED_COUNTRIES,
  LISTED_STATES,
  addressFields,
  addressTextFields,
} from './addressPicklists.fixtures';

/** The address of each object of the template the org holds to its picklists. */
const ADDRESS_OF: Readonly<Record<string, string>> = { Account: 'Billing', Contact: 'Mailing' };

const STATE_REFUSAL =
  "There's a problem with this state, even though it may appear correct. Please select a " +
  'state from the list of valid states.';
const COUNTRY_REFUSAL =
  "There's a problem with this country, even though it may appear correct. Please select a " +
  'country/territory from the list of valid countries.';

/** The code of the country the org lists under `label`, as it matches a text field's value. */
function countryByLabel(label: unknown): string | undefined {
  return LISTED_COUNTRIES.find(([, listed]) => listed === label)?.[0];
}

/**
 * Why an org with state and country picklists refuses a record's address, as
 * a Developer Edition with them answered: a state its country does not list
 * is refused, whether it comes by its code or by its text — the text matched
 * to the state's label, which an org that never changed them holds as its
 * integration value. Its states are those the fixture decoded apart, not
 * what the code under test reads off `validFor`.
 */
function addressRefusal(record: Record<string, unknown>, prefix: string): InsertedRow | undefined {
  const refused = (field: string, message: string): InsertedRow => ({
    error: `FIELD_INTEGRITY_EXCEPTION: ${message}`,
    errorDetails: [{ statusCode: 'FIELD_INTEGRITY_EXCEPTION', message, fields: [field] }],
  });
  let country: string | undefined;
  const code = record[`${prefix}CountryCode`];
  if (code !== undefined) {
    if (!LISTED_COUNTRIES.some(([listed]) => listed === code)) {
      return refused(`${prefix}CountryCode`, COUNTRY_REFUSAL);
    }
    country = code as string;
  }
  const text = record[`${prefix}Country`];
  if (text !== undefined) {
    const byText = countryByLabel(text);
    if (!byText || (country !== undefined && byText !== country)) {
      return refused(`${prefix}Country`, COUNTRY_REFUSAL);
    }
    country = byText;
  }
  const listed = LISTED_STATES.filter(([, , of]) => of === country);
  const stateCode = record[`${prefix}StateCode`];
  if (stateCode !== undefined && !listed.some(([listedCode]) => listedCode === stateCode)) {
    return refused(`${prefix}StateCode`, STATE_REFUSAL);
  }
  const stateText = record[`${prefix}State`];
  if (stateText !== undefined && !listed.some(([, label]) => label === stateText)) {
    return refused(`${prefix}State`, STATE_REFUSAL);
  }
  return undefined;
}

/**
 * A target answering per row, as the REST path does, that keeps every row it
 * is sent. With the picklists, it refuses an address they do not take; its
 * describe gives an account's and a contact's address with them or without.
 */
function target(options: { picklists: boolean }) {
  const sent = new Map<string, Record<string, unknown>[]>();
  let next = 0;
  const insert = vi.fn<InsertFn>(async (_orgId, objectApiName, records) => {
    sent.set(objectApiName, [
      ...(sent.get(objectApiName) ?? []),
      ...records.map((r) => ({ ...r })),
    ]);
    const prefix = ADDRESS_OF[objectApiName];
    const rows = records.map((record): InsertedRow => {
      const refusal =
        options.picklists && prefix !== undefined ? addressRefusal(record, prefix) : undefined;
      return refusal ?? { id: `a0X${String(++next).padStart(15, '0')}` };
    });
    return {
      successIds: rows.flatMap((r) => (r.id ? [r.id] : [])),
      errors: rows.flatMap((r) => (r.id ? [] : [r.error ?? ''])),
      rows,
    };
  });
  const describe = vi.fn(async (objectApiName: string): Promise<SeedDescribe> => {
    const prefix = ADDRESS_OF[objectApiName];
    if (prefix === undefined) return { fields: [] };
    return {
      fields: options.picklists ? addressFields(prefix) : addressTextFields(prefix),
    };
  });
  return { insert, describe, sent };
}

function seedDeps(
  org: ReturnType<typeof target>,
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
    // The rules the wizard gives an account's address on such an org: the
    // text fields drawn together, the two picklists each a random pick among
    // every value the org lists.
    const wizardAccounts = {
      objectApiName: 'Account',
      recordCount: 30,
      fieldRules: [
        { fieldApiName: 'Name', ruleType: 'faker', config: { fakerMethod: 'company' } },
        { fieldApiName: 'BillingCity', ruleType: 'faker', config: { fakerMethod: 'city' } },
        { fieldApiName: 'BillingState', ruleType: 'faker', config: { fakerMethod: 'state' } },
        { fieldApiName: 'BillingCountry', ruleType: 'faker', config: { fakerMethod: 'country' } },
        {
          fieldApiName: 'BillingCountryCode',
          ruleType: 'picklist_random',
          config: { picklistValues: LISTED_COUNTRIES.map(([code]) => code) },
        },
        {
          fieldApiName: 'BillingStateCode',
          ruleType: 'picklist_random',
          config: { picklistValues: LISTED_STATES.map(([code]) => code) },
        },
      ],
      excludedFields: [],
      insertOrder: 0,
      batchSize: 200,
    } as (typeof MINIMAL_DEMO)['objects'][number];
    const org = target({ picklists: true });
    const result = await new SeedOrchestrator(seedDeps(org, 'en_US')).execute(
      { ...MINIMAL_DEMO, objects: [wizardAccounts], relations: [] },
      'org',
    );

    expect(resultOf(result, 'Account')).toMatchObject({ recordsCreated: 30, recordsFailed: 0 });
    expect(resultOf(result, 'Account').errors).toEqual([
      'Written with BillingCountryCode and BillingStateCode from the address drawn, in place ' +
        "of their random picks: this org takes a state only from the list of the record's country.",
    ]);
  });

  it('says on each object how many records went without their state, and for which country', async () => {
    const org = target({ picklists: true });
    const result = await new SeedOrchestrator(seedDeps(org, 'de_DE')).execute(MINIMAL_DEMO, 'org');

    expect(resultOf(result, 'Account').errors).toContain(
      'Written without BillingState on 50 records: this org takes a state only from its ' +
        'picklist (BillingStateCode), which lists no state for Germany (50).',
    );
    expect(resultOf(result, 'Contact').errors).toContain(
      'Written without MailingState on 100 records: this org takes a state only from its ' +
        'picklist (MailingStateCode), which lists no state for Germany (100).',
    );
  });

  it('says nothing of states when every one drawn is listed', async () => {
    const org = target({ picklists: true });
    const result = await new SeedOrchestrator(seedDeps(org, 'en_US')).execute(MINIMAL_DEMO, 'org');

    expect(resultOf(result, 'Account').errors).toEqual([]);
    expect(resultOf(result, 'Contact').errors).toEqual([]);
  });

  it('says it on a dry run too, whose insert answers every record and checks none', async () => {
    // The command line's dry run drives the same run with an insert that
    // writes nothing and answers each record with an id of its own.
    let next = 0;
    const dry = target({ picklists: true });
    const dryRun = {
      ...dry,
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
      'Written without BillingState on 50 records: this org takes a state only from its ' +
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
