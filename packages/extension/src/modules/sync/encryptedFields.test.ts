import { describe, expect, it, vi } from 'vitest';
import {
  encryptedUnreadOf,
  maskedEncryptedFields,
  readEncryptedView,
  viewsEncryptedDataOnce,
} from './encryptedFields';

describe('readEncryptedView', () => {
  it('reads the running user’s View Encrypted Data permission', async () => {
    const query = vi.fn(async () => [{ PermissionsViewEncryptedData: true }]);

    expect(await readEncryptedView(query)).toEqual({ views: true });
    expect(query).toHaveBeenCalledWith(
      'SELECT PermissionsViewEncryptedData FROM UserPermissionAccess',
    );
  });

  it('tells a permission the org would not say from one the user lacks', async () => {
    expect(await readEncryptedView(async () => [{ PermissionsViewEncryptedData: false }])).toEqual({
      views: false,
    });
    expect(
      await readEncryptedView(async () => {
        throw new Error('ECONNRESET');
      }),
    ).toEqual({ views: false, unread: 'ECONNRESET' });
    expect(await readEncryptedView(async () => [])).toEqual({
      views: false,
      unread: 'the org gave no answer',
    });
  });

  it('asks once, however many calls write an encrypted field', async () => {
    const query = vi.fn(async () => [{ PermissionsViewEncryptedData: true }]);
    const views = viewsEncryptedDataOnce(query);

    await views();
    await views();

    expect(query).toHaveBeenCalledTimes(1);
  });
});

describe('maskedEncryptedFields', () => {
  /** A contact with one classic encrypted field among plain ones. */
  const contact = async () => ({
    fields: [
      { name: 'LastName', type: 'string' },
      { name: 'SSN__c', type: 'encryptedstring' },
      { name: 'Email', type: 'email' },
    ],
  });

  it('names the encrypted fields of an object its user reads masked, each object described once', async () => {
    const describe = vi.fn(contact);
    const masked = maskedEncryptedFields(
      viewsEncryptedDataOnce(async () => []),
      describe,
    );

    expect(await masked('Contact')).toEqual(['SSN__c']);
    expect(await masked('Contact')).toEqual(['SSN__c']);
    expect(describe).toHaveBeenCalledTimes(1);
  });

  it('names none when its user reads them in clear', async () => {
    const masked = maskedEncryptedFields(
      viewsEncryptedDataOnce(async () => [{ PermissionsViewEncryptedData: true }]),
      contact,
    );

    expect(await masked('Contact')).toEqual([]);
  });

  it('gives, beside the fields it names, why the org would not say whether its user views them', async () => {
    const cut = maskedEncryptedFields(
      viewsEncryptedDataOnce(async () => {
        throw new Error('ECONNRESET');
      }),
      contact,
    );
    // Nothing was asked yet: there is no reason to give.
    expect(encryptedUnreadOf(cut)).toEqual({});

    expect(await cut('Contact')).toEqual(['SSN__c']);
    expect(encryptedUnreadOf(cut)).toEqual({ encryptedUnread: 'ECONNRESET' });

    const lacking = maskedEncryptedFields(
      viewsEncryptedDataOnce(async () => [{ PermissionsViewEncryptedData: false }]),
      contact,
    );
    expect(await lacking('Contact')).toEqual(['SSN__c']);
    expect(encryptedUnreadOf(lacking)).toEqual({});
    expect(encryptedUnreadOf(undefined)).toEqual({});
  });

  it('asks nothing of the permission for an object that has no encrypted field', async () => {
    const permission = vi.fn(async () => [{ PermissionsViewEncryptedData: false }]);
    const masked = maskedEncryptedFields(viewsEncryptedDataOnce(permission), async () => ({
      fields: [{ name: 'Name', type: 'string' }],
    }));

    expect(await masked('Account')).toEqual([]);
    expect(permission).not.toHaveBeenCalled();
  });

  it('names none of an object that would not describe', async () => {
    const masked = maskedEncryptedFields(
      async () => false,
      async () => {
        throw new Error('NOT_FOUND');
      },
    );

    expect(await masked('Contact')).toEqual([]);
  });
});
