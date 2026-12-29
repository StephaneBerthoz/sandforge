import { describe, expect, it } from 'vitest';
import type { FieldToLeaveOut } from '../../../core/common/refusedFields.js';
import { isReservedEmailDomain, isReservedPhone } from '../../seed/LocaleData.js';
import {
  NEUTRALIZED_ADDRESS,
  PHONE_FORMS,
  contactPointRuleWords,
  contactPointsReadBy,
  drawnFieldsOf,
  formsOutcome,
  holdsSomethingUnreachable,
  keyShortAddressOf,
  nextForms,
  otherFormsOf,
  refusedFormsLines,
  unreachableRuleLines,
  type FormsTried,
  type UnreachableField,
} from './contactPointForms.js';

/** The commonest email format rule of Salesforce orgs: a top-level domain of two to four letters. */
const EMAIL_RULE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,4}$/;

/** A phone rule that wants a `+`, a `(` and a `)`. */
const PHONE_RULE = (value: string): boolean =>
  value.startsWith('+') && value.includes('(') && value.includes(')');

/** A strict form of it: `+xx(0)` and nine digits. */
const STRICT_PHONE_RULE = /^\+\d{2}\(0\)\d{9}$/;

/** The domain of an address. */
const domainOf = (address: string): string => address.slice(address.lastIndexOf('@') + 1);

/** A validation rule's refusal of a field, as `refusedFields` gives it. */
const ruleRefused = (field: string): FieldToLeaveOut => ({
  field,
  refusedBy: 'validation-rule',
  reason: `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${field} is not in the expected format`,
});

/** The contact's fields a run makes unreachable. */
const CONTACT_POINTS: Record<string, UnreachableField> = {
  email: { kind: 'email', maxLength: 80 },
  phone: { kind: 'phone', maxLength: 40 },
};
const fieldOf = (field: string): UnreachableField | undefined =>
  CONTACT_POINTS[field.toLowerCase()];

describe('otherFormsOf — an address', () => {
  it('puts an address under .test in place of .invalid, which the commonest format rule takes', () => {
    const forms = otherFormsOf('email', 'jane@acme.com.invalid');

    expect(forms).toEqual(['jane@acme.com.test']);
    expect(EMAIL_RULE.test('jane@acme.com.invalid')).toBe(false);
    expect(EMAIL_RULE.test(forms[0])).toBe(true);
  });

  it('keeps every form unreachable: a reserved domain, never one somebody may hold', () => {
    for (const first of [
      'jane@acme.com.invalid',
      'user-1a2b3c4d@example.invalid',
      'ana@entreprise.example',
      'ana@example.com',
    ]) {
      for (const form of otherFormsOf('email', first)) {
        expect(isReservedEmailDomain(domainOf(form))).toBe(true);
        expect(form.endsWith('.test')).toBe(true);
      }
    }
  });

  it('tries one form of an address, and none of one already under .test or one somebody may hold', () => {
    expect(otherFormsOf('email', 'jane@acme.com.test')).toEqual([]);
    expect(otherFormsOf('email', 'jane@acme.com')).toEqual([]);
  });

  it('keeps the form within 80 characters, and within the field', () => {
    const local = 'a'.repeat(60);
    expect(otherFormsOf('email', `${local}@acme.com.invalid`)).toEqual([`${local}@acme.com.test`]);
    expect(otherFormsOf('email', 'ana@example.com', 18)).toEqual([]);
    for (const form of otherFormsOf('email', `${'b'.repeat(66)}@acme.invalid`)) {
      expect(form.length).toBeLessThanOrEqual(80);
    }
  });

  it('puts each address of a text under .test, its other words kept', () => {
    expect(otherFormsOf('email', 'Assistant: ana@acme.com.invalid (mornings)')).toEqual([
      'Assistant: ana@acme.com.test (mornings)',
    ]);
  });
});

describe('otherFormsOf — a phone number', () => {
  it('writes the same fictional number in three other layouts, the first with (0) after +33', () => {
    const forms = otherFormsOf('phone', '+33 6 39 98 12 34');

    expect(forms).toEqual(['+33 (0)6 39 98 12 34', '+33(0)639981234', '+33639981234']);
    expect(forms).toHaveLength(PHONE_FORMS);
  });

  it('meets a rule that wants +, ( and ) at the first form, and its strict shape at the second', () => {
    const forms = otherFormsOf('phone', '+33 6 39 98 12 34');

    expect(PHONE_RULE('+33 6 39 98 12 34')).toBe(false);
    expect(PHONE_RULE(forms[0])).toBe(true);
    expect(STRICT_PHONE_RULE.test(forms[0])).toBe(false);
    expect(STRICT_PHONE_RULE.test(forms[1])).toBe(true);
  });

  it('keeps every form in the range kept for fiction, whatever the layout it starts from', () => {
    for (const first of ['+33 6 39 98 12 34', '06.39.98.12.34', '+3363998 1234', '0639981234']) {
      const forms = otherFormsOf('phone', first);
      expect(forms.length).toBeGreaterThan(0);
      for (const form of forms) {
        expect(isReservedPhone(form)).toBe(true);
        expect(form.replace(/\D/g, '').endsWith('639981234')).toBe(true);
      }
    }
  });

  it('leaves out the layout the value already has', () => {
    expect(otherFormsOf('phone', '+33639981234')).toEqual([
      '+33 (0)6 39 98 12 34',
      '+33(0)639981234',
    ]);
  });

  it("writes a seed's numbers of another country in that country's range", () => {
    const forms = otherFormsOf('phone', '+1 212-555-0123');

    expect(forms).toEqual(['+1 (212) 5550123', '+1(212)5550123', '+12125550123']);
    for (const form of forms) expect(isReservedPhone(form, 'en_US')).toBe(true);
  });

  it('gives no form to a number somebody may hold, nor to one the field cannot take', () => {
    expect(otherFormsOf('phone', '+33 1 23 45 67 89')).toEqual([]);
    expect(otherFormsOf('phone', '+33 6 39 98 12 34', 12)).toEqual(['+33639981234']);
  });

  it('writes each fictional number of a text in its next layout, a try at a time', () => {
    expect(otherFormsOf('phone', 'Mobile +33 6 39 98 12 34, evenings')).toEqual([
      'Mobile +33 (0)6 39 98 12 34, evenings',
      'Mobile +33(0)639981234, evenings',
      'Mobile +33639981234, evenings',
    ]);
  });
});

describe('nextForms', () => {
  it('gives a refused email and phone their next form, and leaves out a field that is no contact point', () => {
    const tried: FormsTried = new Map();
    const step = nextForms(
      [ruleRefused('Email'), ruleRefused('Phone'), ruleRefused('Title')],
      { Email: 'jane@acme.com.invalid', Phone: '+33 6 39 98 12 34', Title: 'Ms' },
      fieldOf,
      tried,
    );

    expect(step.forms).toEqual({ Email: 'jane@acme.com.test', Phone: '+33 (0)6 39 98 12 34' });
    expect(step.leftOut.map((f) => f.field)).toEqual(['Title']);
  });

  it('climbs the ladder of a field refused again, from the value first sent, then leaves it out', () => {
    const tried: FormsTried = new Map();
    let payload: Record<string, unknown> = { Phone: '+33 6 39 98 12 34' };
    const sent: string[] = [];
    for (let attempt = 0; attempt < PHONE_FORMS; attempt++) {
      const step = nextForms([ruleRefused('Phone')], payload, fieldOf, tried);
      expect(step.leftOut).toEqual([]);
      payload = { ...payload, ...step.forms };
      sent.push(String(payload.Phone));
    }
    const last = nextForms([ruleRefused('Phone')], payload, fieldOf, tried);

    expect(sent).toEqual(['+33 (0)6 39 98 12 34', '+33(0)639981234', '+33639981234']);
    expect(last.forms).toEqual({});
    expect(last.leftOut.map((f) => f.field)).toEqual(['Phone']);
  });

  it('tries an address under .test once, and then leaves it out', () => {
    const tried: FormsTried = new Map();
    const first = nextForms(
      [ruleRefused('Email')],
      { Email: 'jane@acme.com.invalid' },
      fieldOf,
      tried,
    );
    const second = nextForms([ruleRefused('Email')], { ...first.forms }, fieldOf, tried);

    expect(first.forms).toEqual({ Email: 'jane@acme.com.test' });
    expect(second.forms).toEqual({});
    expect(second.leftOut.map((f) => f.field)).toEqual(['Email']);
  });

  it('gives no other form to a field a restricted picklist or a lookup filter refused', () => {
    const step = nextForms(
      [{ field: 'Phone', refusedBy: 'restricted-picklist', reason: 'refused' }],
      { Phone: '+33 6 39 98 12 34' },
      fieldOf,
      new Map(),
    );

    expect(step.forms).toEqual({});
    expect(step.leftOut).toHaveLength(1);
  });

  it('gives no other form to a contact point the run did not make unreachable', () => {
    const step = nextForms(
      [ruleRefused('Email'), ruleRefused('Phone')],
      { Email: 'jane@acme.com', Phone: '+33 1 23 45 67 89' },
      fieldOf,
      new Map(),
    );

    expect(step.forms).toEqual({});
    expect(step.leftOut.map((f) => f.field)).toEqual(['Email', 'Phone']);
  });
});

describe('formsOutcome', () => {
  it('counts a field sent under another form and one the row went without', () => {
    const tried: FormsTried = new Map([
      ['Email', { first: 'jane@acme.com.invalid', tried: 1 }],
      ['Phone', { first: '+33 6 39 98 12 34', tried: 3 }],
    ]);

    expect(formsOutcome(tried, [{ field: 'Phone' }, { field: 'Title' }], fieldOf)).toEqual([
      { field: 'Email', kind: 'email', how: 'otherForm' },
      { field: 'Phone', kind: 'phone', how: 'withoutField' },
    ]);
  });
});

describe('contactPointsReadBy and contactPointRuleWords', () => {
  const fields = [
    { name: 'Email', kind: 'email' as const },
    { name: 'Phone', kind: 'phone' as const },
  ];

  it('names the fields a rule reads that the run makes unreachable, whatever the case the formula spells them in', () => {
    expect(contactPointsReadBy(['email', 'LastName', 'PHONE'], fields)).toEqual([
      { field: 'Email', kind: 'email' },
      { field: 'Phone', kind: 'phone' },
    ]);
    expect(contactPointsReadBy(['LastName'], fields)).toEqual([]);
    expect(contactPointsReadBy(undefined, fields)).toEqual([]);
  });

  it('says what the run does when such a rule refuses: other forms, then without the field', () => {
    expect(contactPointRuleWords([{ field: 'Email', kind: 'email' }])).toBe(
      'reads Email, which the run writes unreachable: refused, a row goes again with another ' +
        'unreachable form — an address once under .test — then without the field, unless the target requires it',
    );
    expect(contactPointRuleWords([])).toBe('');
    expect(contactPointRuleWords([], 'LastName')).toBe('');
  });

  it('says it goes without the field the rule shows its error on before those the rule reads', () => {
    expect(contactPointRuleWords([{ field: 'Email', kind: 'email' }], 'LastName')).toBe(
      'reads Email, which the run writes unreachable: refused, a row goes again with another ' +
        'unreachable form — an address once under .test — then without LastName, then without ' +
        'Email, unless the target requires it',
    );
    const both = [
      { field: 'Email', kind: 'email' as const },
      { field: 'Phone', kind: 'phone' as const },
    ];
    expect(contactPointRuleWords(both, 'LastName')).toMatch(
      / — then without LastName, then without Email, Phone, except one the target requires$/,
    );
    // Shown on one it reads, it is as a rule shown on none.
    expect(contactPointRuleWords(both, 'Phone')).toBe(contactPointRuleWords(both));
  });
});

describe('holdsSomethingUnreachable', () => {
  it('tells an address or a number nobody holds, alone or among others, from any other value', () => {
    for (const value of [
      'jane@acme.com.invalid',
      'a@acme.com.invalid; b@acme.com.invalid',
      '+33 6 39 98 12 34',
    ]) {
      expect(holdsSomethingUnreachable(value)).toBe(true);
    }
    for (const value of ['jane@acme.com', '+33 1 23 45 67 89', 'Acme', '', 42, null]) {
      expect(holdsSomethingUnreachable(value)).toBe(false);
    }
  });
});

describe('drawnFieldsOf and unreachableRuleLines', () => {
  it('finds the fields a seed drew unreachable and names the rules that read them, and no other', () => {
    const fields = drawnFieldsOf([
      { LastName: 'Roe', Email: 'ana@courriel.test', Phone: '+33 6 39 98 00 01' },
      { LastName: 'Doe', Email: 'jane@acme.com', Phone: null, Fax: '+33 1 23 45 67 89' },
    ]);

    expect(fields).toEqual([
      { name: 'Email', kind: 'email' },
      { name: 'Phone', kind: 'phone' },
    ]);
    expect(
      unreachableRuleLines(
        [
          { name: 'Phone_Format', reads: ['Phone'] },
          { name: 'Fax_Format', reads: ['Fax'] },
          { name: 'Unread' },
        ],
        fields,
      ),
    ).toEqual([
      'validation rule Phone_Format reads Phone, which the run writes unreachable: refused, a ' +
        'row goes again with another unreachable form — a phone number in up to 3 other ' +
        'layouts of the same fictional number — then without the field, unless the target requires it',
    ]);
  });
});

describe('refusedFormsLines', () => {
  it('says, field by field, the rows written under another form and those written without the field', () => {
    expect(
      refusedFormsLines({
        refusedForms: [
          {
            objectApiName: 'Contact',
            field: 'Email',
            kind: 'email',
            otherForm: 1,
            withoutField: 0,
          },
          {
            objectApiName: 'Contact',
            field: 'Phone',
            kind: 'phone',
            otherForm: 2,
            withoutField: 1,
          },
        ],
      }),
    ).toEqual([
      'refused under the first form by a validation rule of the target, written under another ' +
        'that reaches no one, or without the field once every form was refused:',
      '  Contact.Email  1 under .test, 0 without it',
      '  Contact.Phone  2 in another layout of the same fictional number, 1 without it',
    ]);
    expect(refusedFormsLines({})).toEqual([]);
    expect(refusedFormsLines(undefined)).toEqual([]);
  });
});

describe('NEUTRALIZED_ADDRESS', () => {
  it('knows an address under .invalid and one under .test, and no other', () => {
    expect(NEUTRALIZED_ADDRESS.test('jane@acme.com.invalid')).toBe(true);
    expect(NEUTRALIZED_ADDRESS.test('jane@acme.com.test')).toBe(true);
    expect(NEUTRALIZED_ADDRESS.test('jane@acme.com')).toBe(false);
    expect(NEUTRALIZED_ADDRESS.test('jane@test.com')).toBe(false);
  });
});

describe('keyShortAddressOf', () => {
  it('is the same for the same address in every run, whatever its case and the spaces around it', () => {
    // The derivation is pinned: a record written by an earlier version is
    // found by the address it was given then.
    expect(keyShortAddressOf('jane@acme.com')).toBe('user-7bb9e30283184c3b@example.invalid');
    expect(keyShortAddressOf(' Jane@Acme.com ')).toBe(keyShortAddressOf('jane@acme.com'));
    expect(keyShortAddressOf('john@acme.com')).not.toBe(keyShortAddressOf('jane@acme.com'));
  });
});
