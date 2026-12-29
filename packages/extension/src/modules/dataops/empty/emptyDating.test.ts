import { describe, expect, it } from 'vitest';
import { changeColumnOf, columnsFrom, datedByOf, refusedFor } from './emptyDating';

const fields = (...names: string[]): Array<{ name: string }> => names.map((name) => ({ name }));

describe('datedByOf', () => {
  it('takes the creation date where the object has one, else the stamp of its last change, else nothing', () => {
    expect(datedByOf(fields('Id', 'LastModifiedDate', 'SystemModstamp', 'CreatedDate'))).toBe(
      'CreatedDate',
    );
    expect(datedByOf(fields('Id', 'LastModifiedDate', 'SystemModstamp'))).toBe('SystemModstamp');
    expect(datedByOf(fields('Id', 'LastModifiedDate'))).toBe('LastModifiedDate');
    expect(datedByOf(fields('Id', 'IsDeleted', 'CloseDate'))).toBeUndefined();
  });
});

describe('changeColumnOf and columnsFrom', () => {
  it('keeps a change stamp alone: a creation date says nothing beside', () => {
    expect(changeColumnOf('SystemModstamp')).toEqual({ datedBy: 'SystemModstamp' });
    expect(changeColumnOf('CreatedDate')).toEqual({});
    expect(changeColumnOf(undefined)).toEqual({});
  });

  it('goes on from the column named, never back to one the object was described without', () => {
    expect(columnsFrom('CreatedDate')).toEqual([
      'CreatedDate',
      'SystemModstamp',
      'LastModifiedDate',
    ]);
    expect(columnsFrom('LastModifiedDate')).toEqual(['LastModifiedDate']);
  });
});

describe('refusedFor', () => {
  it('knows a refusal of the column from one that quotes the statement it is in', () => {
    expect(
      refusedFor(
        new Error("INVALID_FIELD: No such column 'CreatedDate' on entity 'Odd__c'."),
        'CreatedDate',
      ),
    ).toBe(true);
    expect(
      refusedFor(
        new Error("field 'CreatedDate' can not be filtered in a query call"),
        'CreatedDate',
      ),
    ).toBe(true);
    expect(
      refusedFor(
        new Error('QUERY_TIMEOUT: SELECT Id FROM Odd__c WHERE CreatedDate < 2026-11-12T10:00:00Z'),
        'CreatedDate',
      ),
    ).toBe(false);
    expect(
      refusedFor(new Error("No such column 'CreatedDate' on entity 'Odd__c'."), 'SystemModstamp'),
    ).toBe(false);
  });
});
