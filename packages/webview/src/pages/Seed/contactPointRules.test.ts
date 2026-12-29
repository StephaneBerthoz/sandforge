import { describe, expect, it } from 'vitest';
import type { SeedContactPointRule } from '@sandforge/shared';
import { rulesMet, writesContactPoints, writtenBy } from './contactPointRules';
import type { ContactPointsObject } from './templateContactPoints';

const rule = (over: Partial<SeedContactPointRule> = {}): SeedContactPointRule => ({
  objectApiName: 'Contact',
  name: 'Email_Format',
  message: '',
  reads: ['Email'],
  ...over,
});

const contacts = (
  fieldRules: ContactPointsObject['fieldRules'],
  rows?: ContactPointsObject['rows'],
): ContactPointsObject[] => [{ objectApiName: 'Contact', fieldRules, ...(rows ? { rows } : {}) }];

const DRAWN = contacts([{ fieldApiName: 'Email', ruleType: 'faker', config: {} }]);
const SET = contacts([
  { fieldApiName: 'Email', ruleType: 'static', config: { staticValue: 'jane@acme.com' } },
]);

describe('rulesMet', () => {
  it('names a rule that reads a field the run draws, or a row gives, and none for one it leaves empty', () => {
    expect(rulesMet([rule()], writtenBy(DRAWN, false))).toEqual([rule()]);
    expect(
      rulesMet(
        [rule()],
        writtenBy(contacts([], [{ key: 'c1', values: { Email: 'a@b.example' } }]), false),
      ),
    ).toHaveLength(1);

    const empty = contacts([
      { fieldApiName: 'LastName', ruleType: 'faker', config: {} },
      { fieldApiName: 'Email', ruleType: 'static', config: {} },
    ]);
    expect(rulesMet([rule()], writtenBy(empty, false))).toEqual([]);
    expect(rulesMet([rule({ objectApiName: 'Lead' })], writtenBy(DRAWN, false))).toEqual([]);
  });

  it('names a field the org requires, which the run fills with no rule of its template', () => {
    const met = rulesMet(
      [rule({ reads: ['Mail__c', 'Phone'], required: ['Mail__c'] })],
      writtenBy(DRAWN, false),
    );
    expect(met.map(({ reads }) => reads)).toEqual([['Mail__c']]);
  });

  it('names no rule for an address the run writes as the template holds it', () => {
    expect(rulesMet([rule()], writtenBy(SET, false))).toHaveLength(1);
    expect(rulesMet([rule({ required: ['Email'] })], writtenBy(SET, true))).toEqual([]);
    // What the run draws stays unreachable whatever is kept.
    expect(rulesMet([rule()], writtenBy(DRAWN, true))).toHaveLength(1);
  });

  it('reads each entry of an object given twice: what one keeps or leaves empty, the other may draw', () => {
    const none = contacts([{ fieldApiName: 'LastName', ruleType: 'faker', config: {} }]);
    expect(rulesMet([rule()], writtenBy([...DRAWN, ...none], false))).toHaveLength(1);
    expect(rulesMet([rule()], writtenBy([...DRAWN, ...SET], true))).toHaveLength(1);
    expect(rulesMet([rule()], writtenBy([...none, ...SET], true))).toEqual([]);
  });
});

describe('writesContactPoints', () => {
  it('tells a run that writes an email or a phone from one that writes neither', () => {
    expect(writesContactPoints(writtenBy(DRAWN, false))).toBe(true);
    expect(writesContactPoints(writtenBy(SET, true))).toBe(false);
    expect(writesContactPoints([{ objectApiName: 'Contact', fields: ['Courriel__c'] }])).toBe(true);
    expect(writesContactPoints([{ objectApiName: 'Account', fields: ['Name', 'Site'] }])).toBe(
      false,
    );
  });

  it('tells it by the type the org gives a field, before its name', () => {
    const drawn = contacts([
      { fieldApiName: 'Direct_Line__c', ruleType: 'faker', config: {} },
      { fieldApiName: 'Mobile_Users__c', ruleType: 'random', config: {} },
    ]);
    const described = (type: string) => [
      {
        objectApiName: 'Contact',
        fields: [
          { name: 'Direct_Line__c', type },
          { name: 'Mobile_Users__c', type: 'double' },
        ],
      },
    ];
    expect(writesContactPoints(writtenBy(drawn, false, described('phone')))).toBe(true);
    expect(writesContactPoints(writtenBy(drawn, false, described('string')))).toBe(false);
  });
});
