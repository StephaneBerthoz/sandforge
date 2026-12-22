import { beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../../../logger.js';
import { fitToTheRecordsHeld, type UpsertedOverInput } from './UpsertedOver.js';

vi.mock('../../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

type Row = Record<string, unknown>;

const KEY = { name: 'Ext__c', type: 'string', updateable: true };
const NAME = { name: 'Name', type: 'string', updateable: true };
/** The master of a detail record, which only its insert names. */
const MASTER = { name: 'Site__c', type: 'reference', updateable: false };

/** Fit `rows` to a target that holds `held`, and the statements it was asked. */
async function fit(rows: Row[], held: Row[], more: Partial<UpsertedOverInput> = {}) {
  const asked: string[] = [];
  await fitToTheRecordsHeld({
    objectApiName: 'Lot__c',
    key: 'Ext__c',
    rows,
    fields: [KEY, NAME, MASTER],
    query: async (soql) => {
      asked.push(soql);
      return held;
    },
    ...more,
  });
  return { rows, asked };
}

beforeEach(() => vi.clearAllMocks());

describe('fitToTheRecordsHeld', () => {
  it('takes what only an insert sets out of the rows the target holds, and of no other', async () => {
    const { rows, asked } = await fit(
      [
        { Ext__c: 'L-1', Name: 'one', Site__c: 'a01T' },
        { Ext__c: "L'2", Name: 'two', Site__c: 'a01T' },
      ],
      [{ Id: 'a02T1', Ext__c: 'L-1' }],
    );

    expect(rows).toEqual([
      { Ext__c: 'L-1', Name: 'one' },
      { Ext__c: "L'2", Name: 'two', Site__c: 'a01T' },
    ]);
    expect(asked).toEqual(["SELECT Id, Ext__c FROM Lot__c WHERE Ext__c IN ('L-1', 'L\\'2')"]);
  });

  it('tells keys apart by letter case only where the target does', async () => {
    const row = () => [{ Ext__c: 'l-1', Site__c: 'a01T' }];
    const held = [{ Id: 'a02T1', Ext__c: 'L-1' }];

    expect((await fit(row(), held)).rows).toEqual([{ Ext__c: 'l-1' }]);
    const fields = [{ ...KEY, caseSensitive: true }, MASTER];
    expect((await fit(row(), held, { fields })).rows).toEqual(row());
  });

  it('asks a number key bare, however the source gave it', async () => {
    const fields = [{ ...KEY, type: 'double' }, MASTER];
    const { rows, asked } = await fit(
      [
        { Ext__c: 1001, Site__c: 'a01T' },
        { Ext__c: '1002.0', Site__c: 'a01T' },
      ],
      [
        { Id: 'a02T1', Ext__c: 1001 },
        { Id: 'a02T2', Ext__c: 1002 },
      ],
      { fields },
    );

    expect(asked).toEqual(['SELECT Id, Ext__c FROM Lot__c WHERE Ext__c IN (1001, 1002)']);
    expect(rows).toEqual([{ Ext__c: 1001 }, { Ext__c: '1002.0' }]);
  });

  it('never takes the key itself out, though only an insert set it', async () => {
    const fields = [{ ...KEY, updateable: false }, NAME];

    const { rows, asked } = await fit([{ Ext__c: 'L-1', Name: 'one' }], [], { fields });

    expect(rows).toEqual([{ Ext__c: 'L-1', Name: 'one' }]);
    expect(asked).toEqual([]);
  });

  it('asks nothing when the rows are inserted, or the target would not describe its fields', async () => {
    const row = () => [{ Ext__c: 'L-1', Site__c: 'a01T' }];

    for (const more of [{ key: undefined }, { fields: undefined }]) {
      const { rows, asked } = await fit(row(), [], more);
      expect(rows).toEqual(row());
      expect(asked).toEqual([]);
    }
  });

  it('leaves the rows as they are, and says so, when the target refuses the read', async () => {
    const { rows } = await fit([{ Ext__c: 'L-1', Site__c: 'a01T' }], [], {
      query: async () => {
        throw new Error('QUERY_TIMEOUT');
      },
    });

    expect(rows).toEqual([{ Ext__c: 'L-1', Site__c: 'a01T' }]);
    expect(vi.mocked(logger.warn).mock.calls).toEqual([
      [
        expect.stringMatching(
          /which records of Lot__c the target holds could not be read.*QUERY_TIMEOUT/,
        ),
      ],
    ]);
  });

  it('asks in several statements for more keys than one holds', async () => {
    const rows = Array.from({ length: 450 }, (_, i) => ({ Ext__c: `L-${i}`, Site__c: 'a01T' }));

    const { asked } = await fit(rows, []);

    expect(asked).toHaveLength(3);
  });
});
