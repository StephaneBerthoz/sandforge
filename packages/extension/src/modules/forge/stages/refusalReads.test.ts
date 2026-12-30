import { describe, it, expect, vi } from 'vitest';
import { refusalReadsIn, refusalReadsOf } from './refusalReads.js';

describe('refusalReadsOf', () => {
  it('asks the Tooling API, every page of the records and the describe of the connection', async () => {
    const field = { name: 'Email', calculated: false, filterable: true };
    const conn = {
      tooling: { query: vi.fn().mockResolvedValue({ records: [{ Id: '03d1' }] }) },
      query: vi.fn().mockResolvedValue({
        records: [{ Id: '003A' }],
        totalSize: 2,
        done: false,
        nextRecordsUrl: '/next',
      }),
      queryMore: vi.fn().mockResolvedValue({ records: [{ Id: '003B' }], totalSize: 2, done: true }),
      describe: vi.fn().mockResolvedValue({ fields: [field] }),
    };
    const reads = refusalReadsOf(conn as unknown as Parameters<typeof refusalReadsOf>[0]);

    expect(await reads.tooling?.('SELECT Id FROM ValidationRule')).toEqual([{ Id: '03d1' }]);
    expect(await reads.records?.('SELECT Id FROM Contact')).toEqual([
      { Id: '003A' },
      { Id: '003B' },
    ]);
    expect(await reads.describe?.('Contact')).toEqual([field]);
    expect(conn.describe).toHaveBeenCalledWith('Contact');
  });
});

describe('what a record type takes of the lists of an object', () => {
  const RETAIL = '012000000000101AAA';
  const MASTER = '012000000000000AAA';
  const type = (recordTypeId: string, more: object) => ({
    recordTypeId,
    active: true,
    available: true,
    defaultRecordTypeMapping: false,
    master: false,
    name: 'A type',
    ...more,
  });
  const ofTheUser = [
    type(MASTER, { master: true }),
    type(RETAIL, { defaultRecordTypeMapping: true }),
  ];

  it('is asked of the type a record names, or of the one the org gives a record that names none', async () => {
    const answer = { picklistFieldValues: { Kind__c: { values: [{ value: 'High' }] } } };
    const request = vi.fn(async (_url: string) => answer);
    const reads = (recordTypeInfos: object[]) =>
      refusalReadsOf({
        version: '66.0',
        request,
        describe: async () => ({ fields: [], recordTypeInfos }),
      } as unknown as Parameters<typeof refusalReadsOf>[0]);
    const { recordTypePicklists } = reads(ofTheUser);

    const takes = await recordTypePicklists?.('Account', MASTER);
    expect(takes?.get('Kind__c')?.values).toEqual(['High']);
    await recordTypePicklists?.('Account', undefined);
    await reads([type(MASTER, { master: true })]).recordTypePicklists?.('Account', undefined);

    expect(request.mock.calls.map(([url]) => url.split('/').at(-1))).toEqual([
      MASTER,
      RETAIL,
      MASTER,
    ]);
    await expect(reads([]).recordTypePicklists?.('Account', undefined)).rejects.toThrow(
      'names no record type',
    );
  });

  it("goes through the run's own reads in a clone, and is not asked where the run has none", async () => {
    const recordTypePicklists = vi.fn(async () => new Map());
    const describeObject = vi.fn(async () => ({ keyPrefix: '001', recordTypes: ofTheUser }));
    const reads = refusalReadsIn({ recordTypePicklists, describeObject } as never, 'tgt');

    await reads.recordTypePicklists?.('Account', undefined);
    await reads.recordTypePicklists?.('Account', MASTER);

    expect(recordTypePicklists.mock.calls).toEqual([
      ['tgt', 'Account', RETAIL],
      ['tgt', 'Account', MASTER],
    ]);
    expect(refusalReadsOf({ describe: vi.fn() } as never).recordTypePicklists).toBeUndefined();
  });
});

describe('refusalReadsIn', () => {
  it("asks the org named through the run's own functions", async () => {
    const deps = {
      queryTooling: vi.fn().mockResolvedValue([{ Id: '03d1' }]),
      queryRecords: vi.fn().mockResolvedValue([{ Id: '003A' }]),
      describeFields: vi.fn().mockResolvedValue([]),
    };
    const reads = refusalReadsIn(deps, 'tgt');
    await reads.tooling?.('SELECT Id FROM ValidationRule');
    await reads.records?.('SELECT Id FROM Contact');
    await reads.describe?.('Contact');

    expect(deps.queryTooling).toHaveBeenCalledWith('tgt', 'SELECT Id FROM ValidationRule');
    expect(deps.queryRecords).toHaveBeenCalledWith(
      'tgt',
      'SELECT Id FROM Contact',
      expect.any(Function),
    );
    expect(deps.describeFields).toHaveBeenCalledWith('tgt', 'Contact');
    expect(refusalReadsIn({}, 'tgt')).toEqual({});
  });

  it('rejects records cut short: a record not read is no proof there is none', async () => {
    const reads = refusalReadsIn(
      {
        queryRecords: async (_org, _soql, onTruncated) => {
          onTruncated?.();
          return [{ Id: '003A' }];
        },
      },
      'tgt',
    );

    await expect(reads.records?.('SELECT Id FROM Contact')).rejects.toThrow('cut short');
  });
});
