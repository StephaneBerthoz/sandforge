import type { Connection } from 'jsforce';
import { describe, expect, it, vi } from 'vitest';
import { sourceFieldsOf } from './sourceFields.js';

/** An org whose describes list an address and a location beside their parts. */
function orgOver(describeOf: () => Promise<unknown>) {
  const sobject = vi.fn((_object: string) => ({ describe: describeOf }));
  return { sobject, conn: { sobject } as unknown as Pick<Connection, 'sobject'> };
}

const FIELDS = [
  { name: 'Id', type: 'id' },
  { name: 'BillingAddress', type: 'address' },
  { name: 'BillingCity', type: 'string' },
  { name: 'Spot__c', type: 'location' },
  { name: 'Spot__Latitude__s', type: 'double' },
];

describe('the fields the read of an object names', () => {
  it('are those its describe lists but the compounds, whose parts it names', async () => {
    const { conn } = orgOver(async () => ({ fields: FIELDS }));
    expect(await sourceFieldsOf(conn)('Account')).toEqual([
      'Id',
      'BillingCity',
      'Spot__Latitude__s',
    ]);
  });

  it('are asked once of each object, those asked at the same time together', async () => {
    const { conn, sobject } = orgOver(async () => ({ fields: FIELDS }));
    const fields = sourceFieldsOf(conn);
    await Promise.all([fields('Account'), fields('Account'), fields('Contact')]);
    await fields('Account');
    expect(sobject.mock.calls).toEqual([['Account'], ['Contact']]);
  });

  it('are asked again after a describe the org refused', async () => {
    let refused = true;
    const { conn } = orgOver(async () => {
      if (refused) throw new Error('REQUEST_LIMIT_EXCEEDED');
      return { fields: FIELDS };
    });
    const fields = sourceFieldsOf(conn);
    await expect(fields('Account')).rejects.toThrow('REQUEST_LIMIT_EXCEEDED');
    refused = false;
    expect(await fields('Account')).toContain('BillingCity');
  });
});
