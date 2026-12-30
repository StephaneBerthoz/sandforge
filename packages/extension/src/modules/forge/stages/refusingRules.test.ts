import { describe, it, expect, vi } from 'vitest';
import { saveErrorDetail, type SaveErrorDetail } from '../../../core/common/existingRecordMatch.js';
import { refusedFields } from '../../../core/common/refusedFields.js';
import { ValidationRulesOrg, type OrgRule } from '../../../test/validationRulesOrg.js';
import type { FormsTried, UnreachableField } from './contactPointForms.js';
import type { RefusalReads } from './refusalReads.js';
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
  Phone__c: { kind: 'phone' },
};

const ROW = {
  Subject: 'Hello',
  Status: '3',
  ToAddress: 'jane@acme.com.invalid',
  CcAddress: 'joe@acme.com.invalid',
  Phone__c: '+33639981234',
};

const rowWithout = (...fields: string[]): Record<string, unknown> =>
  Object.fromEntries(Object.entries(ROW).filter(([field]) => !fields.includes(field)));

/** A refusal by a rule's message, as a write reads what the org answered. */
const at = (message: string, ...fields: string[]): SaveErrorDetail =>
  saveErrorDetail(ValidationRulesOrg.refusal(message, fields));

function row(details: readonly SaveErrorDetail[], over: Partial<RefusedRow> = {}): RefusedRow {
  return {
    objectApiName: 'EmailMessage',
    details,
    payload: ROW,
    fieldOf: (field) => POINTS[field],
    ...over,
  };
}

/** What `reads` answers of the refusals of `rows`. */
async function readFor(reads: RefusalReads, ...rows: RefusedRow[]): Promise<RefusingRules> {
  const rules = new RefusingRules(reads);
  await rules.load(rows);
  return rules;
}

/** The rules of `org`, which holds no record, read for the refusals of `rows`. */
const rulesFor = (org: ValidationRulesOrg, ...rows: RefusedRow[]): Promise<RefusingRules> =>
  readFor(org.reads(), ...rows);

/**
 * Send a row again until it is not to go again: what each send held of the
 * contact points, a field left out absent. Read for its first refusal, it is
 * read for again at each other.
 */
async function sends(
  first: RefusedRow,
  rules: RefusingRules,
  tried: FormsTried = new Map(),
): Promise<object[]> {
  const sent: object[] = [];
  let payload: Record<string, unknown> = { ...first.payload };
  for (let round = 0; round < 12; round++) {
    const at: RefusedRow = { ...first, payload };
    if (round > 0) await rules.load([at]);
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

  it('says how many reads the rules of a refusal took, and what they take before they are read', async () => {
    const org = new ValidationRulesOrg([
      RULE,
      { object: 'EmailMessage', name: 'Other', message: 'Something else', formula: 'TRUE' },
    ]);
    const rules = new RefusingRules(org.reads());
    expect(rules.readsFor('EmailMessage', [])).toBe(0);
    // One of the list, and of the formula of a rule in each of these words.
    expect(rules.readsFor('EmailMessage', [NO_INVALID, `${NO_INVALID} `])).toBe(2);

    await rules.read('EmailMessage', [NO_INVALID]);
    expect(rules.readsFor('emailmessage', [])).toBe(org.asked.length);
    expect(rules.readsFor('EmailMessage', ['Something else'])).toBe(3);
    // Words of no rule listed have no formula read.
    expect(rules.readsFor('EmailMessage', ['A trigger said no'])).toBe(2);
    expect(new RefusingRules().readsFor('EmailMessage', [NO_INVALID])).toBe(0);
  });

  it('knows a rule by its words whatever the lines and entities either comes with', async () => {
    const org = new ValidationRulesOrg([{ ...RULE, message: 'An address\r\n  must be "real" ' }]);
    const words = 'An address must be "real"';
    const refusal = at(words);
    const rules = await rulesFor(org, row([refusal]));

    expect(ValidationRulesOrg.refusal(words).message).toContain('&quot;real&quot;');
    expect(rules.of('emailmessage', refusal.message)?.reads).toEqual(['ToAddress']);
  });

  it('knows a rule whose author wrote an entity in its message, which a refusal carries as an entity of its own', async () => {
    const org = new ValidationRulesOrg([{ ...RULE, message: 'Write &quot;R&amp;D&quot; in full' }]);
    const words = 'Write &quot;R&amp;D&quot; in full';
    const refusal = at(words);
    const rules = await rulesFor(org, row([refusal]));

    expect(ValidationRulesOrg.refusal(words).message).toContain('&amp;quot;R&amp;amp;D');
    expect(rules.of('emailmessage', refusal.message)?.reads).toEqual(['ToAddress']);
    // Not the rule of another message, which reads the same once shown on a page.
    expect(rules.of('emailmessage', at('Write "R&D" in full').message)).toBeUndefined();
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
    expect(one.of('EmailMessage', NO_INVALID)).toEqual({
      names: ['No_Invalid', 'pkg__No_Cc'],
      mayLookUp: true,
    });
  });

  it('asks nothing for a row that holds nothing unreachable, nor for another error', async () => {
    const org = new ValidationRulesOrg([RULE]);
    const read = await new RefusingRules(org.reads()).load([
      row([at(NO_INVALID)], { payload: { Subject: 'Hello', ToAddress: 'jane@acme.com' } }),
      row([{ statusCode: 'REQUIRED_FIELD_MISSING', message: 'Required', fields: [] }]),
    ]);

    expect(read).toBe(false);
    expect(org.asked).toEqual([]);
    expect(org.askedRecords).toEqual([]);
  });

  it('asks for no record of a refusal in the words of a rule that looks no other up', async () => {
    const org = new ValidationRulesOrg([RULE]);
    await rulesFor(org, row([at(NO_INVALID)]), row([at(NO_INVALID, 'ToAddress')]));

    expect(org.asked).toHaveLength(2);
    expect(org.askedRecords).toEqual([]);
  });

  it('knows no rule when the target will not answer, and stops nothing', async () => {
    const query = vi.fn().mockRejectedValue(new Error('INSUFFICIENT_ACCESS'));
    const rules = new RefusingRules({ tooling: query });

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

    expect(await sends(refused, rules)).toEqual([
      { ...ROW, ToAddress: 'jane@acme.com.test' },
      without,
    ]);
  });

  it('keeps a field in its last form while another the rule reads has one left', async () => {
    const both: OrgRule = { ...RULE, formula: 'OR(CONTAINS(ToAddress, "x"), ISBLANK(Phone__c))' };
    const refused = row([at(NO_INVALID)]);
    const rules = await rulesFor(new ValidationRulesOrg([both]), refused);
    const without = rowWithout('ToAddress', 'Phone__c');
    const under = { ...ROW, ToAddress: 'jane@acme.com.test' };

    expect(await sends(refused, rules)).toEqual([
      { ...under, Phone__c: '+33 (0)6 39 98 12 34' },
      { ...under, Phone__c: '+33(0)639981234' },
      without,
    ]);
  });

  it('sends no row again for a rule that reads nothing the run wrote unreachable', async () => {
    const other: OrgRule = { ...RULE, formula: 'ISBLANK(TEXT(Status))' };
    const refused = row([at(NO_INVALID)]);
    const rules = await rulesFor(new ValidationRulesOrg([other]), refused);

    expect(await sends(refused, rules)).toEqual([]);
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

    expect(await sends(refused, rules, tried)).toEqual([
      { ...ROW, ToAddress: 'jane@acme.com.test' },
    ]);
    expect(readByItsWordsNote(refused, { tried, rules })).toBe(
      'Validation rule No_Invalid of the target refused the row without naming a field. It ' +
        'reads ToAddress, which the run wrote unreachable: none of the other forms that reach ' +
        'no one was taken, and the target requires ToAddress.',
    );
    expect(await sends({ ...refused, details: [at(NO_INVALID, 'ToAddress')] }, rules)).toHaveLength(
      1,
    );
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

    expect(await sends(refused, rules, tried)).toEqual([
      { ...under, Phone__c: '+33 (0)6 39 98 12 34' },
      { ...under, Phone__c: '+33(0)639981234' },
    ]);
    expect(readByItsWordsNote(refused, { tried, rules })).toBe(
      'The target refused the row without naming a field, in the words of no validation rule ' +
        'the run could read. The run wrote ToAddress, CcAddress, Phone__c unreachable in it: none ' +
        'of the other forms that reach no one was taken, and a row never goes without a field ' +
        'on a guess.',
    );
  });

  it('says of a rule whose formula the org keeps to itself which it was', async () => {
    const hidden: OrgRule = { ...RULE, formula: undefined };
    const refused = row([at(NO_INVALID)]);
    const rules = await rulesFor(new ValidationRulesOrg([hidden]), refused);
    const tried: FormsTried = new Map();

    expect(await sends(refused, rules, tried)).toHaveLength(2);
    expect(readByItsWordsNote(refused, { tried, rules })).toContain(
      'Validation rule No_Invalid of the target refused the row without naming a field, and its ' +
        'formula could not be read.',
    );
  });

  it('sends nothing again on a guess for a row that holds nothing unreachable', async () => {
    const refused = row([at('Said by a trigger')], { payload: { ToAddress: 'jane@acme.com' } });

    expect(await sends(refused, new RefusingRules())).toEqual([]);
    expect(readByItsWordsNote(refused, {})).toBeUndefined();
    // Nor one that held a number, and went without it for another refusal.
    const tried: FormsTried = new Map([['Phone__c', { first: '+33639981234', tried: 2 }]]);
    expect(readByItsWordsNote(refused, { tried })).toBeUndefined();
  });

  it('tries what a rule reads before the row goes without the other field it shows its error on', async () => {
    const refused = row([at(NO_INVALID, 'Subject')]);
    const rules = await rulesFor(new ValidationRulesOrg([RULE]), refused);
    const under = { ...ROW, ToAddress: 'jane@acme.com.test' };
    const unsaid = { ...rowWithout('Subject'), ToAddress: 'jane@acme.com.test' };
    const without = rowWithout('Subject', 'ToAddress');

    expect(await sends(refused, rules)).toEqual([under, unsaid, without]);
  });

  it('sends a row refused on another field without it, as ever, when the rule reads no contact point or is not known', async () => {
    const unsaid = rowWithout('Subject');
    const other: OrgRule = { ...RULE, formula: 'ISBLANK(TEXT(Status))' };
    const refused = row([at(NO_INVALID, 'Subject')]);

    expect(await sends(refused, await rulesFor(new ValidationRulesOrg([other]), refused))).toEqual([
      unsaid,
    ]);
    expect(await sends(refused, new RefusingRules())).toEqual([unsaid]);
  });

  it('reads a rule shown on another field by its words where a write sends again for contact points alone', async () => {
    const refused = row([at(NO_INVALID, 'Subject')], { contactPointsOnly: true });
    const rules = await rulesFor(new ValidationRulesOrg([RULE]), refused);
    const without = rowWithout('ToAddress');

    expect(await sends(refused, rules)).toEqual([
      { ...ROW, ToAddress: 'jane@acme.com.test' },
      without,
    ]);
    expect(await sends(refused, new RefusingRules())).toEqual([]);
  });

  it('settles a refusal of both kinds in one send, and none when one of its errors stands whatever goes', async () => {
    const refused = row([at(NO_INVALID), at('No status', 'Status')]);
    const rules = await rulesFor(new ValidationRulesOrg([RULE]), refused);
    const rest = rowWithout('Status');

    expect((await sends(refused, rules))[0]).toEqual({ ...rest, ToAddress: 'jane@acme.com.test' });
    const stuck = row([
      at(NO_INVALID),
      { statusCode: 'REQUIRED_FIELD_MISSING', message: 'Required', fields: ['Name'] },
    ]);
    expect(await sends(stuck, rules)).toEqual([]);
    expect(readByItsWordsNote(stuck, { rules })).toBe(
      'Validation rule No_Invalid of the target refused the row without naming a field. It ' +
        'reads ToAddress, which the run wrote unreachable: refused for something else too, it ' +
        'was not sent again.',
    );
  });

  it('never touches the field an upsert matches the row by', async () => {
    const refused = row([at('Said by a trigger')], { keep: (field) => field === 'ToAddress' });
    const sent = await sends(refused, await rulesFor(new ValidationRulesOrg([]), refused));

    expect(sent).toHaveLength(2);
    for (const again of sent) expect(again).toMatchObject({ ToAddress: ROW.ToAddress });
  });
});

describe('a row refused by a rule that reads a formula field', () => {
  const FINE = 'Address_Is_Fine__c';
  /** The describe of an org where that field is a formula, over an address and a number. */
  const fields = [{ name: FINE, calculated: true }, { name: 'Phone__c' }];
  const pure: OrgRule = { ...RULE, formula: `NOT(${FINE})` };
  const mixed: OrgRule = { ...RULE, formula: `AND(NOT(ISBLANK(ToAddress)), NOT(${FINE}))` };
  const UNDER = {
    ...ROW,
    ToAddress: 'jane@acme.com.test',
    CcAddress: 'joe@acme.com.test',
  };
  const FORMS = [
    { ...UNDER, Phone__c: '+33 (0)6 39 98 12 34' },
    { ...UNDER, Phone__c: '+33(0)639981234' },
  ];
  const lastWithout = (gone: string): Record<string, unknown> =>
    Object.fromEntries(Object.entries(FORMS[1]).filter(([field]) => field !== gone));

  it('has no list of what the rule reads, and names the formula field', async () => {
    const refused = row([at(NO_INVALID)]);
    const rules = await readFor(new ValidationRulesOrg([pure]).reads({ fields }), refused);

    expect(rules.of('EmailMessage', NO_INVALID)).toEqual({
      names: ['No_Invalid'],
      partly: { reads: [FINE], notFollowed: [{ field: FINE, formula: true }] },
    });
  });

  it('goes again in every other form, and never without a field', async () => {
    const refused = row([at(NO_INVALID)]);
    const rules = await readFor(new ValidationRulesOrg([pure]).reads({ fields }), refused);
    const tried: FormsTried = new Map();

    expect(await sends(refused, rules, tried)).toEqual(FORMS);
    expect(readByItsWordsNote(refused, { tried, rules })).toBe(
      'Validation rule No_Invalid of the target refused the row without naming a field. It ' +
        'reads Address_Is_Fine__c, a formula field the run does not follow. The run wrote ' +
        'ToAddress, CcAddress, Phone__c unreachable in it: none of the other forms that reach ' +
        'no one was taken, and a row never goes without a field on a guess.',
    );
  });

  it('goes without the address the rule reads itself, once no form of any was taken', async () => {
    const refused = row([at(NO_INVALID)]);
    const rules = await readFor(new ValidationRulesOrg([mixed]).reads({ fields }), refused);
    const last = lastWithout('ToAddress');
    const tried: FormsTried = new Map();

    expect(await sends(refused, rules, tried)).toEqual([...FORMS, last]);
    expect(readByItsWordsNote({ ...refused, payload: last }, { tried, rules })).toBe(
      'Validation rule No_Invalid of the target refused the row without naming a field. It ' +
        'reads Address_Is_Fine__c, a formula field the run does not follow. The run wrote ' +
        'CcAddress, Phone__c, ToAddress unreachable in it: none of the other forms that reach ' +
        'no one was taken, nor the row without ToAddress.',
    );
  });

  it('goes again in every other form before it goes without the other field the rule shows its error on', async () => {
    const refused = row([at(NO_INVALID, 'Subject')]);
    const rules = await readFor(new ValidationRulesOrg([pure]).reads({ fields }), refused);
    const last = lastWithout('Subject');

    expect(await sends(refused, rules)).toEqual([...FORMS, last]);
    const alone = { ...refused, contactPointsOnly: true as const };
    expect(await sends(alone, rules)).toEqual(FORMS);
  });

  it('is read so for a custom field the target does not describe, and for no field that is no formula', async () => {
    const refused = row([at(NO_INVALID)]);
    const org = new ValidationRulesOrg([pure]);
    const hidden = await readFor(org.reads({ fields: [] }), refused);
    const failed = await readFor(
      { ...org.reads(), describe: () => Promise.reject(new Error('INSUFFICIENT_ACCESS')) },
      refused,
    );
    for (const rules of [hidden, failed]) {
      expect(await sends(refused, rules)).toEqual(FORMS);
      expect(readByItsWordsNote(refused, { rules })).toContain(
        'It reads Address_Is_Fine__c, which the target does not describe to the user the run ' +
          'writes as, and may be a formula field.',
      );
    }

    const plain = await readFor(org.reads({ fields: [{ name: FINE }] }), refused);
    expect(plain.of('EmailMessage', NO_INVALID)).toEqual({ names: ['No_Invalid'], reads: [FINE] });
    expect(await sends(refused, plain)).toEqual([]);
  });

  it('has the target describe the object once, for the first rule that reads a field', async () => {
    const reads = new ValidationRulesOrg([pure, { ...mixed, message: 'Another' }]).reads();
    const describe = vi.fn(async () => fields);
    await readFor({ ...reads, describe }, row([at(NO_INVALID)]), row([at('Another')]));

    expect(describe).toHaveBeenCalledTimes(1);
  });
});

describe('a row the target may have refused as a duplicate', () => {
  const EMAIL = 'jane@acme.com.invalid';
  const HOLDER = '003000000000009AAA';
  const CONTACT: Partial<RefusedRow> = {
    objectApiName: 'Contact',
    payload: { LastName: 'Doe', Email: EMAIL },
    fieldOf: (field) => (field === 'Email' ? { kind: 'email' } : undefined),
  };
  const UNDER_TEST = { LastName: 'Doe', Email: 'jane@acme.com.test' };
  const TAKEN = 'A contact with this email already exists';
  const QUOTED =
    `DUPLICATE_VALUE, duplicate value found: Email_Key__c duplicates value on record with id: ` +
    HOLDER;
  const holding = { rows: { Contact: [{ Id: HOLDER, LastName: 'Doe', Email: EMAIL }] } };

  it.each([
    ['at the top of the page', []],
    ['on the address', ['Email']],
  ])('is not sent again when its refusal quotes a duplicate, %s', async (_where, fields) => {
    const org = new ValidationRulesOrg([]);
    const refused = row([at(QUOTED, ...fields)], CONTACT);
    const rules = await readFor(org.reads(holding), refused);

    expect(await sends(refused, rules)).toEqual([]);
    expect(readByItsWordsNote(refused, { rules })).toBe(
      'The refusal quotes a duplicate: it was not sent again under another form, which would ' +
        'have got it past that check.',
    );
    // Its words tell: nothing is asked.
    expect([...org.asked, ...org.askedRecords]).toEqual([]);
  });

  it.each([
    ['at the top of the page', []],
    ['on the address', ['Email']],
  ])(
    'is not sent again when the target holds a record with its address, refused %s in words of no rule',
    async (_where, fields) => {
      const org = new ValidationRulesOrg([]);
      const refused = row([at(TAKEN, ...fields)], CONTACT);
      const rules = await readFor(org.reads(holding), refused, refused);

      expect(await sends(refused, rules)).toEqual([]);
      expect(readByItsWordsNote(refused, { rules })).toBe(
        `The target already holds a record of Contact with the Email the row was sent, ${HOLDER}, ` +
          'and may have refused it as a duplicate of that one: it was not sent again under ' +
          'another form, which would have got it past that check.',
      );
      expect(org.askedRecords).toEqual([
        `SELECT Id, Email FROM Contact WHERE Email IN ('${EMAIL}')`,
      ]);
    },
  );

  it.each([
    ['at the top of the page', [], [UNDER_TEST]],
    ['on the address', ['Email'], [UNDER_TEST, { LastName: 'Doe' }]],
  ])(
    'goes again when the target holds no record with its address, refused %s',
    async (_where, fields, sent) => {
      const refused = row([at(TAKEN, ...fields)], CONTACT);

      expect(await sends(refused, await rulesFor(new ValidationRulesOrg([]), refused))).toEqual(
        sent,
      );
    },
  );

  it('is not sent again on a guess when the target cannot be asked whether it holds one', async () => {
    const refused = row([at(TAKEN)], CONTACT);
    const deaf: RefusalReads = {
      ...new ValidationRulesOrg([]).reads(),
      records: vi.fn().mockRejectedValue(new Error('REQUEST_LIMIT_EXCEEDED')),
    };

    for (const rules of [await readFor(deaf, refused), new RefusingRules()]) {
      expect(await sends(refused, rules)).toEqual([]);
      expect(readByItsWordsNote(refused, { rules })).toBe(
        'The target may have refused the row as a duplicate, and whether it holds a record of ' +
          'Contact with the same address or number could not be read: it was not sent again ' +
          'under another form, which would have got it past that check.',
      );
    }
  });

  it('goes again for a refusal on its address when the target cannot be asked, as the field it names tells', async () => {
    const refused = row([at(TAKEN, 'Email')], CONTACT);

    expect(await sends(refused, new RefusingRules())).toEqual([UNDER_TEST, { LastName: 'Doe' }]);
  });

  it('is asked for behind a rule that looks another record up, or keeps its formula to itself', async () => {
    const rule: OrgRule = { object: 'Contact', name: 'Unique_Email', message: TAKEN };
    const formula =
      'NOT(ISBLANK(VLOOKUP($ObjectType.K__c.Fields.Id, $ObjectType.K__c.Fields.Name, Email)))';
    const refused = row([at(TAKEN)], CONTACT);

    for (const kept of [rule, { ...rule, formula }]) {
      const org = new ValidationRulesOrg([kept]);
      expect(await sends(refused, await readFor(org.reads(holding), refused))).toEqual([]);
      expect(org.askedRecords).toHaveLength(1);
    }
  });

  it('goes again when the record that holds its address is the one it writes over', async () => {
    const org = new ValidationRulesOrg([]);
    const own = { Id: HOLDER, Email: EMAIL, Key__c: 'K-1' };
    const byId = row([at(TAKEN)], {
      ...CONTACT,
      payload: { Id: HOLDER.slice(0, 15), Email: EMAIL },
    });
    const byKey = row([at(TAKEN)], {
      ...CONTACT,
      payload: { Key__c: 'k-1', Email: EMAIL },
      matchedBy: 'Key__c',
    });
    const mine = await readFor(org.reads({ rows: { Contact: [own] } }), byId, byKey);
    expect(await sends(byId, mine)).toHaveLength(1);
    expect(await sends(byKey, mine)).toHaveLength(1);

    const another = { Id: '003000000000007AAA', Email: EMAIL, Key__c: 'K-2' };
    const both = await readFor(org.reads({ rows: { Contact: [own, another] } }), byId, byKey);
    expect(await sends(byId, both)).toEqual([]);
    expect(await sends(byKey, both)).toEqual([]);
  });
});
