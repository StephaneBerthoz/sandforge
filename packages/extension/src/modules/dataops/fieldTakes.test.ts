import { describe, expect, it } from 'vitest';

import { holdsNumber, holdsText, takesOf } from './fieldTakes.js';

describe('what a describe says of the values a field takes', () => {
  it('keeps its type, its room and whether two records may hold one value', () => {
    expect(
      takesOf({ type: 'String', length: 20, unique: true, externalId: true, nillable: false }),
    ).toEqual({
      takes: { type: 'string', length: 20, unique: true, externalId: true, required: true },
    });
    expect(takesOf({ type: 'string', length: 255, unique: false, nillable: true })).toEqual({
      takes: { type: 'string', length: 255 },
    });
  });

  it('counts the digits a number takes before its decimals, whichever way the org gives them', () => {
    expect(takesOf({ type: 'int', length: 0, digits: 9 })).toEqual({
      takes: { type: 'int', digits: 9 },
    });
    expect(takesOf({ type: 'double', length: 0, digits: 0, precision: 18, scale: 2 })).toEqual({
      takes: { type: 'double', digits: 16 },
    });
    expect(
      takesOf({ type: 'string', length: 9, digits: 0, precision: 0 }).takes,
    ).not.toHaveProperty('digits');
  });

  it('says nothing of a field the describe says nothing of', () => {
    expect(takesOf({})).toEqual({});
  });

  it('tells a text from a number, a date and a value picked from a list', () => {
    expect(['string', 'Email', 'phone', 'url', 'textarea', undefined].every(holdsText)).toBe(true);
    expect(['date', 'picklist', 'double', 'boolean'].some((type) => holdsText(type))).toBe(false);
    expect(['int', 'Double', 'currency', 'percent', 'long'].every(holdsNumber)).toBe(true);
    expect(['string', 'date', undefined].some(holdsNumber)).toBe(false);
  });
});
