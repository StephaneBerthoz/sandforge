import { describe, expect, it } from 'vitest';
import { RuledContactsOrg } from './ruledContactsOrg.js';

describe('an org whose rule refuses each contact with an email address', () => {
  it('refuses one on no field, takes it without the address, and says of the rule only what its metadata holds', async () => {
    const org = new RuledContactsOrg();
    const { sobject, query, tooling } = org.connection;

    const [refused] = (await sobject('Contact').create([
      { LastName: 'Doe', Email: 'jane@acme.com.invalid' },
    ])) as Array<{ errors: Array<{ fields: string[] }> }>;
    expect(refused).toMatchObject({ success: false, errors: [{ fields: [] }] });
    expect(await sobject('Contact').create([{ LastName: 'Doe' }])).toMatchObject([
      { success: true, created: true },
    ]);

    expect(org.sent).toHaveLength(2);
    expect((await query('SELECT Id, LastName FROM Contact')).records).toMatchObject([
      { LastName: 'Doe' },
    ]);
    const { records } = await tooling.query(
      'SELECT Id, ValidationName, NamespacePrefix, ErrorDisplayField, ErrorMessage, ' +
        "EntityDefinition.QualifiedApiName FROM ValidationRule WHERE Active = true AND EntityDefinition.QualifiedApiName IN ('Contact')",
    );
    expect(records).toMatchObject([{ ValidationName: 'No_Address', ErrorDisplayField: null }]);
  });

  it('writes over the contact an upsert matches by its key, unless it brings an address', async () => {
    const org = new RuledContactsOrg([
      { Id: '003000000000001AAA', Key__c: 'K-1', LastName: 'Doe' },
    ]);
    const contacts = org.connection.sobject('Contact');

    expect(
      await contacts.upsert(
        [
          { Key__c: 'K-1', LastName: 'Roe' },
          { Key__c: 'K-1', LastName: 'Poe', Email: 'jane@acme.com.test' },
        ],
        'Key__c',
      ),
    ).toMatchObject([{ success: true, created: false }, { success: false }]);
    expect(org.contacts).toEqual([{ Id: '003000000000001AAA', Key__c: 'K-1', LastName: 'Roe' }]);
  });
});
