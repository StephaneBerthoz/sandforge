import { describe, expect, it } from 'vitest';

import { presentOf } from './usersPresence.js';

/** An org that holds `held` and records each statement it is asked. */
function orgHolding(held: readonly string[]) {
  const asked: string[] = [];
  return {
    asked,
    query: async (soql: string) => {
      asked.push(soql);
      const list = /IN \((.*)\)$/.exec(soql)?.[1] ?? '';
      return held.filter((id) => list.includes(`'${id}'`)).map((id) => ({ Id: id }));
    },
  };
}

describe('the records the org still holds', () => {
  it('reads them by id and names them by their first 15 characters', async () => {
    const org = orgHolding(['2LA000000000001AAA']);

    const there = await presentOf(org, 'PermissionSetLicenseAssign', [
      '2LA000000000001AAA',
      '2LA000000000002AAA',
    ]);

    expect([...there]).toEqual(['2LA000000000001']);
    expect(org.asked).toEqual([
      "SELECT Id FROM PermissionSetLicenseAssign WHERE Id IN ('2LA000000000001AAA', '2LA000000000002AAA')",
    ]);
  });

  it('reads 200 ids a statement, and nothing when given none', async () => {
    const ids = Array.from({ length: 201 }, (_, at) => `0Pa${String(at + 1).padStart(12, '0')}AAA`);
    const org = orgHolding([ids[0] ?? '', ids[200] ?? '']);

    const there = await presentOf(org, 'PermissionSetAssignment', ids);

    expect(org.asked).toHaveLength(2);
    expect(there.size).toBe(2);
    const none = orgHolding([]);
    expect((await presentOf(none, 'GroupMember', [])).size).toBe(0);
    expect(none.asked).toEqual([]);
  });

  it('lets a refused read through to its caller, which then takes nothing for gone', async () => {
    const org = {
      query: async () => {
        throw new Error('the read was refused');
      },
    };

    await expect(presentOf(org, 'GroupMember', ['011000000000001AAA'])).rejects.toThrow(
      'the read was refused',
    );
  });
});
