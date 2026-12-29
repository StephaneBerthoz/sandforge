import { afterEach, describe, expect, it, vi } from 'vitest';
import { describeContacts } from './describedContacts.js';
import { MemoryRemovalOrg } from './memoryRemovalOrg.js';

describe('contacts described as an org describes them', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('says they may be read and deleted, and names the account they hang from', async () => {
    const org = new MemoryRemovalOrg();
    describeContacts(org);

    const described = (await org.describe('Contact')) as {
      queryable: boolean;
      deletable: boolean;
      fields: Array<{ name: string; type: string; referenceTo?: string[] }>;
    };

    expect(described).toMatchObject({ queryable: true, deletable: true });
    expect(described.fields).toContainEqual(
      expect.objectContaining({ name: 'AccountId', type: 'reference', referenceTo: ['Account'] }),
    );
  });
});
