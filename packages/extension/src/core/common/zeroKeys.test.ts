import { describe, it, expect, vi } from 'vitest';
import { Connection } from 'jsforce';
import { withZeroKeysTaken } from './zeroKeys.js';

/** What a connection of the library sends for an upsert of `rows` by Rank__c. */
async function sentBy(rows: Record<string, unknown>[]): Promise<unknown> {
  const connection = new Connection({ instanceUrl: 'https://example.com', accessToken: 'token' });
  const request = vi.spyOn(connection, 'request').mockResolvedValue([] as never);
  await connection.sobject('Contact').upsert(rows, 'Rank__c');
  const { body } = request.mock.calls[0]?.[0] as { body: string };
  return (JSON.parse(body) as { records: unknown }).records;
}

describe('withZeroKeysTaken', () => {
  const rows = [
    { LastName: 'Doe', Rank__c: 0 },
    { LastName: 'Roe', Rank__c: 1 },
  ];

  it('gets a key equal to 0 past the library, which refuses the whole call over it, and sends it as 0', async () => {
    await expect(sentBy(rows)).rejects.toThrow('External ID is not found in record.');

    expect(await sentBy(withZeroKeysTaken(rows, 'Rank__c'))).toEqual([
      expect.objectContaining({ LastName: 'Doe', Rank__c: 0 }),
      expect.objectContaining({ LastName: 'Roe', Rank__c: 1 }),
    ]);
  });

  it('leaves the rows it was given as they are, and an empty key as one the call is refused for', async () => {
    withZeroKeysTaken(rows, 'Rank__c');
    expect(rows[0]?.Rank__c).toBe(0);

    const others = [{ Rank__c: 1 }, { Rank__c: '' }];
    expect(withZeroKeysTaken(others, 'Rank__c')).toBe(others);
    await expect(sentBy(others)).rejects.toThrow('External ID is not found in record.');
  });
});
