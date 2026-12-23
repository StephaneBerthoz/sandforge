import { describe, expect, it } from 'vitest';
import { mappedUnder, writtenUnder, type FieldChoices } from './mappedNames.js';

const FIELDS = new Set(['A__c', 'B__c', 'C__c', 'Name']);

/** The source fields each of `names` goes with, under the choices given. */
function under(names: string[], excluded: string[], renamed: Record<string, string>) {
  const choices: FieldChoices = { excluded: new Set(excluded), renamed };
  const mapped = mappedUnder(FIELDS, choices);
  return names.map((name) => writtenUnder(name, mapped, choices));
}

describe('the source fields a record goes with under a name', () => {
  it('is the field itself, unless the run leaves it out or writes it elsewhere', () => {
    expect(under(['A__c', 'B__c', 'C__c'], ['B__c'], { C__c: 'Other__c' })).toEqual([
      ['A__c'],
      [],
      [],
    ]);
  });

  it('is the field mapped there, whose value takes the place of the name’s own', () => {
    expect(under(['B__c'], [], { A__c: 'B__c' })).toEqual([['A__c']]);
    expect(under(['B__c'], ['B__c'], { A__c: 'B__c' })).toEqual([['A__c']]);
  });

  it('follows two names swapped, and a chain of them', () => {
    expect(under(['A__c', 'B__c'], [], { A__c: 'B__c', B__c: 'A__c' })).toEqual([
      ['B__c'],
      ['A__c'],
    ]);
    expect(under(['A__c', 'B__c', 'C__c'], [], { A__c: 'B__c', B__c: 'C__c' })).toEqual([
      [],
      ['A__c'],
      ['B__c'],
    ]);
  });

  it('counts no field left out of the run, nor one the source does not hold', () => {
    expect(under(['B__c'], ['A__c', 'B__c'], { A__c: 'B__c' })).toEqual([[]]);
    expect(under(['B__c'], [], { Gone__c: 'B__c' })).toEqual([['B__c']]);
  });

  it('names every field mapped under one name', () => {
    expect(under(['C__c'], [], { B__c: 'C__c', A__c: 'C__c' })).toEqual([['A__c', 'B__c']]);
  });
});
