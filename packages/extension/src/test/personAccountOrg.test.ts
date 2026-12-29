import { describe, expect, it } from 'vitest';
import {
  NOT_A_PERSON_ACCOUNT,
  PERSON_CONTACT_STAYS,
  PersonAccountOrg,
} from './personAccountOrg.js';

const ADA = { LastName: 'Lovelace', FirstName: 'Ada', PersonEmail: 'ada@example.com' };

describe('PersonAccountOrg', () => {
  it('writes the contact of an account taken with a last name, and none with a company', async () => {
    const org = new PersonAccountOrg();

    const [ada, acme] = await org.insert('Account', [
      { ...ADA, Level__pc: 'Gold' },
      { Name: 'Acme' },
    ]);

    const person = org.one('Account', 'LastName', 'Lovelace');
    expect(ada).toMatchObject({ id: person.Id, success: true });
    expect(person.IsPersonAccount).toBe(true);
    expect(org.all('Contact')).toEqual([
      expect.objectContaining({
        Id: person.PersonContactId,
        AccountId: person.Id,
        LastName: 'Lovelace',
        Email: 'ada@example.com',
        Level__c: 'Gold',
        IsPersonAccount: true,
      }),
    ]);
    expect(org.one('Account', 'Name', 'Acme')).toMatchObject({
      Id: acme.id,
      IsPersonAccount: false,
      PersonContactId: null,
    });
  });

  it('refuses a contact sent with a person account, and deletes the one it wrote with its account alone', async () => {
    const org = new PersonAccountOrg();
    const ada = org.hold('Account', ADA);
    const contact = String(org.held.get(ada)?.PersonContactId);

    const [sent] = await org.insert('Contact', [{ LastName: 'Lovelace', AccountId: ada }]);
    const [deleted] = await org.delete('Contact', [contact]);

    expect(sent).toEqual({ success: false, errors: [NOT_A_PERSON_ACCOUNT] });
    expect(deleted).toEqual({ success: false, errors: [PERSON_CONTACT_STAYS] });
    expect(await org.delete('Account', [ada])).toEqual([{ id: ada, success: true, errors: [] }]);
    expect(org.held.size).toBe(0);
  });

  it('changes the contact as its account is updated, and tells an upsert that found its record', async () => {
    const org = new PersonAccountOrg();
    const ada = org.hold('Account', { ...ADA, Number__c: 'A-2' });

    await org.update('Account', [{ Id: ada, Level__pc: 'Platinum' }]);
    const [found, made] = await org.upsert('Account', 'Number__c', [
      { Number__c: 'A-2', Phone: '01' },
      { Number__c: 'A-3', Name: 'Acme' },
    ]);

    expect(org.all('Contact')).toEqual([
      expect.objectContaining({ Level__c: 'Platinum', Phone: '01' }),
    ]);
    expect(found).toMatchObject({ id: ada, created: false });
    expect(made).toMatchObject({ success: true, created: true });
  });

  it('changes the account as its contact is updated, and dates the two alike', async () => {
    const org = new PersonAccountOrg();
    const ada = org.hold('Account', ADA);
    const contact = String(org.held.get(ada)?.PersonContactId);
    org.now = '2026-10-14T09:00:00.000+0000';

    const [changed] = await org.update('Contact', [{ Id: contact, Level__c: 'Platinum' }]);

    expect(changed.success).toBe(true);
    for (const id of [ada, contact]) {
      expect(org.held.get(id)).toMatchObject({
        CreatedDate: '2026-10-13T09:00:00.000+0000',
        LastModifiedDate: '2026-10-14T09:00:00.000+0000',
      });
    }
    expect(org.held.get(ada)?.Level__pc).toBe('Platinum');
  });

  it('refuses a lookup at a record it does not hold, a field the user may not set and a column it lacks', async () => {
    const org = new PersonAccountOrg();

    const [lost, flagged] = await org.insert('Contact', [
      { LastName: 'Bolt', ReportsToId: '003000000000009AAA' },
      { LastName: 'Bolt', IsPersonAccount: true },
    ]);

    expect(lost.errors[0]).toMatch(/^INVALID_CROSS_REFERENCE_KEY: /);
    expect(lost.errorDetails).toEqual([
      expect.objectContaining({
        statusCode: 'INVALID_CROSS_REFERENCE_KEY',
        fields: ['ReportsToId'],
      }),
    ]);
    expect(flagged.errors[0]).toMatch(/^INVALID_FIELD_FOR_INSERT_UPDATE: /);
    org.hide('Contact', 'IsPersonAccount');
    await expect(org.query('SELECT Id, IsPersonAccount FROM Contact')).rejects.toThrow(
      /^INVALID_FIELD: No such column 'IsPersonAccount'/,
    );
    for (const asked of [
      'Case WHERE ContactId IN (SELECT Id FROM Contact WHERE IsPersonAccount = true)',
      'Contact WHERE ReportsTo.IsPersonAccount = true',
    ]) {
      await expect(org.query(`SELECT Id FROM ${asked}`)).rejects.toThrow(
        /^INVALID_FIELD: No such column 'IsPersonAccount' on entity 'Contact'/,
      );
    }
  });

  it('answers a statement by its conditions, an id by either of its lengths', async () => {
    const org = new PersonAccountOrg();
    const acme = org.hold('Account', { Name: 'Acme' });
    org.hold('Contact', { LastName: 'Bolt', AccountId: acme });
    org.hold('Account', ADA);

    expect(
      await org.query(
        `SELECT LastName FROM Contact WHERE IsPersonAccount = false AND AccountId IN ('${acme.slice(0, 15)}')`,
      ),
    ).toEqual([{ LastName: 'Bolt' }]);
    expect(await org.query('SELECT Id FROM Account WHERE PersonContactId != null')).toHaveLength(1);
    expect(org.asked).toHaveLength(2);
  });

  it('made without person accounts, takes the two as any other and has none of their fields', async () => {
    const org = new PersonAccountOrg(false);
    const acme = org.hold('Account', { Name: 'Acme' });

    expect((await org.insert('Contact', [{ LastName: 'Bolt', AccountId: acme }]))[0].success).toBe(
      true,
    );
    const names = org.describe('Account').fields.map(({ name }) => name);
    expect(names).not.toContain('PersonContactId');
    expect(org.writeFields('Account').personAccounts).not.toBe(true);
    expect(new PersonAccountOrg().writeFields('Account').personAccounts).toBe(true);
    expect(() => org.describe('Lead')).toThrow(/^NOT_FOUND/);
  });
});
