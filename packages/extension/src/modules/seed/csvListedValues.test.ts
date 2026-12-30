import { describe, expect, it, vi } from 'vitest';
import { describedOnce, readCsvListedValues } from './csvListedValues.js';

const listOf = (...values: string[]) => values.map((value) => ({ value, active: true }));

const DESCRIBED = {
  fields: [
    {
      name: 'Region__c',
      type: 'picklist',
      createable: true,
      restrictedPicklist: true,
      picklistValues: [...listOf('East', 'West'), { value: 'North', active: false }],
    },
    {
      name: 'Zones__c',
      type: 'multipicklist',
      createable: true,
      restrictedPicklist: true,
      picklistValues: listOf('East', 'West'),
    },
    {
      name: 'LeadSource',
      type: 'picklist',
      createable: true,
      restrictedPicklist: false,
      picklistValues: listOf('Web'),
    },
    { name: 'Description', type: 'textarea', createable: true },
  ],
};

const columns = (...fields: [string, string][]) =>
  fields.map(([sfFieldApiName, sfFieldType]) => ({ sfFieldApiName, sfFieldType }));

const PICKLISTS = columns(
  ['Region__c', 'picklist'],
  ['Zones__c', 'multipicklist'],
  ['LeadSource', 'picklist'],
  ['Description', 'textarea'],
);

describe('readCsvListedValues', () => {
  it('writes the values of a restricted picklist as its list spells them, each one of a multi-select', async () => {
    const spell = await readCsvListedValues({
      columnMappings: PICKLISTS,
      describe: async () => DESCRIBED,
    });
    const rows = [
      { Region__c: 'east', Zones__c: 'WEST;East', LeadSource: 'web', Description: 'east' },
      { Region__c: 'north', Zones__c: 'west;Coast', LeadSource: null },
    ];
    spell(rows);
    expect(rows).toEqual([
      { Region__c: 'East', Zones__c: 'West;East', LeadSource: 'web', Description: 'east' },
      { Region__c: 'north', Zones__c: 'West;Coast', LeadSource: null },
    ]);
  });

  it('leaves the field an upsert matches on as the file holds it', async () => {
    const spell = await readCsvListedValues({
      columnMappings: PICKLISTS,
      describe: async () => DESCRIBED,
      matchField: 'Region__c',
    });
    const rows = [{ Region__c: 'east', Zones__c: 'west' }];
    spell(rows);
    expect(rows).toEqual([{ Region__c: 'east', Zones__c: 'West' }]);
  });

  it('reads nothing of the target when no column goes to a picklist', async () => {
    const described = describedOnce(vi.fn(async () => DESCRIBED));
    const spell = await readCsvListedValues({
      columnMappings: columns(['Name', 'string'], ['', 'picklist']),
      describe: described.read,
    });
    const rows = [{ Name: 'east' }];
    spell(rows);
    expect(rows).toEqual([{ Name: 'east' }]);
    expect(described.sent()).toBe(0);
  });

  it('sends the values of the file, and says so in the log, when the lists cannot be read', async () => {
    const log = vi.fn();
    const spell = await readCsvListedValues({
      columnMappings: PICKLISTS,
      describe: () => Promise.reject(new Error('socket hang up')),
      log,
    });
    const rows = [{ Region__c: 'east' }];
    spell(rows);
    expect(rows).toEqual([{ Region__c: 'east' }]);
    expect(log).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('socket hang up'));
  });
});

describe('describedOnce', () => {
  it('asks the org once, however many need it, and counts the request', async () => {
    const describeObject = vi.fn(async () => DESCRIBED);
    const described = describedOnce(describeObject);
    expect(described.sent()).toBe(0);
    await Promise.all([described.read(), described.read()]);
    expect(describeObject).toHaveBeenCalledOnce();
    expect(described.sent()).toBe(1);
  });
});
