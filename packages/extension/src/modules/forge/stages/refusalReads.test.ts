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
