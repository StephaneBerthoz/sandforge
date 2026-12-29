import { describe, it, expect } from 'vitest';
import { nameKeyOf } from '../dataops/runFullNames.js';
import { aloneKeyOf, PeopleOfTheRun } from './peopleOfTheRun.js';

const CONTACT = '003000000000001AAA';
const OTHER = '003000000000002AAA';
const CASE = { Id: '500000000000001AAA', ContactId: CONTACT };

/** The people of a run, `Will Müller` and `Mark Stone` among them. */
const people = (everything = true): PeopleOfTheRun => {
  const run = new PeopleOfTheRun(everything);
  run.addPerson(CONTACT, 'Will', 'Müller');
  run.addPerson(OTHER, 'Mark', 'Stone');
  return run;
};
const key = (name: string): string => nameKeyOf(name) ?? '';

describe('PeopleOfTheRun', () => {
  it('finds a person whose first name is a verb as the run finds them, in any case and either order', () => {
    const run = people();

    for (const text of ['Seen with will müller', 'WILL MULLER called', 'Müller, Will']) {
      expect([...run.foundIn(text)]).toContain(key('Will Müller'));
    }
    expect([...run.foundIn('The invoice will follow')]).toEqual([]);
  });

  it('finds a first name alone in the texts about its person, and nowhere else', () => {
    const run = new PeopleOfTheRun(true);
    run.addPerson(CONTACT, 'Marie', 'Dupont');

    expect([...run.foundIn('Call Marie tomorrow', CASE)]).toEqual([aloneKeyOf('Marie')]);
    expect(run.foundIn('Call Marie tomorrow', { Id: CASE.Id, ContactId: OTHER }).size).toBe(0);
    expect(run.foundIn('Call Marie tomorrow').size).toBe(0);
  });

  it('gives apart the words that may be a name or a sentence, which the run leaves', () => {
    const run = people();
    const text = 'please mark stone as delivered';

    expect(run.foundIn(text).size).toBe(0);
    expect([...run.doubtsIn(text)]).toEqual([key('Mark Stone')]);
    expect(run.doubtsIn('Delivered on Monday').size).toBe(0);
  });

  it('looks in a run of the mode standard for a full name as it is written alone, and doubts nothing', () => {
    const run = people(false);

    expect([...run.foundIn('Seen with Will Müller')]).toEqual([key('Will Müller')]);
    expect(run.foundIn('Müller, Will').size).toBe(0);
    expect(run.doubtsIn('please mark stone as delivered').size).toBe(0);
  });

  it('finds whoever wrote in in the texts about their message, and gives them apart in the others', () => {
    const run = new PeopleOfTheRun(true);
    const message = { ...CASE, SuppliedName: 'Lena Brandt', SuppliedEmail: 'office@example.com' };
    run.addWholeOf(message, 'SuppliedName');
    const text = 'Lena Brandt asked for a copy';
    const other = { Id: '500000000000002AAA' };

    expect(run.sendersApart).toBe(1);
    expect([...run.foundIn(text, message)]).toContain(key('Lena Brandt'));
    expect(run.foundIn(text, other).size).toBe(0);
    expect([...run.sendersApartIn(text, other)]).toEqual([key('Lena Brandt')]);
    expect(run.sendersApartIn(text, message).size).toBe(0);
  });

  it('finds past the most people it takes the full name in its order', () => {
    const run = new PeopleOfTheRun(true, 1);
    run.addPerson(CONTACT, 'Will', 'Müller');
    run.addPerson(OTHER, 'Marie', 'Dupont');

    expect([...run.foundIn('Marie Dupont called')]).toContain(key('Marie Dupont'));
    expect(run.has(key('Marie Dupont'))).toBe(true);
    // Four names: two of the people, and a first name for each.
    expect(run.size).toBe(4);
  });

  it('takes no name of one word', () => {
    const run = new PeopleOfTheRun(true);

    expect(run.addPerson(CONTACT, '', 'Dupont')).toBeUndefined();
    run.addWhole(OTHER, 'Dupont');
    expect(run.foundIn('Dupont called').size).toBe(0);
  });
});
