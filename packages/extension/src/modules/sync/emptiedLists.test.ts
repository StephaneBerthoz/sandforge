import { describe, expect, it, vi } from 'vitest';
import type { RecordTypePicklists } from '../../core/metadata/recordTypePicklists.js';
import type { PicklistChange } from '../forge/stages/RecordTypePicklists.js';
import { emptiedSince, RequiredLists } from '../forge/stages/requiredLists.js';
import { fillEmptiedLists, type EmptiedLists } from './emptiedLists.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const TYPE = { source: '012000000000001AAA', target: '012000000000002AAA' };
const COUNTRY = 'Home_Country__c';
const target = {
  requiredLists: new Map([
    [COUNTRY, { name: COUNTRY, picklistValues: ['France', 'Spain', 'Italy'] }],
  ]),
  fields: [{ name: 'RecordTypeId' }] as never,
};

describe('fillEmptiedLists', () => {
  /** What rows of `RecordTypeId` hold once their country was emptied, the target answering by type. */
  const countriesOf = async (
    types: Array<string | null>,
    over: Partial<EmptiedLists> = {},
  ): Promise<{
    countries: unknown[];
    asked: Array<string | undefined>;
    said: Array<PicklistChange | undefined>;
  }> => {
    const asked: Array<string | undefined> = [];
    const rows: Record<string, unknown>[] = types.map((RecordTypeId) => ({
      RecordTypeId,
      [COUNTRY]: 'France',
    }));
    const emptied = emptiedSince(rows, target.requiredLists.keys());
    for (const row of rows) row[COUNTRY] = null;
    const given = await fillEmptiedLists({
      objectApiName: 'Contact',
      rows,
      emptied,
      target,
      lists: new RequiredLists({
        recordTypePicklists: async (_object, id): Promise<RecordTypePicklists> => {
          asked.push(id);
          return new Map([
            [COUNTRY, { values: id === TYPE.target ? ['Italy'] : ['Spain'], defaultValue: null }],
          ]);
        },
      }),
      recordTypes: async () => ({
        mappings: [
          { sourceId: TYPE.source, targetId: TYPE.target, developerName: 'Retail' } as never,
        ],
      }),
      ...over,
    });
    return {
      countries: rows.map((row) => row[COUNTRY]),
      asked,
      said: rows.map((_row, index) => given.get(index)?.[0]),
    };
  };

  it('gives the first value the type of the target takes, and that of its default type to a row that names none', async () => {
    const said = (replacedBy: string, more: Partial<PicklistChange>) => ({
      field: COUNTRY,
      reason: 'anonymized',
      values: [],
      replacedBy,
      replacement: 'first',
      ...more,
    });
    expect(await countriesOf([TYPE.source, TYPE.source.slice(0, 15), null])).toEqual({
      countries: ['Italy', 'Italy', 'Spain'],
      asked: [TYPE.target, undefined],
      said: [
        said('Italy', { recordType: 'Retail' }),
        said('Italy', { recordType: 'Retail' }),
        said('Spain', { firstOf: 'record-type' }),
      ],
    });
  });

  it('gives one all the same when the record types were not read, which the write tells', async () => {
    const { countries } = await countriesOf([TYPE.source], {
      recordTypes: async () => {
        throw new Error('INSUFFICIENT_ACCESS');
      },
    });

    expect(countries).toEqual(['Spain']);
  });

  it('leaves the rows of a target that would not describe the object', async () => {
    expect(await countriesOf([TYPE.source], { target: null })).toEqual({
      countries: [null],
      asked: [],
      said: [undefined],
    });
  });
});
