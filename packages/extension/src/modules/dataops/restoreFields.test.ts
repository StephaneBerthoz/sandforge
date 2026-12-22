import { describe, expect, it } from 'vitest';

import { CrudFlsGuard } from '../../core/metadata/CrudFlsGuard.js';
import type { FieldDescribe, ObjectDescribe } from '../../core/metadata/describeTypes.js';
import { fieldsToRestore, rowToRestore } from './restoreFields.js';

function field(name: string, more: Partial<FieldDescribe> = {}): FieldDescribe {
  return {
    name,
    label: name,
    type: 'string',
    length: 80,
    nillable: true,
    createable: true,
    updateable: true,
    externalId: false,
    referenceTo: [],
    relationshipName: null,
    picklistValues: [],
    defaultValue: null,
    calculated: false,
    autoNumber: false,
    unique: false,
    permissionable: true,
    ...more,
  };
}

function guardOf(...fields: FieldDescribe[]): CrudFlsGuard {
  return new CrudFlsGuard(async () => ({ name: 'Lead', fields }) as unknown as ObjectDescribe);
}

const READ_ONLY = { createable: false, updateable: false };

describe('fieldsToRestore', () => {
  it('leaves out what nobody writes and what only a new record takes, each said by name', async () => {
    const guard = guardOf(
      field('LastName'),
      field('CreatedDate', { ...READ_ONLY, permissionable: false }),
      field('IsConverted', { updateable: false }),
    );
    const row = { attributes: {}, Id: 'a', LastName: 'x', CreatedDate: 'd', IsConverted: false };
    const fields = await fieldsToRestore(guard, 'Lead', row, []);
    expect([...fields.leftOut].sort()).toEqual(['createddate', 'isconverted']);
    expect(fields.denied).toEqual([]);
    expect(fields.said).toEqual([
      '1 non-writable field(s) left out — CreatedDate',
      '1 field(s) left as the org holds them, which Salesforce takes only on a new record — ' +
        'IsConverted',
    ]);
  });

  it('refuses for a field the connected user may not write, rather than leave it out', async () => {
    const guard = guardOf(field('LastName', READ_ONLY));
    const fields = await fieldsToRestore(guard, 'Lead', { Id: 'a', LastName: 'x' }, []);
    expect(fields).toMatchObject({ denied: ['LastName'], said: [] });
    expect(fields.leftOut.size).toBe(0);
  });

  it.each([[{}], [READ_ONLY]])(
    "leaves out a file's content, which the backup holds the address of, writable or not (%o)",
    async (access) => {
      const described = [field('Name'), field('Body', { type: 'base64', ...access })];
      const row = {
        Id: 'a',
        Name: 'a.pdf',
        BODY: '/services/data/v66.0/sobjects/Attachment/a/Body',
      };
      const fields = await fieldsToRestore(guardOf(...described), 'Attachment', row, described);
      expect([...fields.leftOut]).toEqual(['body']);
      expect(fields).toMatchObject({
        denied: [],
        said: [
          "1 field(s) left as the org holds them, a file's content the backup holds the address " +
            'of alone — BODY',
        ],
      });
    },
  );
});

describe('rowToRestore', () => {
  it('keeps the Id and what is not left out, whatever the case it is named in', () => {
    const row = { attributes: { type: 'Lead' }, Id: 'a', LastName: 'x', ISCONVERTED: false };
    expect(rowToRestore('Lead', row, new Set(['isconverted']))).toEqual({ Id: 'a', LastName: 'x' });
  });

  it('sends an account without what its kind cannot hold', () => {
    const business = { Id: 'a', Name: 'Shop', FirstName: null, IsPersonAccount: false };
    const person = { Id: 'b', Name: 'Ann Lee', FirstName: 'Ann', IsPersonAccount: true };
    const leftOut = new Set(['ispersonaccount']);
    expect(rowToRestore('Account', business, leftOut)).toEqual({ Id: 'a', Name: 'Shop' });
    expect(rowToRestore('Account', person, leftOut)).toEqual({ Id: 'b', FirstName: 'Ann' });
  });
});
