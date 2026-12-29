import type { DataOpsAnonymizationRule } from '@sandforge/shared';
import { describe, expect, it } from 'vitest';

import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import { ComplianceEngine } from '../autopilot/ComplianceEngine.js';
import { detectPersonalFields } from '../autopilot/personalFields.js';
import { SmartAnonymizer } from '../autopilot/SmartAnonymizer.js';
import { ForgeAnonymizer } from '../forge/ForgeAnonymizer.js';
import { AnonymizationEngine } from './AnonymizationEngine.js';
import type { DescribedField } from './DataQualityScanner.js';
import { everyPersonalField } from './everyPersonalField.js';
import { suggestMaskingRule } from './maskingSuggestion.js';
import { partOfAPersonsAddress } from './personAddress.js';

const field = (name: string, type = 'string'): DescribedField => ({
  name,
  label: name,
  type,
  createable: true,
  updateable: true,
  nillable: true,
});

/** A person as each object holds one, with an address of the org's own. */
const HOLDERS: ReadonlyArray<readonly [objectApiName: string, suffix: string]> = [
  ['Contact', '__s'],
  ['Lead', '__s'],
  ['Account', '__ps'],
];

const STREET = '41 Pelham Row';
const CITY = 'Portland';
/** Starts with a zero, as none a masking makes up does: one it could draw came back once in ninety thousand. */
const POSTAL = '04101';

/** The record, its address under the names its object gives it. */
const personOf = (suffix: string, n = 1): Record<string, unknown> => ({
  Id: `00300000000000${n}AAA`,
  LastName: 'Thornquist',
  MailingStreet: '7 Quarry Lane',
  [`Home__Street${suffix}`]: STREET,
  [`Home__City${suffix}`]: CITY,
  [`Home__PostalCode${suffix}`]: POSTAL,
  Description: `Out on Fridays. She can be found at ${STREET}, ${CITY} ME ${POSTAL}.`,
});

/** The fields of that record, as its describe gives them. */
const fieldsOf = (suffix: string): DescribedField[] => [
  field('LastName'),
  field('MailingStreet', 'textarea'),
  field(`Home__Street${suffix}`, 'textarea'),
  field(`Home__City${suffix}`),
  field(`Home__PostalCode${suffix}`),
  field('Description', 'textarea'),
];

/** The rules a masking of everything draws for the record. */
function rulesOn(objectApiName: string, suffix: string): DataOpsAnonymizationRule[] {
  return everyPersonalField(objectApiName, fieldsOf(suffix), []).map((found) => {
    const rule = suggestMaskingRule(found)!;
    return {
      objectApiName,
      fieldApiName: found.field.name,
      method: rule.ruleType,
      config: rule.config ?? {},
    };
  });
}

const MADE_UP_STREET = /^\d+ [A-Z][a-z]+ (?:St|Ave|Dr|Ln|Rd|Way|Blvd)$/;

describe('partOfAPersonsAddress', () => {
  it.each([
    ['Contact', 'Home__Street__s', 'address'],
    ['contact', 'Home__City__s', 'city'],
    ['Lead', 'ns__Home__PostalCode__s', 'postalCode'],
    ['User', 'Home__City__s', 'city'],
    ['Individual', 'Home__Street__s', 'address'],
    ['Account', 'Home__Street__ps', 'address'],
    ['Account', 'ns__Home__City__ps', 'city'],
  ])('gives %s.%s the part %s of the made-up address', (objectApiName, name, part) => {
    expect(partOfAPersonsAddress(objectApiName, name)).toBe(part);
  });

  it.each([
    // A company's address, and one of a record that is no one.
    ['Account', 'Site__Street__s'],
    ['Warehouse__c', 'Site__City__s'],
    // A list the org holds, and coordinates: nothing made up fits them.
    ['Contact', 'Home__StateCode__s'],
    ['Contact', 'Home__Country__s'],
    ['Contact', 'Home__Latitude__s'],
    // Fields whose names only read like a part of one.
    ['Contact', 'Street_City__c'],
    ['Contact', 'Home__c'],
    ['Contact', 'Capacity__s'],
    ['Contact', 'MailingStreet'],
  ])('gives %s.%s none', (objectApiName, name) => {
    expect(partOfAPersonsAddress(objectApiName, name)).toBeUndefined();
  });
});

describe("a person's custom address, when everything is anonymized", () => {
  it.each(HOLDERS)(
    'a masking writes the made-up address of the person on %s, and in the text that gives it',
    (objectApiName, suffix) => {
      const engine = new AnonymizationEngine(undefined, 'key', true);
      const [masked] = engine.anonymize([personOf(suffix)], rulesOn(objectApiName, suffix));

      expect(masked[`Home__Street${suffix}`]).toMatch(MADE_UP_STREET);
      expect(masked[`Home__City${suffix}`]).toMatch(/^[A-Z][a-z]+$/);
      // The address is the person's own: its mailing one is the same.
      expect(masked[`Home__Street${suffix}`]).toBe(masked.MailingStreet);
      const text = String(masked.Description);
      expect(text).toContain('Out on Fridays. She can be found at ');
      expect(text).toContain(String(masked[`Home__Street${suffix}`]));
      for (const held of [STREET, CITY, POSTAL]) expect(text).not.toContain(held);
    },
  );

  it.each(HOLDERS)(
    'a clone writes the made-up address of the person on %s, its town and its postal code with it',
    (objectApiName, suffix) => {
      const [cloned] = new ForgeAnonymizer(undefined, 'key').anonymize({
        objectApiName,
        records: [personOf(suffix)],
        sourceIds: ['003000000000001AAA'],
        fields: fieldsOf(suffix),
        methods: {},
        everything: true,
      });

      expect(cloned[`Home__Street${suffix}`]).toMatch(MADE_UP_STREET);
      expect(cloned[`Home__City${suffix}`]).toMatch(/^[A-Z][a-z]+$/);
      expect(cloned[`Home__PostalCode${suffix}`]).toMatch(/^\d{5}$/);
      for (const held of [STREET, CITY, POSTAL]) {
        expect(String(cloned.Description)).not.toContain(held);
      }
    },
  );

  it.each(HOLDERS)(
    'an Autopilot run writes the made-up address of the person on %s',
    (objectApiName, suffix) => {
      const engine = new ComplianceEngine();
      const detected = detectPersonalFields(
        new PIIDetector(),
        new Map([[objectApiName, { fields: fieldsOf(suffix) } as never]]),
        undefined,
        true,
      );
      const rules = engine.generateRules(engine.buildProfile('every_personal_field', detected));
      const [copied] = new SmartAnonymizer().anonymize([personOf(suffix)], rules, objectApiName);

      expect(copied[`Home__Street${suffix}`]).toMatch(MADE_UP_STREET);
      expect(copied[`Home__City${suffix}`]).toMatch(/^[A-Z][a-z]+$/);
      expect(copied[`Home__Street${suffix}`]).toBe(copied.MailingStreet);
    },
  );
});

describe('a custom address left as it was', () => {
  const TOKEN = /^fake_[0-9a-f]{8}$/;

  it("takes the token it took on a company, whose address is no one's", () => {
    const company = { ...personOf('__s'), Id: '001000000000001AAA' };
    const [masked] = new AnonymizationEngine(undefined, 'key', true).anonymize(
      [company],
      rulesOn('Account', '__s'),
    );
    expect(masked.Home__Street__s).toMatch(TOKEN);
    expect(masked.Home__City__s).toMatch(TOKEN);

    const [cloned] = new ForgeAnonymizer(undefined, 'key').anonymize({
      objectApiName: 'Account',
      records: [company],
      sourceIds: ['001000000000001AAA'],
      fields: fieldsOf('__s'),
      methods: {},
      everything: true,
    });
    expect(cloned.Home__Street__s).toMatch(TOKEN);
  });

  it('takes the token it took in a run that did not ask for everything, its texts read as they were', () => {
    const [masked] = new AnonymizationEngine(undefined, 'key').anonymize(
      [personOf('__s')],
      rulesOn('Contact', '__s'),
    );
    expect(masked.Home__Street__s).toMatch(TOKEN);
    expect(masked.Description).toContain(STREET);

    const [cloned] = new ForgeAnonymizer(undefined, 'key').anonymize({
      objectApiName: 'Contact',
      records: [personOf('__s')],
      sourceIds: ['003000000000001AAA'],
      fields: fieldsOf('__s'),
      methods: {},
    });
    expect(cloned.Home__City__s).toMatch(TOKEN);

    const engine = new ComplianceEngine();
    const labelled = { ...field('Home__Street__s', 'textarea'), label: 'Home Address (Street)' };
    const detected = detectPersonalFields(
      new PIIDetector(),
      new Map([['Contact', { fields: [labelled] } as never]]),
    );
    const rules = engine.generateRules(engine.buildProfile('gdpr', detected));
    expect(rules.map((rule) => rule.method)).toEqual(['fake']);
    const [copied] = new SmartAnonymizer().anonymize([personOf('__s')], rules, 'Contact');
    expect(copied.Home__Street__s).toMatch(TOKEN);
  });
});
