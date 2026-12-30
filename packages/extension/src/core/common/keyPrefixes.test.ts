import { describe, expect, it, vi } from 'vitest';
import {
  keyPrefixesOnce,
  mayNeedKeyPrefixes,
  objectOfId,
  objectsNamedBy,
  standardObjectOfId,
} from './keyPrefixes.js';

const id = (prefix: string): string => `${prefix}000000000001AAA`;

describe('objectsNamedBy', () => {
  const what = ['Account', 'Opportunity', 'Case', 'Visit__c', 'Site_Survey__c'];

  it('tells the one standard object an id is of, among those the lookup names', () => {
    expect(objectsNamedBy(id('006'), what)).toEqual(['Opportunity']);
    expect(objectsNamedBy(id('500'), what)).toEqual(['Case']);
  });

  it('leaves an id of no standard object to those it may still be of: the custom ones', () => {
    expect(objectsNamedBy(id('a0B'), what)).toEqual(['Visit__c', 'Site_Survey__c']);
  });

  it('answers none for an id of an object the lookup does not name', () => {
    expect(objectsNamedBy(id('00Q'), what)).toEqual([]);
  });

  it('tells the custom object whose describe was read, and leaves it out of the others', () => {
    const read = new Map([['Visit__c', 'a0B']]);
    expect(objectsNamedBy(id('a0B'), what, read)).toEqual(['Visit__c']);
    expect(objectsNamedBy(id('a0C'), what, read)).toEqual(['Site_Survey__c']);
  });

  it('never doubts the one object of a lookup that names no other', () => {
    expect(objectsNamedBy(id('a0B'), ['Visit__c'])).toEqual(['Visit__c']);
    expect(objectsNamedBy(id('001'), ['Account'])).toEqual(['Account']);
    expect(objectsNamedBy(id('001'), [])).toEqual([]);
  });
});

describe('mayNeedKeyPrefixes', () => {
  it('is of a lookup that may name several objects whose ids no table tells apart', () => {
    expect(mayNeedKeyPrefixes(['Account', 'Visit__c', 'Site_Survey__c'])).toBe(true);
    expect(mayNeedKeyPrefixes(['Account', 'Case', 'Visit__c'])).toBe(false);
    expect(mayNeedKeyPrefixes(['Group', 'User'])).toBe(false);
    expect(mayNeedKeyPrefixes(['Visit__c'])).toBe(false);
  });
});

describe('objectOfId', () => {
  it('tells a custom object by the prefixes of its org, and none for an id of no object there', () => {
    const org = new Map([
      ['Visit__c', 'a0B'],
      ['Case', '500'],
    ]);
    expect(objectOfId(id('a0B'), org)).toBe('Visit__c');
    expect(objectOfId(id('a0C'), org)).toBeUndefined();
    expect(objectOfId(id('500'))).toBe('Case');
  });
});

describe('keyPrefixesOnce', () => {
  const listed = {
    sobjects: [
      { name: 'Visit__c', keyPrefix: 'a0B' },
      { name: 'CaseHistory', keyPrefix: null },
    ],
  };

  it('lists the objects of an org once, those with no prefix of their own left out', async () => {
    const describeGlobal = vi.fn(async () => listed);
    const read = keyPrefixesOnce(describeGlobal);

    expect(await Promise.all([read(), read()])).toEqual(
      Array.from({ length: 2 }, () => new Map([['Visit__c', 'a0B']])),
    );
    await read();
    expect(describeGlobal).toHaveBeenCalledTimes(1);
  });

  it('says it does not know when the org would not list them, and asks it again the next time', async () => {
    const describeGlobal = vi
      .fn(async () => listed)
      .mockRejectedValueOnce(new Error('QUERY_TIMEOUT'))
      .mockResolvedValueOnce({} as typeof listed);
    const read = keyPrefixesOnce(describeGlobal);

    expect([await read(), await read()]).toEqual([undefined, undefined]);
    expect((await read())?.get('Visit__c')).toBe('a0B');
  });
});

describe('standardObjectOfId', () => {
  it('tells case apart, as ids do', () => {
    expect(standardObjectOfId(id('00Q'))).toBe('Lead');
    expect(standardObjectOfId(id('00q'))).toBeUndefined();
  });
});
