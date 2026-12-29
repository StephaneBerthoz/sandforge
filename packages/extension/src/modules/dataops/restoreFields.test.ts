import { describe, expect, it } from 'vitest';

import { CrudFlsGuard } from '../../core/metadata/CrudFlsGuard.js';
import type { FieldDescribe, ObjectDescribe } from '../../core/metadata/describeTypes.js';
import {
  fieldsNotWritable,
  fieldsToRestore,
  restoreDenied,
  rowToRestore,
  writesAField,
} from './restoreFields.js';
import { CLOSED_TO_ALL, describedAccess } from '../../test/closedFields.js';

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
    expect([...fields.unsaid].sort()).toEqual(['createddate', 'isconverted']);
    expect(fields).toMatchObject({ closed: [], gone: [], sent: ['LastName'] });
    expect(fields.said).toEqual([
      '1 non-writable field(s) left out — CreatedDate',
      '1 field(s) left as the org holds them, which Salesforce takes only on a new record — ' +
        'IsConverted',
    ]);
  });

  it('leaves out a field the connected user may not write, apart from those only its log names', async () => {
    const guard = guardOf(field('LastName'), field('Rating', READ_ONLY));
    const row = { Id: 'a', LastName: 'x', Rating: 'Hot' };
    const fields = await fieldsToRestore(guard, 'Lead', row, []);
    expect(fields).toMatchObject({ closed: ['Rating'], gone: [], sent: ['LastName'] });
    expect([...fields.leftOut]).toEqual(['rating']);
    expect(fields.unsaid.size).toBe(0);
    expect(fields.uncompared.size).toBe(0);
    expect(fields.said).toEqual([
      '1 field(s) left as the org holds them, which this user may not write, and compared with ' +
        'the backup once the restore has written the rest — Rating',
    ]);
  });

  it('leaves out a field the org no longer describes, which a read would be refused for', async () => {
    const described = [field('LastName')];
    const row = { Id: 'a', LastName: 'x', Old__c: 'y' };
    const fields = await fieldsToRestore(guardOf(...described), 'Lead', row, described);
    expect(fields).toMatchObject({ closed: [], gone: ['Old__c'], sent: ['LastName'] });
    expect([...fields.leftOut]).toEqual(['old__c']);
    expect(fields.unsaid.size).toBe(0);
    expect([...fields.uncompared]).toEqual(['old__c']);
    expect(fields.said).toEqual([
      '1 field(s) left out, which the org no longer has or hides from this user — Old__c',
    ]);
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
        closed: [],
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

describe('writesAField', () => {
  it('tells a row that holds a field from one that holds its Id alone', () => {
    expect(writesAField({ Id: 'a', Name: null })).toBe(true);
    expect(writesAField({ Id: 'a' })).toBe(false);
    expect(writesAField({ attributes: {}, ID: 'a' })).toBe(false);
  });
});

describe('fieldsNotWritable', () => {
  it.each(Object.entries(CLOSED_TO_ALL))(
    'names of a real %s the fields its describe closes without a reason, and no other',
    (object, names) => {
      expect(fieldsNotWritable(describedAccess(object)).sort()).toEqual([...names].sort());
    },
  );

  it('takes a field the describe says nothing of the access to for one that goes back', () => {
    expect(fieldsNotWritable([{ name: 'Name' }, { name: 'Id', type: 'id' }])).toEqual([]);
  });
});

describe('restoreDenied', () => {
  const objects: Record<string, FieldDescribe[]> = {
    Case: [field('Subject'), field('ClosedDate', READ_ONLY)],
    Lead: [field('Phone', READ_ONLY)],
    Contact: [field('Phone', READ_ONLY)],
    Asset: [field('Name')],
  };
  const guard = new CrudFlsGuard(
    async (name) =>
      ({
        name,
        createable: name !== 'Asset',
        updateable: name !== 'Asset',
        fields: objects[name],
      }) as unknown as ObjectDescribe,
  );
  const denied = (...names: string[]) =>
    restoreDenied({
      parts: names.map((objectApiName) => ({ snapshotId: 'bk', objectApiName })),
      firstOf: async (_id, name) => ({
        Id: 'a',
        ...Object.fromEntries(objects[name].map((f) => [f.name, 'x'])),
      }),
      guard,
      describe: async (name) => ({ fields: objects[name] }),
    });

  it('lets a restore go for the fields its user may write, whatever the others', async () => {
    expect(await denied('Case', 'Lead')).toEqual([]);
  });

  it('refuses one whose user may write none of its fields, naming them of every object', async () => {
    expect(await denied('Lead', 'Contact', 'Lead')).toEqual([
      { objectApiName: 'Lead', operation: 'upsert', deniedFields: ['Phone'] },
      { objectApiName: 'Contact', operation: 'upsert', deniedFields: ['Phone'] },
    ]);
  });

  it('refuses one of an object the user may not write', async () => {
    expect(await denied('Case', 'Asset', 'Lead')).toEqual([
      { objectApiName: 'Asset', operation: 'upsert', deniedFields: [] },
    ]);
  });
});
