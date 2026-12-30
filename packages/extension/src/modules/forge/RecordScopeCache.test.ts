import { describe, it, expect } from 'vitest';
import { RecordScopeCache } from './RecordScopeCache.js';

describe('RecordScopeCache', () => {
  it('starts empty', () => {
    const cache = new RecordScopeCache();
    expect(cache.size).toBe(0);
    expect(cache.objectCount).toBe(0);
    expect(cache.has('Account')).toBe(false);
    expect(cache.get('Account')).toBeUndefined();
  });

  it('stores ids for an object', () => {
    const cache = new RecordScopeCache();
    cache.add('Account', ['001A', '001B']);
    expect(cache.has('Account')).toBe(true);
    expect(cache.get('Account')?.size).toBe(2);
    expect(cache.size).toBe(2);
    expect(cache.objectCount).toBe(1);
  });

  it('dedupes ids on repeated add', () => {
    const cache = new RecordScopeCache();
    cache.add('Account', ['001A', '001B']);
    cache.add('Account', ['001B', '001C']);
    expect(cache.get('Account')?.size).toBe(3);
    expect(cache.size).toBe(3);
  });

  it('keeps separate buckets per object', () => {
    const cache = new RecordScopeCache();
    cache.add('Account', ['001A']);
    cache.add('Contact', ['003A', '003B']);
    expect(cache.size).toBe(3);
    expect(cache.objectCount).toBe(2);
    expect(cache.get('Account')?.has('001A')).toBe(true);
    expect(cache.get('Contact')?.has('003B')).toBe(true);
  });

  it('skips empty/falsy ids', () => {
    const cache = new RecordScopeCache();
    cache.add('Account', ['001A', '', '001B']);
    expect(cache.size).toBe(2);
  });

  it('has() returns false for an object that was added with no ids', () => {
    const cache = new RecordScopeCache();
    cache.add('Account', []);
    expect(cache.has('Account')).toBe(false);
    expect(cache.objectCount).toBe(0);
  });

  it('clear empties everything', () => {
    const cache = new RecordScopeCache();
    cache.add('Account', ['001A']);
    cache.add('Contact', ['003A']);
    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.objectCount).toBe(0);
    expect(cache.has('Account')).toBe(false);
  });

  it('tells the rows the reads of an object returned from the ids they asked for', () => {
    const cache = new RecordScopeCache();
    cache.add('Contact', ['003KEPTOUT']);
    expect(cache.takenOf('Contact')).toBeUndefined();

    cache.addRead('Contact', ['003READ']);
    cache.add('Contact', ['003NAMEDSINCE']);
    cache.addReadAgain('Contact', ['003READLATE']);
    expect(cache.takenOf('Contact')).toEqual(new Set(['003READ', '003READLATE']));

    cache.addRead('Case', []);
    expect(cache.takenOf('Case')).toEqual(new Set());
    cache.clear();
    expect(cache.takenOf('Contact')).toBeUndefined();
  });

  it('scopes an object still to be read by every id cached for it', () => {
    const cache = new RecordScopeCache();
    cache.add('Contact', ['003A']);
    cache.add('Contact', ['003B']);
    expect([...(cache.scopeOf('Contact') ?? [])]).toEqual(['003A', '003B']);
    expect(cache.scopeOf('Account')).toBeUndefined();
  });

  it('keeps an id met after the object was read, and leaves it out of its scope', () => {
    const cache = new RecordScopeCache();
    cache.add('Account', ['001ROOT']);
    cache.addRead('Account', ['001ROOT', '001READ']);
    // Named by a row read afterwards: nothing will read it now.
    cache.add('Account', ['001PARENT']);
    expect([...(cache.get('Account') ?? [])]).toEqual(['001ROOT', '001READ', '001PARENT']);
    expect([...(cache.scopeOf('Account') ?? [])]).toEqual(['001ROOT', '001READ']);
  });

  it('keeps in scope an id cached before the read, whether the read returned it or not', () => {
    // The standard price book is put in scope before anything is read, and
    // left out of the rows of the price book read.
    const cache = new RecordScopeCache();
    cache.add('Pricebook2', ['01sSTANDARD']);
    cache.addRead('Pricebook2', ['01sCUSTOM']);
    expect([...(cache.scopeOf('Pricebook2') ?? [])]).toEqual(['01sSTANDARD', '01sCUSTOM']);
  });

  it('adds to the scope of an object read again the rows that read took, and no id met since', () => {
    const cache = new RecordScopeCache();
    cache.addRead('Note__c', ['a0N1']);
    cache.add('Note__c', ['a0N9']);

    cache.addReadAgain('Note__c', ['a0N2', '']);

    expect(cache.scopeOf('Note__c')).toEqual(new Set(['a0N1', 'a0N2']));
    expect(cache.get('Note__c')).toEqual(new Set(['a0N1', 'a0N9', 'a0N2']));
  });

  it('settles the scope of an object first read by a later read to the rows it took', () => {
    const cache = new RecordScopeCache();
    cache.add('Product2', ['01t1', '01t9']);

    cache.addReadAgain('Product2', ['01t1']);

    expect(cache.isRead('Product2')).toBe(true);
    expect(cache.scopeOf('Product2')).toEqual(new Set(['01t1']));
  });

  it('forgets ids of an object still to be read, and caches one met again', () => {
    // A product only held-back lines name: left out of the read to come.
    const cache = new RecordScopeCache();
    cache.add('Product2', ['01t1', '01t2']);

    cache.forget('Product2', ['01t2']);
    expect(cache.get('Product2')).toEqual(new Set(['01t1']));
    expect(cache.scopeOf('Product2')).toEqual(new Set(['01t1']));

    cache.add('Product2', ['01t2']);
    expect(cache.get('Product2')).toEqual(new Set(['01t1', '01t2']));
  });

  it('forgets nothing of an object it holds no id of', () => {
    const cache = new RecordScopeCache();
    cache.forget('Product2', ['01t1']);
    expect(cache.get('Product2')).toBeUndefined();
  });

  it('forgets what was read on clear', () => {
    const cache = new RecordScopeCache();
    cache.addRead('Account', ['001A']);
    cache.addReached('Account', ['001A']);
    cache.clear();
    cache.add('Account', ['001B']);
    expect([...(cache.scopeOf('Account') ?? [])]).toEqual(['001B']);
    expect(cache.isRead('Account')).toBe(false);
    expect(cache.reachedOf('Account')).toBeUndefined();
  });

  it('says an object is read once its read has settled its scope', () => {
    const cache = new RecordScopeCache();
    cache.add('Pricebook2', ['01sNAMED']);
    expect(cache.isRead('Pricebook2')).toBe(false);
    cache.addRead('Pricebook2', ['01sNAMED']);
    expect(cache.isRead('Pricebook2')).toBe(true);
  });

  it('keeps the rows reached from above apart from the rows read', () => {
    // A book the root is, and a book an opportunity named: both read, only
    // the first reached from above.
    const cache = new RecordScopeCache();
    cache.add('Pricebook2', ['01sNAMED']);
    cache.addRead('Pricebook2', ['01sROOT', '01sNAMED']);
    expect(cache.reachedOf('Pricebook2')).toBeUndefined();
    cache.addReached('Pricebook2', ['01sROOT', '']);
    expect([...(cache.reachedOf('Pricebook2') ?? [])]).toEqual(['01sROOT']);
    expect([...(cache.scopeOf('Pricebook2') ?? [])]).toEqual(['01sNAMED', '01sROOT']);
  });

  it('holds the rows an object was read under, and not those of its parent read since', () => {
    const none = new Set<string>();
    const cache = new RecordScopeCache();
    cache.addRead('Opportunity', ['006A']);
    cache.addReadUnder('OpportunityLineItem', ['Opportunity'], none);
    // A deal a role named, read by its id once the lines were.
    cache.addReadAgain('Opportunity', ['006B']);

    const under = () => [...(cache.readUnderOf('OpportunityLineItem', 'Opportunity') ?? [])];
    expect([...(cache.scopeOf('Opportunity') ?? [])]).toEqual(['006A', '006B']);
    expect(under()).toEqual(['006A']);
    // Until the lines are read again under it.
    cache.addReadUnder('OpportunityLineItem', ['Opportunity'], none);
    expect(under()).toEqual(['006A', '006B']);
    expect(cache.readUnderOf('OpportunityLineItem', 'Product2')).toBeUndefined();
    cache.clear();
    expect(under()).toEqual([]);
  });

  it('holds of a parent read by what names it only the rows reached from above', () => {
    const cache = new RecordScopeCache();
    cache.addRead('Pricebook2', ['01sROOT', '01sNAMED']);
    cache.addReached('Pricebook2', ['01sROOT']);
    cache.addReadUnder('PricebookEntry', ['Pricebook2', 'Product2'], new Set(['Pricebook2']));
    cache.addReached('Pricebook2', ['01sLATER']);

    expect([...(cache.readUnderOf('PricebookEntry', 'Pricebook2') ?? [])]).toEqual(['01sROOT']);
    expect(cache.readUnderOf('PricebookEntry', 'Product2')).toBeUndefined();
  });

  it('exposes entries iterator', () => {
    const cache = new RecordScopeCache();
    cache.add('Account', ['001A']);
    cache.add('Contact', ['003A', '003B']);
    const entries = [...cache.entries()].map(([k, v]) => [k, v.size] as const);
    expect(entries).toEqual([
      ['Account', 1],
      ['Contact', 2],
    ]);
  });
});
