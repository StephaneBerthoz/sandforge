import { describe, it, expect } from 'vitest';
import { PIIDetector, personalFieldsByApiName } from '../../core/precheck/PIIDetector.js';
import {
  DistinctPseudonyms,
  anonymizedRepeat,
  graphWithoutUpsertKeys,
  heldUnique,
  keyedFieldOf,
  keysAsReadOf,
  personalFieldsWithKeys,
  personalUpsertKeysOf,
  upsertKeysAsRead,
  upsertKeysAsReadLines,
  type KeyedField,
  type UpsertCandidate,
} from './uniquePersonalFields.js';
import type { BatchWriteResult } from './stages/BatchWriter.js';
import type { ForgeGraphNode } from '@sandforge/shared';

const detector = new PIIDetector();
const detect = (fields: ReadonlyArray<KeyedField>): string[] =>
  personalFieldsByApiName(detector, fields);

describe('personalFieldsWithKeys', () => {
  it('names a key the detector sets aside once told it is one, as discovery read it before', () => {
    const fields: KeyedField[] = [
      { name: 'Customer_SSN__c', type: 'string', unique: true },
      { name: 'NIR__c', type: 'string', externalId: true },
      { name: 'Contact_Prenom__c', type: 'string', externalId: true, unique: true },
      { name: 'Order_Key__c', type: 'string', externalId: true, unique: true },
      { name: 'Customer_SSN_Copy__c', type: 'string' },
    ];

    // Told of the keys, the detector leaves the first three out.
    expect(detect(fields)).toEqual(['Customer_SSN_Copy__c']);
    expect(personalFieldsWithKeys(detect, fields)).toEqual([
      'Customer_SSN__c',
      'NIR__c',
      'Contact_Prenom__c',
      'Customer_SSN_Copy__c',
    ]);
  });

  it('tells the detector which fields are keys, and asks it once when none is', () => {
    const told: Array<ReadonlyArray<KeyedField>> = [];
    const spy = (fields: ReadonlyArray<KeyedField>): string[] => {
      told.push(fields);
      return [];
    };

    personalFieldsWithKeys(spy, [{ name: 'Name', type: 'string' }]);
    expect(told).toHaveLength(1);

    told.length = 0;
    personalFieldsWithKeys(spy, [
      { name: 'Name', type: 'string' },
      { name: 'Key__c', type: 'string', externalId: true },
    ]);
    expect(told).toEqual([
      [
        { name: 'Name', type: 'string' },
        { name: 'Key__c', type: 'string', externalId: true },
      ],
      [{ name: 'Key__c', type: 'string' }],
    ]);
  });
});

describe('upsertKeysAsRead', () => {
  const fields = [
    { name: 'Customer_SSN__c', externalId: true, createable: true },
    { name: 'Legacy_Key__c', externalId: true, createable: false },
    { name: 'Renamed_Key__c', externalId: true, createable: true },
    { name: 'LastName', createable: true },
  ];

  it('keeps as read the personal External IDs the writer may upsert by, and only those', () => {
    expect(
      upsertKeysAsRead(['Customer_SSN__c', 'Legacy_Key__c', 'Renamed_Key__c', 'LastName'], fields, {
        Renamed_Key__c: 'Other_Key__c',
      }),
    ).toEqual(['Customer_SSN__c']);
  });

  it('names them per object before the run, and leaves them out of what it anonymizes', async () => {
    const graph = {
      nodes: [
        {
          objectApiName: 'Contact',
          included: true,
          anonymizeFields: ['Customer_SSN__c', 'LastName'],
        },
        { objectApiName: 'Account', included: true, anonymizeFields: ['Name'] },
        // Left out of the run, or its describe refused: no key named.
        { objectApiName: 'Lead', included: false, anonymizeFields: ['Customer_SSN__c'] },
        { objectApiName: 'Case', included: true, anonymizeFields: ['Customer_SSN__c'] },
      ] as ForgeGraphNode[],
    };
    const described: Record<string, readonly UpsertCandidate[]> = {
      Contact: fields,
      Account: [{ name: 'Name' }],
      Lead: fields,
    };
    const keys = await personalUpsertKeysOf(graph, async (object) => {
      const known = described[object];
      if (!known) throw new Error('NOT_FOUND');
      return known;
    });

    expect(keys).toEqual([{ objectApiName: 'Contact', field: 'Customer_SSN__c' }]);
    expect(keysAsReadOf(keys)).toEqual({ Contact: ['Customer_SSN__c'] });
    // A field --map renames is no key.
    expect(
      await personalUpsertKeysOf(graph, async () => fields, {
        Contact: { Customer_SSN__c: 'SSN__c' },
      }),
    ).toEqual([{ objectApiName: 'Case', field: 'Customer_SSN__c' }]);
    const stripped = graphWithoutUpsertKeys(graph, keys);
    expect(stripped.nodes.map((n) => n.anonymizeFields)).toEqual([
      ['LastName'],
      ['Name'],
      ['Customer_SSN__c'],
      ['Customer_SSN__c'],
    ]);
    // A node with no key is handed back as it came, and the graph with no key too.
    expect(stripped.nodes[1]).toBe(graph.nodes[1]);
    expect(graphWithoutUpsertKeys(graph, [])).toBe(graph);
    expect(upsertKeysAsReadLines(keys, 'target-org')).toEqual([
      'anonymize: Contact.Customer_SSN__c: personal, written as read: --upsert matches the ' +
        'records of target-org on it, and it would match nothing anonymized',
    ]);
    expect(upsertKeysAsReadLines([], 'target-org')).toEqual([]);
  });
});

describe('DistinctPseudonyms', () => {
  it('gives distinct values distinct pseudonyms, the same value the same one, none the value read', () => {
    const pseudonyms = new DistinctPseudonyms('run-key');
    const values = Array.from({ length: 500 }, (_, i) => `123-45-${String(i).padStart(4, '0')}`);

    const given = values.map((v) => pseudonyms.of('Contact', 'Customer_SSN__c', v, 11));

    expect(new Set(given).size).toBe(values.length);
    expect(given.every((p) => p !== null && /^[a-z0-9]{11}$/.test(p))).toBe(true);
    expect(given.some((p, i) => p === values[i])).toBe(false);
    expect(pseudonyms.of('Contact', 'Customer_SSN__c', values[7], 11)).toBe(given[7]);
  });

  it('draws again a pseudonym another value of the field took, until the field is full', () => {
    // One character of 36: twenty values meet one another's first draws, and
    // each is drawn again until it has one of its own.
    const twenty = new DistinctPseudonyms('run-key');
    const given = Array.from({ length: 20 }, (_, i) =>
      twenty.of('Contact', 'Code__c', `value-${i}`, 1),
    );
    expect(new Set(given).size).toBe(20);
    expect(given.every((p) => p !== null)).toBe(true);

    // A hundred values cannot have one each: those left without are emptied,
    // never given another's.
    const hundred = new DistinctPseudonyms('run-key');
    const crowded = Array.from({ length: 100 }, (_, i) =>
      hundred.of('Contact', 'Code__c', `value-${i}`, 1),
    );
    const written = crowded.filter((p) => p !== null);
    expect(new Set(written).size).toBe(written.length);
    expect(written.length).toBeLessThanOrEqual(36);
    expect(crowded.filter((p) => p === null).length).toBe(100 - written.length);
  });

  it('keys the pseudonyms with the run, and lowers the case: no target tells two of them apart by it', () => {
    const one = new DistinctPseudonyms('run-1').of('Contact', 'Customer_SSN__c', 'A-1');
    const two = new DistinctPseudonyms('run-2').of('Contact', 'Customer_SSN__c', 'A-1');

    expect(one).not.toBe(two);
    expect(one).toMatch(/^[a-z0-9]{20}$/);
  });

  it('writes an address under .invalid in an email field, within its length', () => {
    const pseudonyms = new DistinctPseudonyms('run-key');

    expect(pseudonyms.of('Contact', 'Login__c', 'a@b.com', 30, 'email')).toMatch(
      /^[a-z0-9]{14}@example\.invalid$/,
    );
    // No room for a local part before the domain: left empty.
    expect(pseudonyms.of('Contact', 'Login__c', 'c@d.com', 16, 'email')).toBeNull();
  });
});

describe('keyedFieldOf', () => {
  it('tells the detector a field by its name and type, and whether it is a key', () => {
    expect(keyedFieldOf({ name: 'A__c', type: 'string', externalId: true, unique: true })).toEqual({
      name: 'A__c',
      type: 'string',
      externalId: true,
      unique: true,
    });
    expect(keyedFieldOf({ name: 'B__c', externalId: false })).toEqual({ name: 'B__c', type: '' });
  });
});

describe('heldUnique', () => {
  it('says unique a field the source or the target, under its written name, holds so', () => {
    expect(heldUnique({ unique: true }, 'A__c')).toEqual({ unique: true });
    expect(heldUnique({}, 'B__c', [{ name: 'B__c', unique: true }])).toEqual({ unique: true });
    expect(heldUnique({}, 'B__c', [{ name: 'A__c', unique: true }])).toEqual({});
    expect(heldUnique(undefined, 'C__c')).toEqual({});
  });
});

describe('anonymizedRepeat', () => {
  const tally = (): Pick<BatchWriteResult, 'failureCount' | 'errorSamples'> => ({
    failureCount: 0,
    errorSamples: [],
  });

  it('counts refused a row whose anonymized unique value repeats another, and says so', () => {
    const counted = tally();
    const repeats = anonymizedRepeat(new Set(['Customer_SSN__c']), {
      objectApiName: 'Contact',
      tally: counted,
      summarize: () => 'Contact',
    });
    const read = { cleaned: { Customer_SSN__c: '123-45-0002' } };

    expect(repeats.refused({ Customer_SSN__c: '[REDACTED]' }, read, 'Customer_SSN__c')).toBe(true);
    expect(counted.failureCount).toBe(1);
    expect(counted.errorSamples[0]?.messages[0]).toMatch(/^DUPLICATE_VALUE: /);
    const told: unknown[] = [];
    repeats.say((event) => told.push(event));
    expect(told).toEqual([
      {
        objectName: 'Contact',
        status: 'running',
        progress: 0,
        message:
          '[dry-run] Contact: 1 would be refused, the value the anonymization wrote in ' +
          "Customer_SSN__c repeating another row's, which the target holds unique: none is " +
          'linked to the record of the row it repeats, another person',
      },
    ]);
  });

  it('leaves a value as read, a field not anonymized, and no field to the link the target makes', () => {
    const counted = tally();
    const repeats = anonymizedRepeat(new Set(['Customer_SSN__c']), {
      objectApiName: 'Contact',
      rename: { Customer_SSN__c: 'SSN__c' },
      tally: counted,
      summarize: () => '',
    });
    const read = { cleaned: { SSN__c: 'same', Name: 'x' } };

    expect(repeats.refused({ SSN__c: 'same' }, read, 'SSN__c')).toBe(false);
    expect(repeats.refused({ Name: 'y' }, read, 'Name')).toBe(false);
    expect(repeats.refused({ SSN__c: 'other' }, read, undefined)).toBe(false);
    expect(repeats.refused({ SSN__c: 'other' }, read, 'SSN__c')).toBe(true);
    expect(counted.failureCount).toBe(1);
    const told: unknown[] = [];
    anonymizedRepeat(undefined, { objectApiName: 'X', tally: tally(), summarize: () => '' }).say(
      (event) => told.push(event),
    );
    expect(told).toEqual([]);
  });
});
