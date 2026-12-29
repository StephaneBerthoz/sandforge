import { describe, it, expect, vi } from 'vitest';
import type { AutopilotPlanValidationRules } from '@sandforge/shared';
import { VALIDATION_REFUSAL } from '@sandforge/shared';
import type { ActiveValidationRule } from '../forge/TargetGapReader.js';
import {
  liftWords,
  planValidationRuleLines,
  planValidationRulesFor,
  planValidationRulesOf,
  readPlanValidationRules,
  refusedByRuleLine,
  rulesMetOver,
  withLiftsIfMuted,
} from './autopilotValidationRules.js';

/** A rule as the target's Tooling API reads it, its formula read unless said. */
function read(
  objectApiName: string,
  name: string,
  rest: Partial<ActiveValidationRule> = { liftedBy: [] },
): ActiveValidationRule {
  return { objectApiName, name, message: `${name} words.`, ...rest };
}

describe('planValidationRulesOf', () => {
  it('leaves out the rules a change alone meets, and says of each other what lifts it for the user', () => {
    const list = planValidationRulesOf(
      [
        read('Account', 'Partner_Only', { liftedBy: ['Account_Bypass'] }),
        read('Account', 'Held_By_The_User', { liftedBy: ['pkg__Edit_Partners'] }),
        read('Account', 'Locked_Once_Sent', { onChangeOnly: true, liftedBy: [] }),
        read('Contact', 'Not_Read', {}),
        read('Contact', 'Always', { field: 'Email', liftedBy: [] }),
        read('Contact', 'Locked_Too', { onChangeOnly: true }),
      ],
      // Keys as permissionKey makes them: the namespace, in lower case.
      new Set(['pkg__edit_partners']),
    );

    expect(list).toEqual({
      rules: [
        {
          objectApiName: 'Account',
          name: 'Partner_Only',
          message: 'Partner_Only words.',
          liftedBy: ['Account_Bypass'],
        },
        {
          objectApiName: 'Account',
          name: 'Held_By_The_User',
          message: 'Held_By_The_User words.',
          liftedBy: ['pkg__Edit_Partners'],
          held: ['pkg__Edit_Partners'],
        },
        { objectApiName: 'Contact', name: 'Not_Read', message: 'Not_Read words.' },
        {
          objectApiName: 'Contact',
          name: 'Always',
          message: 'Always words.',
          field: 'Email',
          liftedBy: [],
        },
      ],
      onChangeOnly: [
        { objectApiName: 'Account', names: ['Locked_Once_Sent'] },
        { objectApiName: 'Contact', names: ['Locked_Too'] },
      ],
    });
  });

  it("names the set the run's mute assigns that lifts a rule the user does not hold the bypass of", () => {
    const list = planValidationRulesOf(
      [read('Account', 'Partner_Only', { liftedBy: ['Account_Bypass'] })],
      new Set(),
      [
        {
          objectApiName: 'account',
          kind: 'validationRule',
          name: 'Partner_Only',
          permission: 'Account_Bypass',
          permissionSet: 'Bypass_All_Rules',
        },
        {
          objectApiName: 'Account',
          kind: 'flow',
          name: 'Partner_Only',
          permission: 'Other',
          permissionSet: 'Other_Set',
        },
      ],
    );

    expect(list.rules[0]?.liftedByMute).toEqual({
      permission: 'Account_Bypass',
      permissionSet: 'Bypass_All_Rules',
    });
  });

  it('says why what the user holds is not known, and takes none for held', () => {
    const list = planValidationRulesOf(
      [read('Account', 'Partner_Only', { liftedBy: ['Account_Bypass'] })],
      { unread: 'INSUFFICIENT_ACCESS' },
    );

    expect(list.heldUnread).toBe('INSUFFICIENT_ACCESS');
    expect(list.rules[0]).not.toHaveProperty('held');
  });
});

describe('planValidationRulesFor', () => {
  it('keeps the rules of the objects a fitted plan still writes, and what could not be read', () => {
    const list = planValidationRulesOf(
      [
        read('Account', 'One'),
        read('Contact', 'Two'),
        read('Contact', 'Locked', { onChangeOnly: true }),
      ],
      { unread: 'INSUFFICIENT_ACCESS' },
    );

    expect(planValidationRulesFor(list, ['account'])).toEqual({
      rules: [{ objectApiName: 'Account', name: 'One', message: 'One words.', liftedBy: [] }],
      heldUnread: 'INSUFFICIENT_ACCESS',
    });
    expect(planValidationRulesFor(list, ['Contact']).onChangeOnly).toEqual([
      { objectApiName: 'Contact', names: ['Locked'] },
    ]);
  });
});

describe('rulesMetOver', () => {
  /** A target with one rule on Contact its holder of Skip_Rules is exempt from. */
  function target(formula: string, held: () => string[]) {
    const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
    const query = vi.fn(async () =>
      page(held().map((DeveloperName) => ({ DeveloperName, NamespacePrefix: '' }))),
    );
    const conn = {
      version: '66.0',
      query,
      tooling: {
        query: async (soql: string) =>
          page(
            soql.includes('FROM ValidationRule WHERE Active = true')
              ? [
                  {
                    Id: '03d000000000001AAA',
                    ValidationName: 'Email_Required',
                    ErrorMessage: 'Give an email.',
                    EntityDefinition: { QualifiedApiName: 'Contact' },
                  },
                ]
              : [],
          ),
      },
      request: async () => ({
        compositeResponse: [
          {
            referenceId: 'q0',
            httpStatusCode: 200,
            body: {
              Id: '03d000000000001AAA',
              Metadata: { errorConditionFormula: formula },
              records: [{ Metadata: { errorConditionFormula: formula } }],
            },
          },
        ],
      }),
    };
    return { conn: conn as never, query };
  }
  const LISTED = [
    {
      objectApiName: 'Contact',
      name: 'Email_Required',
      message: 'Give an email.',
      reads: ['Email'],
    },
  ];
  const LIFTED = 'AND(NOT($Permission.Skip_Rules), ISBLANK(Email))';

  it('leaves out a rule its user is exempt from, and lists it for one who is not', async () => {
    expect(await rulesMetOver(target(LIFTED, () => ['Skip_Rules']).conn)(['Contact'])).toEqual([]);
    expect(await rulesMetOver(target(LIFTED, () => ['Other']).conn)(['Contact'])).toEqual(LISTED);
  });

  it('lists it when the target does not say what its user holds, and asks only when a rule names a permission', async () => {
    const refused = target(LIFTED, () => {
      throw new Error('INSUFFICIENT_ACCESS');
    });
    expect(await rulesMetOver(refused.conn)(['Contact'])).toEqual(LISTED);

    const plain = target('ISBLANK(Email)', () => ['Skip_Rules']);
    expect(await rulesMetOver(plain.conn)(['Contact'])).toEqual(LISTED);
    expect(plain.query).not.toHaveBeenCalled();
  });

  it('leaves out a rule a permission the mute lends lifts, asked only of a rule the user meets without it', async () => {
    const lent = vi.fn(async () => new Set(['skip_rules']));

    expect(await rulesMetOver(target(LIFTED, () => []).conn, lent)(['Contact'])).toEqual([]);
    expect(lent).toHaveBeenCalledTimes(1);

    await rulesMetOver(target(LIFTED, () => ['Skip_Rules']).conn, lent)(['Contact']);
    await rulesMetOver(target('ISBLANK(Email)', () => []).conn, lent)(['Contact']);
    expect(lent).toHaveBeenCalledTimes(1);
  });

  it('lists it when the mute lends another permission, or could not be planned', async () => {
    const other = async () => new Set(['skip_flows']);
    const failed = async () => Promise.reject(new Error('INSUFFICIENT_ACCESS'));

    expect(await rulesMetOver(target(LIFTED, () => []).conn, other)(['Contact'])).toEqual(LISTED);
    expect(await rulesMetOver(target(LIFTED, () => []).conn, failed)(['Contact'])).toEqual(LISTED);
  });
});

describe('withLiftsIfMuted', () => {
  const LIFT = {
    objectApiName: 'account',
    kind: 'validationRule',
    name: 'Partner_Only',
    permission: 'Account_Bypass',
    permissionSet: 'PS_Bypass',
  } as const;

  it('says what a mute would lift of a rule whose bypass the user does not hold, and of no other', async () => {
    const list = planValidationRulesOf(
      [
        read('Account', 'Partner_Only', { liftedBy: ['Account_Bypass'] }),
        read('Contact', 'Partner_Only', { liftedBy: ['Account_Bypass'] }),
        read('Account', 'Always', { liftedBy: [] }),
      ],
      new Set(),
    );

    const { rules } = await withLiftsIfMuted(list, async () => [LIFT]);

    expect(rules.map((rule) => rule.liftedIfMuted)).toEqual([
      { permission: 'Account_Bypass', permissionSet: 'PS_Bypass' },
      undefined,
      undefined,
    ]);
  });

  it('plans no mute for a list it would lift nothing of, and leaves the list as it is when it cannot be planned', async () => {
    const lifts = vi.fn(async () => [LIFT]);
    const held = planValidationRulesOf(
      [read('Account', 'Partner_Only', { liftedBy: ['Account_Bypass'] })],
      new Set(['account_bypass']),
    );
    expect(await withLiftsIfMuted(held, lifts)).toEqual(held);
    expect(lifts).not.toHaveBeenCalled();

    const met = planValidationRulesOf(
      [read('Account', 'Partner_Only', { liftedBy: ['Account_Bypass'] })],
      new Set(),
    );
    expect(await withLiftsIfMuted(met, async () => Promise.reject(new Error('no')))).toEqual(met);
  });
});

describe('readPlanValidationRules', () => {
  it('asks what the user holds once, and only when a rule that may refuse an insert names a bypass', async () => {
    const held = vi.fn(async () => new Set(['account_bypass']));
    const reads = (rules: ActiveValidationRule[]) => ({ rules: async () => rules, held });

    await readPlanValidationRules(
      reads([
        read('Account', 'Always'),
        read('Account', 'Locked', { onChangeOnly: true, liftedBy: ['Account_Bypass'] }),
      ]),
      ['Account'],
    );
    expect(held).not.toHaveBeenCalled();

    const list = await readPlanValidationRules(
      reads([
        read('Account', 'One', { liftedBy: ['Account_Bypass'] }),
        read('Account', 'Two', { liftedBy: ['Account_Bypass'] }),
      ]),
      ['Account'],
    );
    expect(held).toHaveBeenCalledTimes(1);
    expect(list.rules.map((rule) => rule.held)).toEqual([['Account_Bypass'], ['Account_Bypass']]);
  });

  it('reads nothing for a plan that writes no object', async () => {
    const rules = vi.fn(async () => []);

    expect(await readPlanValidationRules({ rules, held: async () => new Set() }, [])).toEqual({
      rules: [],
    });
    expect(rules).not.toHaveBeenCalled();
  });

  it('says why the target would not list its rules, or what its user holds, and never throws', async () => {
    expect(
      await readPlanValidationRules(
        {
          rules: async () => {
            throw new Error('INVALID_TYPE: ValidationRule');
          },
          held: async () => new Set(),
        },
        ['Account'],
      ),
    ).toEqual({ rules: [], unread: 'INVALID_TYPE: ValidationRule' });

    const list = await readPlanValidationRules(
      {
        rules: async () => [read('Account', 'One', { liftedBy: ['Account_Bypass'] })],
        held: async () => {
          throw new Error('INSUFFICIENT_ACCESS');
        },
      },
      ['Account'],
    );
    expect(list.heldUnread).toBe('INSUFFICIENT_ACCESS');
  });

  it('names beside a rule the email and phone fields its formula reads, which the run writes unreachable, and says what the run does if it refuses them', async () => {
    // Run into a client sandbox, a rule of `\.[A-Z]{2,4}$` refused the
    // address under .invalid, and nothing had said it before the write.
    const unreachable = vi.fn(async () => [
      { name: 'Email', kind: 'email' as const },
      { name: 'Phone', kind: 'phone' as const },
    ]);
    const list = await readPlanValidationRules(
      {
        rules: async () => [
          read('Contact', 'Email_Format', { liftedBy: [], reads: ['Email'] }),
          read('Contact', 'Name_Set', { liftedBy: [], reads: ['LastName'] }),
          read('Account', 'Unread_Formula'),
        ],
        held: async () => new Set(),
        unreachable,
      },
      ['Account', 'Contact'],
    );

    expect(list.rules.map((rule) => [rule.name, rule.readsUnreachable])).toEqual([
      ['Email_Format', ['Email']],
      ['Name_Set', undefined],
      ['Unread_Formula', undefined],
    ]);
    // Described only for an object a read formula is on.
    expect(unreachable.mock.calls).toEqual([['Contact']]);
    const lines = planValidationRuleLines(list, 'TGT');
    expect(lines).toContain(
      '      reads Email, which the run writes unreachable: refused, a row goes again with ' +
        'another unreachable form — an address once under .test, a phone number in up to 3 ' +
        'other layouts of the same fictional number — then without the field, unless the target requires it',
    );
    expect(planValidationRuleLines(list, 'TGT', true).join('\n')).not.toContain('unreachable');
  });
});

describe('the words of the plan', () => {
  const rule = (rest: Partial<AutopilotPlanValidationRules['rules'][number]>) => ({
    objectApiName: 'Account',
    name: 'Partner_Only',
    message: 'Only partners.',
    ...rest,
  });

  it('says what lifts each rule: held, the mute, nothing, not known, held by neither', () => {
    expect(liftWords(rule({ liftedBy: ['A', 'B'], held: ['B'] }))).toBe(
      'kept quiet for this run: the user it writes as holds $Permission.B',
    );
    expect(
      liftWords(
        rule({ liftedBy: ['A'], liftedByMute: { permission: 'A', permissionSet: 'Set_A' } }),
      ),
    ).toBe('lifted for the run: the mute assigns Set_A, which holds $Permission.A');
    expect(liftWords(rule({ liftedBy: [] }))).toBe('no custom permission lifts it');
    expect(liftWords(rule({}))).toBe('its formula was not read: what lifts it is not known');
    expect(liftWords(rule({ liftedBy: ['A', 'B'] }))).toBe(
      'lifted for a user who holds $Permission.A or $Permission.B, which the user the run writes as does not',
    );
    expect(liftWords(rule({ liftedBy: ['A'] }), true)).toBe(
      'lifted for a user who holds $Permission.A; whether the user the run writes as does could not be read',
    );
  });

  it('says a target with no rule on the objects so, and what could not be read', () => {
    expect(planValidationRuleLines({ rules: [] }, 'TGT')).toEqual([
      'validation rules: TGT has no active rule on the objects the plan writes',
    ]);
    expect(
      planValidationRuleLines(
        { rules: [rule({ liftedBy: ['A'] })], heldUnread: 'INSUFFICIENT_ACCESS' },
        'TGT',
      ).slice(-1),
    ).toEqual([
      '  the custom permissions of the user the run writes as could not be read: INSUFFICIENT_ACCESS',
    ]);
    expect(
      planValidationRuleLines(
        { rules: [], onChangeOnly: [{ objectApiName: 'Account', names: ['A', 'B'] }] },
        'TGT',
      ).slice(1),
    ).toEqual([
      '  none may refuse an insert',
      '  left out of them, their formula holding only on a change of a record, which an insert ' +
        'never is; the second pass, which fills lookups and gives statuses back, may meet them: ' +
        'Account: A, B',
    ]);
  });

  it('says under a refusal the rule that says its words, or that the plan listed those that may', () => {
    const list: AutopilotPlanValidationRules = {
      rules: [
        rule({ liftedBy: ['A'] }),
        rule({ name: 'Twin_One', message: 'Same words.' }),
        rule({ name: 'Twin_Two', message: 'Same words.' }),
      ],
    };
    const refused = (message: string, statusCode = VALIDATION_REFUSAL) => ({ statusCode, message });

    expect(refusedByRuleLine(list, 'account', refused(' Only partners. '))).toBe(
      'refused by Partner_Only, among the validation rules the plan listed above: lifted for a ' +
        'user who holds $Permission.A, which the user the run writes as does not',
    );
    // Two rules say them: which refused is not known.
    expect(refusedByRuleLine(list, 'Account', refused('Same words.'))).toBe(
      'refused by a validation rule of the target: the plan listed above those that may refuse these inserts',
    );
    expect(refusedByRuleLine({ rules: [], unread: 'no' }, 'Account', refused('x'))).toBe(
      'refused by a validation rule of the target, which the plan could not list',
    );
    expect(refusedByRuleLine(undefined, 'Account', refused('x'))).toBeUndefined();
    expect(refusedByRuleLine(list, 'Account', refused('x', 'DUPLICATE_VALUE'))).toBeUndefined();
  });
});
