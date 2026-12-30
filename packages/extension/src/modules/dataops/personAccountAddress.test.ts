import { describe, expect, it } from 'vitest';

import { PIIDetector, personalFieldsByApiName } from '../../core/precheck/PIIDetector.js';
import { detectPersonalFields } from '../autopilot/personalFields.js';
import { ForgeAnonymizer } from '../forge/ForgeAnonymizer.js';
import { writtenMethodOf } from '../forge/personalFieldFacts.js';
import { draftRules } from '../frozendataset/rulesDraft.js';
import { syncTreatmentOf } from '../sync/syncAnonymization.js';
import type { DescribedField } from './DataQualityScanner.js';
import {
  everyPersonalField,
  everythingEmpties,
  everythingKindOf,
  READ_ALONE,
} from './everyPersonalField.js';
import { suggestMaskingRule } from './maskingSuggestion.js';

/**
 * A custom address of a contact, on the account of a person: `Home__c` has its
 * parts there under `__ps`, `Home__Street__ps`, and a text of one's own under
 * `__pc`. Read on a sandbox with person accounts: a masking of everything left
 * the street, the town, the state, the country, the postal code and the
 * coordinates in clear, and its verification said no value was left.
 */

/** Each field of a contact's own address, the name its person account has it under, and its type. */
const ADDRESS: ReadonlyArray<readonly [contact: string, account: string, type: string]> = [
  ['Home__Street__s', 'Home__Street__ps', 'textarea'],
  ['Home__City__s', 'Home__City__ps', 'string'],
  ['Home__PostalCode__s', 'Home__PostalCode__ps', 'string'],
  ['Home__State__s', 'Home__State__ps', 'string'],
  ['Home__StateCode__s', 'Home__StateCode__ps', 'picklist'],
  ['Home__Country__s', 'Home__Country__ps', 'string'],
  ['Home__CountryCode__s', 'Home__CountryCode__ps', 'picklist'],
  ['Home__Latitude__s', 'Home__Latitude__ps', 'double'],
  ['Home__Longitude__s', 'Home__Longitude__ps', 'double'],
  ['ns__Site__Latitude__s', 'ns__Site__Latitude__ps', 'double'],
  ['Home_City__c', 'Home_City__pc', 'string'],
  ['Ville__c', 'Ville__pc', 'string'],
  // A list or a number, told by the last word of its name.
  ['Home_Country__c', 'Home_Country__pc', 'picklist'],
  ['Geo_Latitude__c', 'Geo_Latitude__pc', 'double'],
];

/** Fields of a person account whose names only end or read like a part of an address. */
const LOOK_ALIKES: ReadonlyArray<readonly [name: string, type: string]> = [
  ['Home__GeocodeAccuracy__ps', 'picklist'],
  ['Home__pc', 'address'],
  ['Real_Estate__pc', 'string'],
  ['Capacity__pc', 'string'],
  ['Address_Type__pc', 'picklist'],
  ['Delivery_State__pc', 'picklist'],
  ['Electricity__pc', 'string'],
  ['Statement__pc', 'string'],
  ['Latitude_Tested__pc', 'string'],
  ['Timestamps', 'string'],
  ['Site__Status__ps', 'picklist'],
];

const field = (name: string, type: string): DescribedField => ({
  name,
  label: name,
  type,
  createable: true,
  updateable: true,
  nillable: true,
});

describe("a person account's custom address, in the mode everything", () => {
  it.each(ADDRESS)('reads %s and %s as one part of an address', (contact, account, type) => {
    expect(everythingKindOf('Contact', field(contact, type), READ_ALONE)).toBe('address');
    expect(everythingKindOf('Account', field(account, type), READ_ALONE)).toBe('address');
    expect(everythingEmpties('address', account)).toBe(everythingEmpties('address', contact));
  });

  it('leaves the fields whose names only end the same way', () => {
    const detector = new PIIDetector();
    for (const [name, type] of LOOK_ALIKES) {
      expect(everythingKindOf('Account', field(name, type), READ_ALONE), name).toBeUndefined();
      expect(personalFieldsByApiName(detector, [{ name, type }]), name).toEqual([]);
    }
  });

  it.each(ADDRESS)('writes %s and %s alike in every module', (contact, account, type) => {
    const masked = (object: string, name: string) =>
      suggestMaskingRule(everyPersonalField(object, [field(name, type)], [])[0]!);
    expect(masked('Account', account), 'DataOps').toEqual(masked('Contact', contact));

    expect(syncTreatmentOf('Account', { name: account, type }), 'Sync').toEqual(
      syncTreatmentOf('Contact', { name: contact, type }),
    );

    const forge = new ForgeAnonymizer();
    const cloned = (objectApiName: string, name: string) => ({
      category: forge.categoryOf(objectApiName, { name, type }, true),
      said: writtenMethodOf(forge, { objectApiName }, name, true, {}).method,
    });
    expect(cloned('Account', account), 'Forge').toEqual(cloned('Contact', contact));

    const drafted = (objectApiName: string, name: string) =>
      draftRules(
        [{ objectApiName, fields: [{ name, type, label: name }], classified: new Map() }],
        new PIIDetector(),
      ).rules.get(`${objectApiName}.${name}`);
    expect(drafted('Account', account), 'Frozen').toEqual(drafted('Contact', contact));
    expect(drafted('Account', account)).toMatchObject({ basis: 'address' });
    expect(drafted('Account', account), 'a keep proposed').not.toHaveProperty('proposed');

    const planned = (objectApiName: string, name: string) =>
      detectPersonalFields(
        new PIIDetector(),
        new Map([[objectApiName, { fields: [field(name, type)] } as never]]),
        undefined,
        true,
      ).map((found) => found.suggestedMethod);
    expect(planned('Account', account), 'Autopilot').toEqual(planned('Contact', contact));
    expect(planned('Account', account)).toHaveLength(1);
  });

  it('empties its codes and generalizes its coordinates and its postal code in a Sync', () => {
    const treated = (name: string, type: string) => syncTreatmentOf('Account', { name, type });
    expect(treated('Home__Latitude__ps', 'double')).toEqual({ generator: 'geoRound1' });
    expect(treated('Home__PostalCode__ps', 'string')).toEqual({
      generator: 'postalCodeGeneralize',
    });
    expect(treated('Home__StateCode__ps', 'picklist')).toBe('empty');
    expect(treated('Home__CountryCode__ps', 'picklist')).toBe('empty');
  });
});
