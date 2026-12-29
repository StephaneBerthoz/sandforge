import { describe, it, expect, vi } from 'vitest';
import { rowsReadFrom } from './orgRows.js';

describe('rowsReadFrom', () => {
  it('reads every page of the statement, in order', async () => {
    const query = vi.fn(async () => ({
      records: [{ Id: 'a' }],
      done: false,
      totalSize: 2,
      nextRecordsUrl: '/next',
    }));
    const queryMore = vi.fn(async () => ({ records: [{ Id: 'b' }], done: true, totalSize: 2 }));
    const rows = rowsReadFrom({ query, queryMore } as unknown as Parameters<
      typeof rowsReadFrom
    >[0]);

    expect(await rows('SELECT Id FROM Contact')).toEqual([{ Id: 'a' }, { Id: 'b' }]);
    expect(query).toHaveBeenCalledWith('SELECT Id FROM Contact');
    expect(queryMore).toHaveBeenCalledWith('/next');
  });

  it('gives back what the org answers a statement it refuses', async () => {
    const refused = {
      query: async () => Promise.reject(new Error('INVALID_FIELD: IsPersonAccount')),
      queryMore: vi.fn(),
    } as unknown as Parameters<typeof rowsReadFrom>[0];

    await expect(rowsReadFrom(refused)('SELECT IsPersonAccount FROM Contact')).rejects.toThrow(
      'INVALID_FIELD: IsPersonAccount',
    );
  });
});
