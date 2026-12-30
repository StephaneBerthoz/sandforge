import { describe, expect, it } from 'vitest';

import type { FieldTakes, RuleOnItsField } from './fieldTakes.js';
import { layoutOf, ValuesApart } from './valuesApart.js';
import { isFictional } from '../../test/numberFields.js';

const KEY = 'k'.repeat(64);

function rule(takes: FieldTakes, method: RuleOnItsField['method'] = 'mask'): RuleOnItsField {
  return {
    objectApiName: 'Contact',
    fieldApiName: 'Passport__c',
    method,
    config: {},
    takes: { type: 'string', ...takes },
  };
}

const passport = (n: number): string => `PP75W${String(n).padStart(4, '0')}`;

/** Two hundred passport numbers, one update's. */
const READ = Array.from({ length: 200 }, (_, i) => passport(i));

const lower = (values: readonly unknown[]): string[] =>
  values.map((value) => String(value).toLowerCase());

describe('values kept apart where the org holds a field unique', () => {
  it('gives the first record what the method writes, and every other a value of its own', () => {
    const apart = new ValuesApart(KEY);
    const on = rule({ unique: true, length: 20 });
    const written = READ.map((read) => apart.of(on, read, '*********'));

    expect(written[0]).toBe('*********');
    expect(new Set(lower(written)).size).toBe(READ.length);
    for (const value of written.slice(1)) expect(value).toMatch(/^[a-z0-9]{20}$/);
    expect(apart.said()).toEqual([
      {
        objectApiName: 'Contact',
        fieldApiName: 'Passport__c',
        method: 'mask',
        why: 'repeats',
        records: 199,
        methods: ['nullify', 'fake'],
      },
    ]);
  });

  it('counts two values that differ by case alone as one, which the org refuses as one', () => {
    const apart = new ValuesApart(KEY);
    const on = rule({ unique: true, length: 20 }, 'constant');

    expect(apart.of(on, 'one', 'Masked')).toBe('Masked');
    expect(apart.of(on, 'two', 'MASKED')).toMatch(/^[a-z0-9]{20}$/);
  });

  it('gives the same record the same value again, and in another run of the same key', () => {
    const on = rule({ unique: true, length: 20 });
    const run = (): unknown[] => {
      const apart = new ValuesApart(KEY);
      return READ.map((read) => apart.of(on, read, '*'));
    };
    const apart = new ValuesApart(KEY);
    const once = READ.map((read) => apart.of(on, read, '*'));

    expect(READ.map((read) => apart.of(on, read, '*'))).toEqual(once);
    expect(run()).toEqual(once);
    expect(new ValuesApart('another key').madeUp(on, READ[1])).not.toBe(once[1]);
  });

  it('holds every value to the length of the field, however short', () => {
    for (const length of [2, 3, 5, 11, 15, 16, 40]) {
      const apart = new ValuesApart(KEY);
      const on = rule({ unique: true, length });
      const written = READ.map((read) => apart.of(on, read, '*'.repeat(Math.min(length, 9))));
      expect(new Set(lower(written)).size).toBe(READ.length);
      expect(written.every((value) => String(value).length <= length)).toBe(true);
    }
  });

  it('empties a field with no value left, and leaves what the method writes where the org requires one', () => {
    const digits = Array.from({ length: 60 }, (_, i) => `n${i}`);
    const full = (takes: FieldTakes): unknown[] => {
      const apart = new ValuesApart(KEY);
      return digits.map((read) => apart.of(rule({ unique: true, length: 1, ...takes }), read, '*'));
    };

    const written = full({});
    const given = written.filter((value) => value !== null);
    expect(new Set(given).size).toBe(given.length);
    expect(given.length).toBeGreaterThan(20);
    expect(written).toContain(null);
    expect(full({ required: true })).not.toContain(null);
  });

  it('writes an address no mail reaches in an email field, and a number in a number field', () => {
    const apart = new ValuesApart(KEY);
    const email = rule({ unique: true, type: 'email', length: 80 });
    apart.of(email, 'jane@acme.example', 'x@example.invalid');
    expect(apart.of(email, 'john@acme.example', 'x@example.invalid')).toMatch(
      /^[a-z0-9]{20}@example\.invalid$/,
    );

    const number = rule({ unique: true, type: 'double', digits: 16 }, 'fake');
    const read = READ.map((_, i) => 987_654_321 + i);
    const written = read.map((value) => apart.of(number, value, `fake_${value}`));
    expect(new Set(written).size).toBe(read.length);
    expect(written.every((value) => Number.isInteger(value))).toBe(true);
    // As many digits as the number read, which a rule on them may count.
    expect(written.every((value) => String(value).length === 9)).toBe(true);
    // A rule that writes no number in a number field did not repeat one.
    expect(apart.said().map(({ fieldApiName, records }) => [fieldApiName, records])).toEqual([
      ['Passport__c', 1],
    ]);
  });

  it('never writes the value it replaces', () => {
    for (let n = 0; n < 300; n++) {
      const apart = new ValuesApart(`key ${n}`);
      const read = 'abcdefghijklmnopqrstuvwxyz0123456789'[n % 36];
      expect(apart.madeUp(rule({ unique: true, length: 1 }), read.toUpperCase())).not.toBe(read);
    }
  });

  it('makes up another value for each attempt', () => {
    const apart = new ValuesApart(KEY);
    const on = rule({ unique: true, length: 20 });
    const tries = [0, 1, 2].map((attempt) => apart.madeUp(on, READ[0], attempt));
    expect(new Set(tries).size).toBe(3);
  });

  it('writes one in the layout of the value it replaces when asked, an address where no mail reaches it', () => {
    const apart = new ValuesApart(KEY);
    const on = rule({ unique: true, length: 40 });
    const like = (read: string, attempt = 0) => apart.madeUp(on, read, attempt, true);

    const written = READ.map((read) => like(read));
    expect(written.every((value) => /^[A-Z]{2}\d{2}[A-Z]\d{4}$/.test(String(value)))).toBe(true);
    expect(new Set(lower(written)).size).toBe(READ.length);
    expect(written.some((value, i) => value === READ[i])).toBe(false);
    expect(like('Zoë-Ann 12 / b')).toMatch(/^[A-Z][a-z]{2}-[A-Z][a-z]{2} \d{2} \/ [a-z]$/);
    expect(like('jane.doe@acme.example')).toMatch(/^[a-z]{4}\.[a-z]{3}@example\.invalid$/);
    // No letter and no digit: there is nothing to draw.
    expect(like('---')).toBeUndefined();
    // Asked again: the letters a number opens with stay, its digits do not; a name's go.
    expect(like('BE 0123-456-789', 1)).toMatch(/^BE \d{4}-\d{3}-\d{3}$/);
    expect(like('BE 0123-456-789', 1)).not.toBe('BE 0123-456-789');
    expect(like('Doe 1980', 1)).not.toMatch(/^Doe/);
    expect(like('Dupont123456', 1)).not.toMatch(/^Dup/);
    // Under a number's own count of digits, and no field's most.
    const number = rule({ unique: true, type: 'double', digits: 16 });
    expect(String(apart.madeUp(number, 4321, 0, true))).toMatch(/^[1-9]\d{3}$/);
    expect(String(apart.madeUp(number, 4321))).toHaveLength(15);
  });

  it('gives a text longer than its field another that fits, unique or not', () => {
    const apart = new ValuesApart(KEY);
    const digest = `sha256:${'a'.repeat(32)}`;
    expect(apart.of(rule({ length: 20 }, 'hash'), READ[0], digest)).toMatch(/^[a-z0-9]{20}$/);
    expect(apart.of(rule({ length: 20, unique: true }, 'hash'), READ[1], digest)).toMatch(
      /^[a-z0-9]{20}$/,
    );
    expect(apart.said()).toMatchObject([{ method: 'hash', why: 'too-long', records: 2 }]);
  });

  it('leaves any other field what the method writes, repeated as it is', () => {
    const apart = new ValuesApart(KEY);
    for (const read of READ) {
      expect(apart.of(rule({ length: 20 }), read, '***')).toBe('***');
      expect(apart.of(rule({ length: 20, externalId: true }), read, '***')).toBe('***');
      expect(apart.of({ ...rule({}), takes: undefined }, read, '***')).toBe('***');
      // Empty, a value repeats without a refusal; a checkbox and a list have none of their own.
      expect(apart.of(rule({ unique: true }), read, null)).toBeNull();
      expect(apart.of(rule({ unique: true }), read, '')).toBe('');
      expect(apart.of(rule({ unique: true, type: 'picklist' }), read, 'Other')).toBe('Other');
    }
    expect(apart.said()).toEqual([]);
  });

  it('keeps an External ID apart in a run that masks everything, two records of one value alike', () => {
    const apart = new ValuesApart(KEY);
    const on = rule({ externalId: true, length: 20 });
    const [first, second, again] = ['a', 'b', 'b'].map((read) => apart.of(on, read, '***', true));
    expect(first).toBe('***');
    expect(second).not.toBe('***');
    expect(again).toBe(second);
  });

  it('does not count a record made up ahead of its turn twice', () => {
    const apart = new ValuesApart(KEY);
    const on = rule({ unique: true, length: 20 });
    apart.of(on, READ[0], '*');
    const ahead = apart.of(on, READ[1], '*', false, false);
    expect(apart.of(on, READ[1], '*')).toBe(ahead);
    expect(apart.said()).toMatchObject([{ records: 1 }]);
  });

  it('remembers no more values of a field than it is told', () => {
    const apart = new ValuesApart(KEY, 10);
    const on = rule({ unique: true, length: 20 }, 'fake');
    for (const read of READ) apart.of(on, read, `fake_${read}`);
    // Past the values it remembers, one it does not is still written as the method gives it.
    expect(apart.of(on, 'last', 'fake_last')).toBe('fake_last');
    expect(apart.of(on, 'last', `fake_${READ[0]}`)).not.toBe(`fake_${READ[0]}`);
  });
});

describe("a person's number held as a number", () => {
  const on = (fieldApiName: string, takes: FieldTakes): RuleOnItsField => ({
    ...rule({}, 'fake'),
    fieldApiName,
    takes: { type: 'double', ...takes },
  });

  it('takes a made-up one, the same for the same number in every field of the run', () => {
    const apart = new ValuesApart(KEY);
    const mobile = apart.personalNumber(on('Mobile__c', { digits: 18 }), 33_612_345_678);
    expect(isFictional(mobile)).toBe(true);
    const lead = { ...on('Telephone__c', { digits: 18 }), objectApiName: 'Lead' };
    // As a bulk read gives it: the same number.
    for (const read of ['33612345678.0', '3.3612345678E10']) {
      expect(apart.personalNumber(lead, read)).toBe(mobile);
    }
    expect(new ValuesApart('another key').personalNumber(lead, 33_612_345_678)).not.toBe(mobile);
  });

  it('is never the one read, where a rare draw gives it', () => {
    const on3 = on('SSN__c', { digits: 1 });
    for (let held = 1; held < 10; held++) {
      for (let run = 0; run < 40; run++) {
        const written = new ValuesApart(`${KEY}${run}`).personalNumber(on3, held);
        expect(written).not.toBe(held);
        expect(String(written)).toMatch(/^[1-9]$/);
      }
    }
  });

  it('leaves a 0, which is no number of anyone', () => {
    const apart = new ValuesApart(KEY);
    for (const read of [0, '0', '0.0']) {
      expect(apart.personalNumber(on('Mobile__c', { digits: 18 }), read)).toBe(0);
      expect(apart.personalNumber(on('NIR__c', { digits: 18, required: true }), read)).toBe(0);
    }
  });

  it('has no more digits than the field takes, a card of sixteen among them', () => {
    const apart = new ValuesApart(KEY);
    const card = on('Card_Number__c', { digits: 16 });
    for (let i = 0; i < 2_000; i++) {
      const written = apart.personalNumber(card, 4_111_111_111_110_000 + i) ?? 0;
      expect(BigInt(written).toString()).toHaveLength(16);
    }
  });

  it('is given to no two records of a unique field, which is emptied once none is left', () => {
    const apart = new ValuesApart(KEY);
    const unique = on('Mobile__c', { digits: 18, unique: true });
    const written = Array.from({ length: 12_000 }, (_, i) =>
      apart.personalNumber(unique, 33_612_000_000 + i),
    );
    const given = written.filter((value) => value !== null);
    expect(new Set(given).size).toBe(given.length);
    expect(given.every(isFictional)).toBe(true);
    expect(given.length).toBeGreaterThan(9_000);
    expect(given.length).toBeLessThanOrEqual(10_000);
  });

  it('is never empty where the org requires one, no number for fiction left or fitting', () => {
    const apart = new ValuesApart(KEY);
    const required = on('Mobile__c', { digits: 18, unique: true, required: true });
    const written = Array.from({ length: 12_000 }, (_, i) =>
      apart.personalNumber(required, 33_612_000_000 + i),
    );
    expect(written.every((value) => typeof value === 'number')).toBe(true);
    expect(new Set(written).size).toBe(written.length);

    const short = on('Mobile__c', { digits: 8 });
    expect(apart.personalNumber(short, 12_345_678)).toBeNull();
    const kept = apart.personalNumber(on('Mobile__c', { digits: 8, required: true }), 12_345_678);
    expect(String(kept)).toHaveLength(8);
    expect(kept).not.toBe(12_345_678);
  });

  it('keeps an External ID apart in a run that masks everything', () => {
    const apart = new ValuesApart(KEY);
    const key = on('NIR__c', { digits: 1, externalId: true });
    const written = [1, 2, 3, 4, 5, 6, 7, 8].map((held) => apart.personalNumber(key, held, true));
    const given = written.filter((value) => value !== null);
    expect(new Set(given).size).toBe(given.length);
  });

  it('is another at each attempt, where the org refused the one before', () => {
    const apart = new ValuesApart(KEY);
    const nir = on('NIR__c', { digits: 15 });
    const written = [0, 1, 2, 3].map((n) =>
      apart.personalNumber(nir, 185_077_512_345_678, false, n),
    );
    expect(new Set(written).size).toBe(4);
  });

  it('is said of no count, no amount, no text and no empty field', () => {
    const apart = new ValuesApart(KEY);
    for (const name of ['Phone_Count__c', 'Mobile_Usage__c', 'Passport_Fee__c', 'Amount__c']) {
      expect(apart.personalNumber(on(name, { digits: 18 }), 33_612_345_678), name).toBeUndefined();
    }
    const mobile = on('Mobile__c', { digits: 18 });
    for (const read of [null, undefined, '', true, 'see Rémi']) {
      expect(apart.personalNumber(mobile, read), String(read)).toBeUndefined();
    }
    for (const type of ['string', 'phone', 'currency', 'percent']) {
      expect(apart.personalNumber(on('Mobile__c', { type }), 33_612_345_678), type).toBeUndefined();
    }
  });
});

describe('the layout of a value', () => {
  it('keeps what is no letter and no digit, and the letters a number opens with when asked', () => {
    expect(layoutOf('OLD-0012')).toBe('AAA-9999');
    expect(layoutOf('FR 12 345678a')).toBe('AA 99 999999a');
    expect(layoutOf('FR 12 345678a', true)).toBe('FR 99 999999a');
    expect(layoutOf(987654321)).toBe('999999999');
    // A text has a layout of its own: none is told of it.
    expect(layoutOf('A sentence of more than forty characters.')).toBe('');
  });
});
