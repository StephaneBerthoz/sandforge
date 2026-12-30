import { describe, expect, it } from 'vitest';
import { objectsNamedBy, standardObjectOfId } from './keyPrefixes.js';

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

describe('standardObjectOfId', () => {
  it('tells case apart, as ids do', () => {
    expect(standardObjectOfId(id('00Q'))).toBe('Lead');
    expect(standardObjectOfId(id('00q'))).toBeUndefined();
  });
});
