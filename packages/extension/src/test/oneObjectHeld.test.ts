import { describe, expect, it } from 'vitest';

import { oneObjectHeld } from './oneObjectHeld.js';
import { SlicedOrg } from './slicedOrg.js';

describe('oneObjectHeld', () => {
  const row = { Id: 'a01000000000001AAA', Badge__c: 'B-1' };
  const conn = oneObjectHeld(new SlicedOrg([row], { objectApiName: 'Patient__c' }), [
    'Contact',
    'Patient__c',
  ]) as {
    query: (soql: string) => Promise<{ totalSize: number }>;
    describe: (name: string) => Promise<{ name: string; fields: Array<{ name: string }> }>;
    describeGlobal: () => Promise<{ sobjects: Array<{ name: string }> }>;
  };

  it('answers the rows of its one object, and none of another', async () => {
    expect((await conn.query('SELECT COUNT() FROM Patient__c')).totalSize).toBe(1);
    expect((await conn.query('SELECT COUNT() FROM Contact')).totalSize).toBe(0);
  });

  it('describes each by its own fields, and lists them all', async () => {
    expect((await conn.describe('Patient__c')).fields.map(({ name }) => name)).toContain(
      'Badge__c',
    );
    const contact = await conn.describe('Contact');
    expect([contact.name, ...contact.fields.map(({ name }) => name)]).toEqual([
      'Contact',
      'Id',
      'Email',
    ]);
    expect((await conn.describeGlobal()).sobjects.map(({ name }) => name)).toEqual([
      'Contact',
      'Patient__c',
    ]);
  });
});
