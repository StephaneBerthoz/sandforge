import { describe, expect, it, vi } from 'vitest';
import type { FieldMapping, SyncDeltaOutcome, SyncFieldsSince } from '@sandforge/shared';

import { fieldsSent, fieldsSinceSaid, fieldsSinceWhole, type SourceField } from './fieldsSince.js';

const SINCE = '2026-10-13T08:55:00Z';
const PLAIN = { fieldMappings: [] as FieldMapping[], excludedFields: [] as string[] };
const named = (...names: string[]): SourceField[] => names.map((name) => ({ name }));

describe('fieldsSent', () => {
  it('names the fields both orgs give the user, under the name the target writes them', () => {
    const object = {
      fieldMappings: [
        { sourceField: 'Region__c', targetField: 'Area__c', type: 'rename' },
      ] as FieldMapping[],
      excludedFields: ['Fax'],
    };
    const source = named('Name', 'Fax', 'Region__c', 'Secret__c', 'OnlyThere__c');
    const writable = ['Name', 'Fax', 'Area__c', 'Region__c', 'Secret__c', 'OnlyHere__c'];

    expect(fieldsSent(object, source, writable, ['Secret__c'])).toEqual(['Area__c', 'Name']);
  });
});

describe('fieldsSinceWhole', () => {
  it('counts what the read passes over, within the filter, under the fields the values come from', async () => {
    const object = {
      ...PLAIN,
      where: "Type = 'A' OR Type = 'B'",
      fieldMappings: [
        { sourceField: 'Region__c', targetField: 'Area__c', type: 'rename' },
      ] as FieldMapping[],
    };
    const source: SourceField[] = [
      { name: 'Region__c', type: 'string' },
      { name: 'Vip__c', type: 'boolean' },
    ];
    const count = vi.fn(async () => 4);

    const said = await fieldsSinceWhole(
      object,
      ['Name'],
      ['Area__c', 'Name', 'Vip__c'],
      source,
      SINCE,
      count,
    );

    expect(count).toHaveBeenCalledWith(
      `SystemModstamp <= ${SINCE} AND (Type = 'A' OR Type = 'B') AND ` +
        '(Region__c != null OR Vip__c = true)',
    );
    expect(said).toEqual({ fields: ['Area__c', 'Vip__c'], records: 4 });
  });

  it('asks nothing when no field came, whatever the case it was kept in', async () => {
    const count = vi.fn(async () => 4);

    expect(
      await fieldsSinceWhole(PLAIN, ['name'], ['Name'], named('Name'), SINCE, count),
    ).toBeUndefined();
    expect(count).not.toHaveBeenCalled();
  });

  it('names a field the source cannot count alone when no record holds a value in the others', async () => {
    const source: SourceField[] = [
      { name: 'Notes__c', filterable: false },
      { name: 'Type', filterable: true },
    ];

    expect(
      await fieldsSinceWhole(PLAIN, [], ['Notes__c', 'Type'], source, SINCE, async () => 0),
    ).toEqual({ fields: ['Notes__c'] });
    expect(
      await fieldsSinceWhole(PLAIN, [], ['Notes__c', 'Type'], source, SINCE, async () => 2),
    ).toEqual({ fields: ['Type', 'Notes__c'] });
  });

  it('names them without a number when the count fails', async () => {
    const failing = async (): Promise<number> => {
      throw new Error('QUERY_TIMEOUT');
    };

    expect(await fieldsSinceWhole(PLAIN, [], ['Type'], named('Type'), SINCE, failing)).toEqual({
      fields: ['Type'],
    });
  });
});

describe('fieldsSinceSaid', () => {
  const delta = (fieldsSince?: SyncFieldsSince): SyncDeltaOutcome => ({
    read: 'delta',
    changed: 0,
    deletionsChecked: false,
    deleted: 0,
    deleteFailed: 0,
    ...(fieldsSince ? { fieldsSince } : {}),
  });

  it('says of each object its fields, how many records hold one, and what writes them', () => {
    expect(
      fieldsSinceSaid([
        { objectApiName: 'Account', delta: delta({ fields: ['Region__c', 'Vip__c'], records: 2 }) },
        { objectApiName: 'Case', delta: delta({ fields: ['Notes__c'] }) },
        { objectApiName: 'Contact', delta: delta() },
        { objectApiName: 'Lead' },
      ]),
    ).toEqual([
      'the run writes Region__c, Vip__c of Account, which it did not when it last read that ' +
        'object in full: 2 records not changed since hold a value there that no delta run writes: ' +
        'have it written by a full run, "Run full next time" beside the configuration, or its ' +
        'mode set to full',
      'the run writes Notes__c of Case, which it did not when it last read that object in full: ' +
        'records not changed since may hold a value there that no delta run writes: have it ' +
        'written by a full run, "Run full next time" beside the configuration, or its mode set ' +
        'to full',
    ]);
  });
});
