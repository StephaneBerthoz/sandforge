import { describe, expect, it } from 'vitest';
import { objectsOfId, standardObjectOfId } from './keyPrefixes.js';

const id = (prefix: string): string => `${prefix}000000000001AAA`;

describe('objectsOfId', () => {
  const what = ['Account', 'Opportunity', 'Case', 'Visit__c', 'Site_Survey__c'];

  it('tells the one standard object an id is of, among those the lookup names', () => {
    expect(objectsOfId(id('006'), what)).toEqual(['Opportunity']);
    expect(objectsOfId(id('500'), what)).toEqual(['Case']);
  });

  it('leaves an id of no standard object to those it may still be of: the custom ones', () => {
    expect(objectsOfId(id('a0B'), what)).toEqual(['Visit__c', 'Site_Survey__c']);
  });

  it('answers none for an id of an object the lookup does not name', () => {
    expect(objectsOfId(id('00Q'), what)).toEqual([]);
  });

  it('never doubts the one object of a lookup that names no other', () => {
    expect(objectsOfId(id('a0B'), ['Visit__c'])).toEqual(['Visit__c']);
    expect(objectsOfId(id('001'), ['Account'])).toEqual(['Account']);
    expect(objectsOfId(id('001'), [])).toEqual([]);
  });
});

describe('standardObjectOfId', () => {
  it('tells case apart, as ids do', () => {
    expect(standardObjectOfId(id('00Q'))).toBe('Lead');
    expect(standardObjectOfId(id('00q'))).toBeUndefined();
  });
});
