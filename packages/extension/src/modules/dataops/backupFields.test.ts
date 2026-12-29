import { describe, expect, it, vi } from 'vitest';

import { viewsEncryptedDataOnce } from '../sync/encryptedFields.js';
import { CLOSED_TO_ALL, describedAccess } from '../../test/closedFields.js';
import { fieldsToBackUp, fileContentFields } from './backupFields.js';

const ID = { name: 'Id', type: 'id' };
const NAME = { name: 'Name', type: 'string' };
const BODY = { name: 'Body', type: 'base64' };
const SSN = { name: 'SSN__c', type: 'encryptedstring' };

describe('fieldsToBackUp', () => {
  it('reads every field it can keep the value of, in the order of the describe', async () => {
    const asked = vi.fn(async () => false);
    expect(await fieldsToBackUp([ID, NAME], asked)).toEqual({
      select: 'Id, Name',
      notKept: [],
      fileContents: [],
    });
    expect(asked).not.toHaveBeenCalled();
  });

  it("leaves out the content of a file, answered as an address, and names it as a file's", async () => {
    expect(await fieldsToBackUp([ID, BODY, NAME])).toEqual({
      select: 'Id, Name',
      notKept: ['Body'],
      fileContents: ['Body'],
    });
  });

  it('leaves out an encrypted field the user reads masked, and keeps one read in clear', async () => {
    const fields = [ID, SSN, BODY];
    expect(await fieldsToBackUp(fields, async () => false)).toEqual({
      select: 'Id',
      notKept: ['SSN__c', 'Body'],
      fileContents: ['Body'],
    });
    expect(await fieldsToBackUp(fields, async () => true)).toMatchObject({
      select: 'Id, SSN__c',
      notKept: ['Body'],
    });
  });

  it('leaves it out as well when the org would not say, and gives its words', async () => {
    const cut = viewsEncryptedDataOnce(async () => {
      throw new Error('ECONNRESET');
    });
    expect(await fieldsToBackUp([ID, SSN], cut)).toEqual({
      select: 'Id',
      notKept: ['SSN__c'],
      fileContents: [],
      encryptedUnread: 'ECONNRESET',
    });
    // No encrypted field, nothing to give a reason for.
    expect(await fieldsToBackUp([ID, BODY], cut)).not.toHaveProperty('encryptedUnread');
  });
});

describe('the fields a restore sends nothing back of', () => {
  it.each(Object.entries(CLOSED_TO_ALL))(
    'are read of a real %s, and named: those its describe closes without a reason, and no other',
    async (object, names) => {
      const { select, notKept, notWritable } = await fieldsToBackUp(describedAccess(object));
      expect([...(notWritable ?? [])].sort()).toEqual([...names].sort());
      expect(notKept).toEqual([]);
      for (const name of names) expect(select.split(', ')).toContain(name);
    },
  );

  it('are none of an object every field of which goes back, or which says nothing of the access', async () => {
    expect(await fieldsToBackUp(describedAccess('Contact'))).not.toHaveProperty('notWritable');
    expect(await fieldsToBackUp([ID, NAME])).not.toHaveProperty('notWritable');
  });

  it('are not said of a field the backup does not keep', async () => {
    const closed = { createable: false, updateable: false, permissionable: true };
    const fields = await fieldsToBackUp([{ ...BODY, ...closed }, NAME]);
    expect(fields).toMatchObject({ notKept: ['Body'] });
    expect(fields).not.toHaveProperty('notWritable');
  });
});

describe('fileContentFields', () => {
  it('names the fields the describe types as the content of a file', () => {
    expect(fileContentFields([ID, NAME, BODY, { name: 'Untyped' }])).toEqual(['Body']);
  });
});
