import { describe, expect, it } from 'vitest';

import { encryptedNotKept } from './encryptedMasked.js';

describe('encryptedMasked', () => {
  const FIELDS: Record<string, Array<{ name: string; type: string }>> = {
    Contact: [
      { name: 'SSN__c', type: 'encryptedstring' },
      { name: 'Card__c', type: 'encryptedstring' },
      { name: 'Email', type: 'email' },
    ],
    Lead: [{ name: 'SSN__c', type: 'string' }],
  };
  const describeOf = async (
    objectApiName: string,
  ): Promise<{ fields: Array<{ name: string; type: string }> }> => ({
    fields: FIELDS[objectApiName] ?? [],
  });
  const user = (viewsEncrypted: boolean) => async (): Promise<Array<Record<string, unknown>>> => [
    { PermissionsViewEncryptedData: viewsEncrypted },
  ];

  it('names the masked fields the user reads masked, whatever the case of the rule, each once', async () => {
    const said = await encryptedNotKept(
      user(false),
      describeOf,
      [
        { objectApiName: 'Contact', fields: ['ssn__c', 'SSN__c', 'Email'] },
        { objectApiName: 'Lead', fields: ['SSN__c'] },
      ],
      true,
    );
    // The page reads the fields to say why in its own words, slices not among the ways.
    expect(said?.fields).toEqual(['Contact.SSN__c']);
    expect(said?.message).toContain('reads Contact.SSN__c masked,');
  });

  it('says nothing when the rules leave the encrypted fields alone', async () => {
    await expect(
      encryptedNotKept(
        user(false),
        describeOf,
        [{ objectApiName: 'Contact', fields: ['Email', '*'] }],
        true,
      ),
    ).resolves.toBeUndefined();
  });

  it('says nothing of a user who views encrypted data', async () => {
    await expect(
      encryptedNotKept(
        user(true),
        describeOf,
        [{ objectApiName: 'Contact', fields: ['SSN__c'] }],
        true,
      ),
    ).resolves.toBeUndefined();
  });

  it('gives the two ways on, in the words of where it was asked', async () => {
    const masked = [{ objectApiName: 'Contact', fields: ['SSN__c'] }];
    const page = (await encryptedNotKept(user(false), describeOf, masked, true))?.message;
    expect(page).toContain('Give that user View Encrypted Data');
    expect(page).toContain('apply the template with “Keep the values first” unticked');
    const elsewhere = (await encryptedNotKept(user(false), describeOf, masked, false))?.message;
    expect(elsewhere).toContain(
      'apply the template from the DataOps panel with “Keep the values first” unticked',
    );
  });

  it('says of a permission the org would not say that it was not read, never that the user lacks it', async () => {
    const down = async (): Promise<Array<Record<string, unknown>>> => {
      throw new Error('ECONNRESET');
    };
    const said = await encryptedNotKept(
      down,
      describeOf,
      [{ objectApiName: 'Contact', fields: ['SSN__c'] }],
      true,
    );
    expect(said).toMatchObject({ fields: ['Contact.SSN__c'], unread: 'ECONNRESET' });
    expect(said?.message).toContain(
      'could not read whether the user it connects as sees Contact.SSN__c in clear (ECONNRESET)',
    );
    expect(said?.message).toContain('Run it again once the org answers');
    expect(said?.message).not.toContain('View Encrypted Data permission');
    expect(said?.message).toContain('with “Keep the values first” unticked');
    // Read and answered, it says nothing of an answer missing.
    const lacking = await encryptedNotKept(
      user(false),
      describeOf,
      [{ objectApiName: 'Contact', fields: ['SSN__c'] }],
      true,
    );
    expect(lacking).not.toHaveProperty('unread');
  });
});
