import { describe, expect, it } from 'vitest';
import { describesNoField } from '../../core/metadata/describesNoField.js';
import { sourceFieldsToRead } from './sourceFieldsToRead.js';

describe('sourceFieldsToRead', () => {
  it('gives the fields the describe lists, whatever the run does of the records', () => {
    for (const operation of ['insert', 'update', 'upsert', 'delete'] as const) {
      expect(
        sourceFieldsToRead({ objectApiName: 'Contact', operation }, ['Id', 'LastName']),
      ).toEqual(['Id', 'LastName']);
    }
  });

  it('refuses an object whose describe names none, but for a deletion, which needs the ids alone', () => {
    for (const operation of ['insert', 'update', 'upsert'] as const) {
      expect(() => sourceFieldsToRead({ objectApiName: 'Contact', operation }, [])).toThrow(
        describesNoField('Contact', 'source org'),
      );
    }
    expect(sourceFieldsToRead({ objectApiName: 'Contact', operation: 'delete' }, [])).toEqual([
      'Id',
    ]);
  });
});
