import { describe, expect, it } from 'vitest';

import { contactId, writtenOverOrgs } from './writtenOverOrgs.js';

type Asked = Record<string, (...args: unknown[]) => Promise<Record<string, unknown>>>;

describe('writtenOverOrgs', () => {
  it('holds the same contacts in both orgs, and keeps a post and a line of what a REST update changes', async () => {
    const { source, target, held, followed, lines } = writtenOverOrgs(2);
    const read = await (source as Asked).query('SELECT Id FROM Contact');
    expect(read).toMatchObject({ totalSize: 2, records: [{ Id: contactId(1) }, {}] });

    const contact = (target.sobject as (name: string) => Asked)('Contact');
    await contact.update([{ Id: contactId(1), LastName: 'Lee' }]);
    await contact.upsert([
      { Key__c: 'K-2', LastName: 'Kay' },
      { Key__c: 'K-9', LastName: 'New' },
    ]);
    expect(held.get(contactId(2))).toMatchObject({ LastName: 'Kay' });
    expect(followed.posts.map(({ ParentId }) => ParentId)).toEqual([contactId(1), contactId(2)]);
    expect(lines.slice(0, 2)).toEqual([contactId(1), contactId(2)]);
    expect(
      await (target as Asked).query(
        `SELECT COUNT() FROM ContactHistory WHERE ContactId IN ('${contactId(1)}')`,
      ),
    ).toMatchObject({ totalSize: 1 });
  });
});
