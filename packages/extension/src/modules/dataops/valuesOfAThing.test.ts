import { describe, expect, it } from 'vitest';

import { redactShortText } from './shortTextRedaction.js';
import { ownNamesLeftIn, ownNamesOf } from './ownNames.js';
import { knownValuesLeftIn, redactText, type KnownValue } from './textRedaction.js';
import { lookedForAlone } from './valuesOfAThing.js';

const named = (first: string, last: string): KnownValue[] => [
  { field: 'FirstName', original: first, masked: 'Alex' },
  { field: 'LastName', original: last, masked: 'Ashbury' },
  { field: 'Department', original: 'Zone Quorvath', masked: 'fake_1' },
];

describe('the values a record is read for by themselves', () => {
  it('are all of them, but the names of a contact typed for a service', () => {
    const [first, last, department] = named('Help', 'Desk');
    const whole = { field: 'SuppliedName', original: 'Front Office', masked: 'fake_2' };
    const alone = (values: KnownValue[]): KnownValue[] => [...lookedForAlone(values).values()];
    expect(alone([first!, last!, department!, whole])).toEqual([department]);
    expect(alone([{ ...last!, original: 'Purchase Order' }])).toEqual([]);
    const someone = named('Rose', 'Price');
    expect(alone(someone)).toEqual(someone);
    // A department called so is no name.
    const other = [{ ...department!, original: 'Help Desk' }];
    expect(alone(other)).toEqual(other);
  });

  it('are looked for as they are written alone, of a company any text says', () => {
    const company = { field: 'Name', original: 'Total', masked: 'Nova Industries' };
    expect([...lookedForAlone([company]).values()]).toEqual([{ ...company, asWritten: true }]);
    const own = { ...company, original: 'Quorvath Reliures' };
    expect([...lookedForAlone([own]).values()]).toEqual([own]);
    // Where its names are looked for by themselves alone, a service's are too.
    const [first, last] = named('Help', 'Desk');
    expect([...lookedForAlone([first!, last!, company], false).values()]).toEqual([
      first,
      last,
      company,
    ]);
    expect([...lookedForAlone([company], false).values()]).toEqual([
      { ...company, asWritten: true },
    ]);
    // The whole name of a person is no company's.
    const person = { ...company, whole: true as const };
    expect([...lookedForAlone([person]).values()]).toEqual([person]);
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
