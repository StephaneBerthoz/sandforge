import { describe, expect, it } from 'vitest';

import { redactShortText } from './shortTextRedaction.js';
import { ownNamesLeftIn, ownNamesOf } from './ownNames.js';
import { knownValuesLeftIn, redactText, type KnownValue } from './textRedaction.js';
import { withoutAThing } from './valuesOfAThing.js';

const named = (first: string, last: string): KnownValue[] => [
  { field: 'FirstName', original: first, masked: 'Alex' },
  { field: 'LastName', original: last, masked: 'Ashbury' },
  { field: 'Department', original: 'Zone Quorvath', masked: 'fake_1' },
];

describe('the values a record is read for by themselves', () => {
  it('are all of them, but the names of a contact typed for a service', () => {
    const [first, last, department] = named('Help', 'Desk');
    const whole = { field: 'SuppliedName', original: 'Front Office', masked: 'fake_2' };
    expect(withoutAThing([first!, last!, department!, whole])).toEqual([department]);
    expect(withoutAThing([{ ...last!, original: 'Purchase Order' }])).toEqual([]);
    const someone = named('Rose', 'Price');
    expect(withoutAThing(someone)).toBe(someone);
    // A department called so is no name.
    const other = [{ ...department!, original: 'Help Desk' }];
    expect(withoutAThing(other)).toBe(other);
  });

  it.each([
    ['Help Desk, open a help desk ticket', 'Alex Ashbury, open a help desk ticket'],
    ['HELP DESK: the Desk needs help', 'Alex Ashbury: the Desk needs help'],
    ['the help desk of Zone Quorvath', 'the help desk of fake_1'],
  ])('leave the words of the service in its own text: %s', (text, written) => {
    const known = named('Help', 'Desk');
    const names = ownNamesOf(known)!;
    const options = { known, names, digest: () => 'a'.repeat(64), machines: true };
    expect(redactText(text, options)).toBe(written);
    expect(redactShortText(text, options)).toBe(written);
    const people = known.slice(0, 2);
    expect(ownNamesLeftIn(text, people, true)).toEqual(text === written ? [] : expect.any(Array));
    expect(ownNamesLeftIn(written, people, true)).toEqual([]);
    expect(knownValuesLeftIn(written, known, true)).toEqual([]);
  });

  it('finds the name a run left in the own text of a service', () => {
    const known = named('Help', 'Desk');
    expect(ownNamesLeftIn('Help Desk called', known, true)).toEqual(known.slice(0, 2));
    expect(ownNamesLeftIn('open a help desk ticket', known, true)).toEqual([]);
  });
});
