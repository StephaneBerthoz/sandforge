import { runNoteWords } from '@sandforge/shared';
import { describe, expect, it } from 'vitest';

import type { FieldInfo } from '../ForgeExecutor.js';
import { RecordsNotWritten, rowsThatNeedOne, withParentRefused } from './recordsNotWritten.js';

const PRODUCT = '01t000000000001AAA';
const PRICE = '01u000000000001AAA';
const LINE = '00k000000000001AAA';
const REFUSED = 'DUPLICATE_VALUE: held already';

const lookup = (name: string, target: string, nillable = false): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  isReference: true,
  referenceTo: [target],
  nillable,
});

const PRICES = [{ Id: PRICE, Product2Id: PRODUCT }];

function needing(over: Partial<Parameters<typeof rowsThatNeedOne>[0]> = {}): number[] {
  const notWritten = new RecordsNotWritten(false);
  notWritten.noteOne(PRODUCT, REFUSED);
  return [
    ...rowsThatNeedOne({
      objectApiName: 'PricebookEntry',
      fieldInfos: [lookup('Product2Id', 'Product2')],
      targetFields: undefined,
      rows: PRICES,
      notWritten,
      failedInPart: new Set(),
      inTarget: () => false,
      carried: () => true,
      upserts: false,
      ...over,
    }).keys(),
  ];
}

describe('RecordsNotWritten', () => {
  it('keeps the rows of a write the run has no record of, with what refused each', () => {
    const notWritten = new RecordsNotWritten(false);
    const row = (Id: string) => ({ source: { Id } });

    notWritten.noteWrite(
      [{ cleaned: [row(PRODUCT)] }, { cleaned: [row(PRICE), row(LINE)] }],
      { get: (sourceId) => (sourceId === PRICE ? '01u000000000009AAA' : undefined) },
      new Map([
        [PRODUCT, REFUSED],
        [PRICE, 'refused once, then written'],
      ]),
    );

    expect([PRODUCT, PRICE, LINE].map((id) => notWritten.has('Product2', id))).toEqual([
      true,
      false,
      true,
    ]);
  });

  it('names the record a row needs and why it did not go in, down to the row under it', () => {
    const notWritten = new RecordsNotWritten(false);
    notWritten.noteOne(PRODUCT, REFUSED);

    const prices = notWritten.explain(
      PRICES,
      new Map([[0, { field: 'Product2Id', parentObject: 'Product2' }]]),
    );
    const lines = notWritten.explain(
      [{ Id: LINE, PricebookEntryId: PRICE }],
      new Map([[0, { field: 'PricebookEntryId', parentObject: 'PricebookEntry' }]]),
    );

    expect(prices.get(0)?.parentRefused).toBe(`Product2 ${PRODUCT}: ${REFUSED}`);
    expect(lines.get(0)?.parentRefused).toBe(
      `PricebookEntry ${PRICE}: Product2 ${PRODUCT}: ${REFUSED}`,
    );
  });

  it('gives a record that goes in with another the reason that one did not, or its own when none is known', () => {
    const [refused, unknown, gone] = ['1', '2', '3'].map((n) => `00100000000000${n}AAA`);
    const notWritten = new RecordsNotWritten(false);
    notWritten.noteOne(refused, REFUSED);
    notWritten.noteOne(unknown);
    const why = 'its account did not go in';
    const reasonFor = (other: { objectApiName: string; id: unknown } | undefined) => {
      notWritten.noteWith(PRICE, other, why);
      const held = new Map([[0, { field: 'ContactId', parentObject: 'Contact' }]]);
      return notWritten.explain([{ Id: LINE, ContactId: PRICE }], held).get(0)?.parentRefused;
    };

    expect(reasonFor({ objectApiName: 'Account', id: refused })).toBe(
      `Contact ${PRICE}: Account ${refused}: ${REFUSED}`,
    );
    for (const other of [
      { objectApiName: 'Account', id: unknown },
      { objectApiName: 'Account', id: gone },
      { objectApiName: 'Account', id: null },
      undefined,
    ]) {
      expect(reasonFor(other)).toBe(`Contact ${PRICE}: ${why}`);
    }
  });

  it('leaves its own reason to a row held back for another than a record of the run', () => {
    const notWritten = new RecordsNotWritten(false);
    notWritten.noteOne(PRODUCT, REFUSED);
    const held = { field: 'Product2Id', parentObject: 'Product2', notInTarget: true as const };

    expect(notWritten.explain(PRICES, new Map([[0, held]])).get(0)).toBe(held);
  });

  it('knows of the records an earlier part of the run left out, and says so', () => {
    const notWritten = new RecordsNotWritten(
      true,
      (object, sourceId) => object === 'Product2' && sourceId === PRODUCT,
    );
    const held = { field: 'Product2Id', parentObject: 'Product2' };

    expect([notWritten.has('Product2', PRODUCT), notWritten.has('Product2', PRICE)]).toEqual([
      true,
      false,
    ]);
    expect(notWritten.explain(PRICES, new Map([[0, held]])).get(0)?.parentRefused).toBe(
      `Product2 ${PRODUCT}: refused or held back by an earlier part of this run`,
    );
  });

  it('says why a lookup stays empty at a record it knows the refusal of, its object known or not', () => {
    const notWritten = new RecordsNotWritten(true, (object) => object === 'Asset');
    notWritten.noteOne(PRODUCT, REFUSED);
    const owed = { fieldName: 'Product__c', sourceRefId: PRODUCT };

    expect(notWritten.leftEmptyAt(owed, 'Product2')).toEqual([
      `Lookup 'Product__c' left empty: the Product2 it points at (source ${PRODUCT}) was not written by this run.`,
      `Product2 ${PRODUCT}: ${REFUSED}`,
    ]);
    expect(notWritten.leftEmptyAt(owed, undefined)).toEqual([
      `Lookup 'Product__c' left empty: the record it points at (source ${PRODUCT}) was not written by this run.`,
      `${PRODUCT}: ${REFUSED}`,
    ]);
    // The page of the results says both in its own language.
    const said = (object?: string): unknown =>
      runNoteWords(notWritten.leftEmptyAt(owed, object)?.[0] ?? '')?.words;
    const lookupLeft = { field: 'Product__c', id: PRODUCT };
    expect(said('Product2')).toEqual([
      { key: 'runNotes.forge.lookup.notWritten', params: { ...lookupLeft, apiName: 'Product2' } },
    ]);
    expect(said()).toEqual([{ key: 'runNotes.forge.lookup.recordNotWritten', params: lookupLeft }]);
    // One an earlier part of the run left out, then one nothing is known of.
    expect(notWritten.leftEmptyAt({ ...owed, sourceRefId: PRICE }, 'Asset')?.[1]).toBe(
      `Asset ${PRICE}: refused or held back by an earlier part of this run`,
    );
    expect(notWritten.leftEmptyAt({ ...owed, sourceRefId: PRICE }, 'Product2')).toBeUndefined();
    expect(notWritten.leftEmptyAt({ ...owed, sourceRefId: PRICE }, undefined)).toBeUndefined();
  });

  it('keeps for a clone of the whole org the records it knows a reason of alone', () => {
    const notWritten = new RecordsNotWritten(true);

    notWritten.note([{ Id: PRICE }]);
    notWritten.noteOne(PRODUCT, REFUSED);

    expect([notWritten.has('PricebookEntry', PRICE), notWritten.has('Product2', PRODUCT)]).toEqual([
      false,
      true,
    ]);
  });
});

describe('rowsThatNeedOne', () => {
  it('holds a row whose required lookup names a record not written', () => {
    expect(needing()).toEqual([0]);
  });

  it('holds one under a lookup the target alone requires, and not one it lets be empty', () => {
    const optional = [lookup('Product2Id', 'Product2', true)];
    const mandatory = [lookup('Product2Id', 'Product2')];

    expect(needing({ fieldInfos: optional, targetFields: mandatory })).toEqual([0]);
    expect(needing({ fieldInfos: mandatory, targetFields: optional })).toEqual([]);
  });

  it('leaves the rows it cannot be sure of: written over, renamed, or at a record not tried', () => {
    expect(needing({ upserts: true })).toEqual([]);
    expect(needing({ carried: () => false })).toEqual([]);
    expect(needing({ notWritten: new RecordsNotWritten(false) })).toEqual([]);
  });

  it('holds a line without its price, unless its product is in the target', () => {
    const notWritten = new RecordsNotWritten(false);
    notWritten.noteOne(PRICE, REFUSED);
    const line = {
      objectApiName: 'OpportunityLineItem',
      fieldInfos: [lookup('PricebookEntryId', 'PricebookEntry', true)],
      rows: [{ Id: LINE, PricebookEntryId: PRICE, Product2Id: PRODUCT }],
      notWritten,
    };

    expect(needing(line)).toEqual([0]);
    expect(needing({ ...line, inTarget: (sourceId) => sourceId === PRODUCT })).toEqual([]);
  });

  it('judges every row under an object most of whose rows failed', () => {
    const none = { notWritten: new RecordsNotWritten(false), failedInPart: new Set(['Product2']) };

    expect(needing(none)).toEqual([0]);
    expect(needing({ ...none, inTarget: () => true })).toEqual([]);
  });
});

describe('withParentRefused', () => {
  it('names each record once, three at most', () => {
    const lines = ['a', 'b', 'a', 'c', 'd', undefined].reduce<readonly string[] | undefined>(
      (sum, parentRefused) => withParentRefused(sum, parentRefused),
      undefined,
    );

    expect(lines).toEqual(['a', 'b', 'c']);
  });
});
