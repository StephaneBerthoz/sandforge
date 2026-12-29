import { describe, it, expect, vi } from 'vitest';
import type { SaveErrorDetail } from '../../../core/common/existingRecordMatch.js';
import { refusedFields } from '../../../core/common/refusedFields.js';
import { ValidationRulesOrg, type OrgRule } from '../../../test/validationRulesOrg.js';
import type { FormsTried, UnreachableField } from './contactPointForms.js';
import {
  RefusingRules,
  goesAgainWith,
  readByItsWordsNote,
  type RefusedRow,
} from './refusingRules.js';

const NO_INVALID = 'This address cannot be used';
const RULE: OrgRule = {
  object: 'EmailMessage',
  name: 'No_Invalid',
  message: NO_INVALID,
  formula: 'CONTAINS(ToAddress, ".invalid")',
};

const POINTS: Readonly<Record<string, UnreachableField>> = {
  ToAddress: { kind: 'email' },
  CcAddress: { kind: 'email' },
  Phone: { kind: 'phone' },
};

const ROW = {
  Subject: 'Hello',
  Status: '3',
  ToAddress: 'jane@acme.com.invalid',
  CcAddress: 'joe@acme.com.invalid',
  Phone: '+33639981234',
};

const rowWithout = (...fields: string[]): Record<string, unknown> =>
  Object.fromEntries(Object.entries(ROW).filter(([field]) => !fields.includes(field)));

const at = (message: string, ...fields: string[]): SaveErrorDetail =>
  ValidationRulesOrg.refusal(message, fields);

function row(details: readonly SaveErrorDetail[], over: Partial<RefusedRow> = {}): RefusedRow {
  return {
    objectApiName: 'EmailMessage',
    details,
    payload: ROW,
    fieldOf: (field) => POINTS[field],
    ...over,
  };
}

/** The rules of `org`, read for the refusals of `rows`. */
async function rulesFor(org: ValidationRulesOrg, ...rows: RefusedRow[]): Promise<RefusingRules> {
  const rules = new RefusingRules(org.tooling);
  await rules.load(rows);
  return rules;
}

/**
 * Send a row again until it is not to go again: what each send held of the
 * contact points, a field left out absent.
 */
function sends(first: RefusedRow, rules: RefusingRules, tried: FormsTried = new Map()): object[] {
  const sent: object[] = [];
  let payload: Record<string, unknown> = { ...first.payload };
  for (let round = 0; round < 12; round++) {
    const at: RefusedRow = { ...first, payload };
    const step = goesAgainWith(at, {
      named: (details) => refusedFields(details, payload, undefined),
      tried,
      rules,
    });
    if (!step) return sent;
    const without = new Set(step.leftOut.map(({ field }) => field));
    payload = Object.fromEntries(
      Object.entries({ ...payload, ...step.forms }).filter(([field]) => !without.has(field)),
    );
    sent.push(payload);
  }
  throw new Error('the row goes again without end');
}

describe('RefusingRules', () => {
  it('lists the rules of an object once and reads the formula of those alone whose words a refusal carries', async () => {
    const org = new ValidationRulesOrg([
      RULE,
      { object: 'EmailMessage', name: 'Other', message: 'Something else', formula: 'TRUE' },
    ]);
    const refused = row([at(NO_INVALID)]);
    const rules = await rulesFor(org, refused, refused);
    await rules.load([refused]);

    expect(rules.of('EmailMessage', NO_INVALID)).toEqual({
      names: ['No_Invalid'],
      reads: ['ToAddress'],
    });
    expect(org.asked).toHaveLength(2);
  });

  it('knows a rule by its words whatever the lines and entities either comes with', async () => {
    const org = new ValidationRulesOrg([{ ...RULE, message: 'An address\r\n  must be "real" ' }]);
    const said = 'An address must be &quot;real&quot;';
    const rules = await rulesFor(org, row([at(said)]));

    expect(rules.of('emailmessage', said)?.reads).toEqual(['ToAddress']);
  });

  it('gives the fields of both when two rules carry the same words, and none when one could not be read', async () => {
    const other: OrgRule = { ...RULE, name: 'No_Cc', formula: 'CONTAINS(CcAddress, "x")' };
    const both = await rulesFor(new ValidationRulesOrg([RULE, other]), row([at(NO_INVALID)]));
    expect(both.of('EmailMessage', NO_INVALID)).toEqual({
      names: ['No_Invalid', 'No_Cc'],
      reads: ['ToAddress', 'CcAddress'],
    });

    const hidden: OrgRule = { ...other, namespace: 'pkg', formula: undefined };
    const one = await rulesFor(new ValidationRulesOrg([RULE, hidden]), row([at(NO_INVALID)]));
    expect(one.of('EmailMessage', NO_INVALID)).toEqual({ names: ['No_Invalid', 'pkg__No_Cc'] });
  });

  it('asks nothing for a refusal on a contact point, for a row that holds none, nor for another error', async () => {
    const org = new ValidationRulesOrg([RULE]);
    const read = await new RefusingRules(org.tooling).load([
      row([at(NO_INVALID, 'ToAddress')]),
      row([at(NO_INVALID)], { payload: { Subject: 'Hello', ToAddress: 'jane@acme.com' } }),
      row([{ statusCode: 'REQUIRED_FIELD_MISSING', message: 'Required', fields: [] }]),
    ]);

    expect(read).toBe(false);
    expect(org.asked).toEqual([]);
  });

  it('knows no rule when the target will not answer, and stops nothing', async () => {
    const query = vi.fn().mockRejectedValue(new Error('INSUFFICIENT_ACCESS'));
    const rules = new RefusingRules(query);

    expect(await rules.load([row([at(NO_INVALID)])])).toBe(true);
    expect(rules.of('EmailMessage', NO_INVALID)).toBeUndefined();
    expect(await new RefusingRules().load([row([at(NO_INVALID)])])).toBe(true);
  });
});

describe('goesAgainWith', () => {
  it('sends a row a rule refuses at the top of the page under another form of what the rule reads, then without it', async () => {
    const refused = row([at(NO_INVALID)]);
    const rules = await rulesFor(new ValidationRulesOrg([RULE]), refused);
    const without = rowWithout('ToAddress');

    expect(sends(refused, rules)).toEqual([{ ...ROW, ToAddress: 'jane@acme.com.test' }, without]);
  });

  it('keeps a field in its last form while another the rule reads has one left', async () => {
    const both: OrgRule = { ...RULE, formula: 'OR(CONTAINS(ToAddress, "x"), ISBLANK(Phone))' };
    const refused = row([at(NO_INVALID)]);
    const rules = await rulesFor(new ValidationRulesOrg([both]), refused);
    const without = rowWithout('ToAddress', 'Phone');
    const under = { ...ROW, ToAddress: 'jane@acme.com.test' };

    expect(sends(refused, rules)).toEqual([
      { ...under, Phone: '+33 (0)6 39 98 12 34' },
      { ...under, Phone: '+33(0)639981234' },
      without,
    ]);
  });

  it('sends no row again for a rule that reads nothing the run wrote unreachable', async () => {
    const other: OrgRule = { ...RULE, formula: 'ISBLANK(TEXT(Status))' };
    const refused = row([at(NO_INVALID)]);
    const rules = await rulesFor(new ValidationRulesOrg([other]), refused);

    expect(sends(refused, rules)).toEqual([]);
    expect(readByItsWordsNote(refused, { rules })).toBe(
      'Validation rule No_Invalid of the target refused the row without naming a field, and ' +
        'reads none of the addresses and phone numbers the run wrote unreachable in it: there ' +
        'was none to send it again without.',
    );
  });

  it('never leaves out a field the target requires', async () => {
    const refused = row([at(NO_INVALID)], {
      fieldOf: (field) =>
        field === 'ToAddress' ? { kind: 'email', required: true } : POINTS[field],
    });
    const rules = await rulesFor(new ValidationRulesOrg([RULE]), refused);
    const tried: FormsTried = new Map();

    expect(sends(refused, rules, tried)).toEqual([{ ...ROW, ToAddress: 'jane@acme.com.test' }]);
    expect(readByItsWordsNote(refused, { tried, rules })).toBe(
      'Validation rule No_Invalid of the target refused the row without naming a field. It ' +
        'reads ToAddress, which the run wrote unreachable: none of the other forms that reach ' +
        'no one was taken, and the target requires ToAddress.',
    );
    expect(sends({ ...refused, details: [at(NO_INVALID, 'ToAddress')] }, rules)).toHaveLength(1);
  });

  it('tries every contact point in its other forms on words of no rule known, and never goes without one', async () => {
    const refused = row([at('Said by a trigger')]);
    const rules = await rulesFor(new ValidationRulesOrg([RULE]), refused);
    const under = {
      ...ROW,
      ToAddress: 'jane@acme.com.test',
      CcAddress: 'joe@acme.com.test',
    };
    const tried: FormsTried = new Map();

    expect(sends(refused, rules, tried)).toEqual([
      { ...under, Phone: '+33 (0)6 39 98 12 34' },
      { ...under, Phone: '+33(0)639981234' },
    ]);
    expect(readByItsWordsNote(refused, { tried, rules })).toBe(
      'The target refused the row without naming a field, in the words of no validation rule ' +
        'the run could read. The run wrote ToAddress, CcAddress, Phone unreachable in it: none ' +
        'of the other forms that reach no one was taken, and a row never goes without a field ' +
        'on a guess.',
    );
  });

  it('says of a rule whose formula the org keeps to itself which it was', async () => {
    const hidden: OrgRule = { ...RULE, formula: undefined };
    const refused = row([at(NO_INVALID)]);
    const rules = await rulesFor(new ValidationRulesOrg([hidden]), refused);
    const tried: FormsTried = new Map();

    expect(sends(refused, rules, tried)).toHaveLength(2);
    expect(readByItsWordsNote(refused, { tried, rules })).toContain(
      'Validation rule No_Invalid of the target refused the row without naming a field, and its ' +
        'formula could not be read.',
    );
  });

  it('sends nothing again on a guess for a row that holds nothing unreachable', async () => {
    const refused = row([at('Said by a trigger')], { payload: { ToAddress: 'jane@acme.com' } });

    expect(sends(refused, new RefusingRules())).toEqual([]);
    expect(readByItsWordsNote(refused, {})).toBeUndefined();
    // Nor one that held a number, and went without it for another refusal.
    const tried: FormsTried = new Map([['Phone', { first: '+33639981234', tried: 2 }]]);
    expect(readByItsWordsNote(refused, { tried })).toBeUndefined();
  });

  it('tries what a rule reads before the row goes without the other field it shows its error on', async () => {
    const refused = row([at(NO_INVALID, 'Subject')]);
    const rules = await rulesFor(new ValidationRulesOrg([RULE]), refused);
    const under = { ...ROW, ToAddress: 'jane@acme.com.test' };
    const unsaid = { ...rowWithout('Subject'), ToAddress: 'jane@acme.com.test' };
    const without = rowWithout('Subject', 'ToAddress');

    expect(sends(refused, rules)).toEqual([under, unsaid, without]);
  });

  it('sends a row refused on another field without it, as ever, when the rule reads no contact point or is not known', async () => {
    const unsaid = rowWithout('Subject');
    const other: OrgRule = { ...RULE, formula: 'ISBLANK(TEXT(Status))' };
    const refused = row([at(NO_INVALID, 'Subject')]);

    expect(sends(refused, await rulesFor(new ValidationRulesOrg([other]), refused))).toEqual([
      unsaid,
    ]);
    expect(sends(refused, new RefusingRules())).toEqual([unsaid]);
  });

  it('reads a rule shown on another field by its words where a write sends again for contact points alone', async () => {
    const refused = row([at(NO_INVALID, 'Subject')], { contactPointsOnly: true });
    const rules = await rulesFor(new ValidationRulesOrg([RULE]), refused);
    const without = rowWithout('ToAddress');

    expect(sends(refused, rules)).toEqual([{ ...ROW, ToAddress: 'jane@acme.com.test' }, without]);
    expect(sends(refused, new RefusingRules())).toEqual([]);
  });

  it('settles a refusal of both kinds in one send, and none when one of its errors stands whatever goes', async () => {
    const refused = row([at(NO_INVALID), at('No status', 'Status')]);
    const rules = await rulesFor(new ValidationRulesOrg([RULE]), refused);
    const rest = rowWithout('Status');

    expect(sends(refused, rules)[0]).toEqual({ ...rest, ToAddress: 'jane@acme.com.test' });
    const stuck = row([
      at(NO_INVALID),
      { statusCode: 'REQUIRED_FIELD_MISSING', message: 'Required', fields: ['Name'] },
    ]);
    expect(sends(stuck, rules)).toEqual([]);
    expect(readByItsWordsNote(stuck, { rules })).toBe(
      'Validation rule No_Invalid of the target refused the row without naming a field. It ' +
        'reads ToAddress, which the run wrote unreachable: refused for something else too, it ' +
        'was not sent again.',
    );
  });

  it('never touches the field an upsert matches the row by', async () => {
    const refused = row([at('Said by a trigger')], { keep: (field) => field === 'ToAddress' });

    for (const sent of sends(refused, new RefusingRules())) {
      expect(sent).toMatchObject({ ToAddress: ROW.ToAddress });
    }
  });
});
