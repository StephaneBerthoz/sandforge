import { describe, expect, it } from 'vitest';
import {
  entriesOfRecordTypeArg,
  entryNotGiven,
  objectOfRecordTypeArg,
  recordTypeArgOf,
  recordTypesByEntry,
  recordTypesOfEntry,
} from './seedRecordTypeArgs.js';

const objects = ['Account', 'Contact', 'Account'].map((objectApiName) => ({ objectApiName }));

describe('--record-type, for an object given more than once', () => {
  it('reads an object, or one entry of it by its place', () => {
    expect(recordTypeArgOf('Account=Partner,Customer,Partner')).toEqual({
      named: 'Account',
      names: ['Partner', 'Customer'],
    });
    expect(recordTypeArgOf('Account:2=Partner')).toEqual({
      named: 'Account:2',
      names: ['Partner'],
    });
    for (const bad of ['Account', 'Account=', 'Account:0=A', 'Account:=A', '=A', 'A=B=C', 'A=B,']) {
      expect(recordTypeArgOf(bad)).toBeUndefined();
    }
    expect(objectOfRecordTypeArg('Account:2')).toBe('Account');
  });

  it('gives an entry its own before its object’s', () => {
    const types = { Account: ['Customer'], 'Account:2': ['Partner'] };
    expect(objects.map((_, at) => recordTypesOfEntry(types, objects, at))).toEqual([
      ['Customer'],
      undefined,
      ['Partner'],
    ]);
    expect(entriesOfRecordTypeArg('Account', objects)).toEqual([0, 2]);
    expect(entriesOfRecordTypeArg('Account:2', objects)).toEqual([2]);
  });

  it('says an entry the seed does not give, and how to name one it does', () => {
    expect(entryNotGiven('Account:2', objects, 'the line gives')).toBeUndefined();
    expect(entryNotGiven('Account:3', objects, 'the line gives')).toBe(
      '--record-type Account:3: the line gives Account 2 times: name one of them by its place, ' +
        'from Account:1, or Account for every one.',
    );
    expect(entryNotGiven('Contact:2', objects, 'the line gives')).toContain('Contact once');
  });

  it('names the entries of a resource apart only where their record types differ', () => {
    const of = (...types: Array<string[] | undefined>) =>
      recordTypesByEntry(
        types.map((recordTypes) => ({
          objectApiName: 'Account',
          ...(recordTypes ? { recordTypes } : {}),
        })),
      );
    expect(of(['Partner'])).toEqual({ Account: ['Partner'] });
    expect(of(['Partner'], ['Partner'])).toEqual({ Account: ['Partner'] });
    expect(of(['Customer'], ['Partner'])).toEqual({
      'Account:1': ['Customer'],
      'Account:2': ['Partner'],
    });
    expect(of(undefined, ['Partner'])).toEqual({ 'Account:2': ['Partner'] });
  });
});
