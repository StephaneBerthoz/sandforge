import { describe, expect, it, vi } from 'vitest';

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
});

describe('fileContentFields', () => {
  it('names the fields the describe types as the content of a file', () => {
    expect(fileContentFields([ID, NAME, BODY, { name: 'Untyped' }])).toEqual(['Body']);
  });
});
