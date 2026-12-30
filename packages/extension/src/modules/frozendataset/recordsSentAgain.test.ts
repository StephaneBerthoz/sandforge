import { describe, expect, it, vi } from 'vitest';
import { RefusingRules } from '../forge/stages/refusingRules.js';
import type { SaveErrorDetail } from '../../core/common/existingRecordMatch.js';
import { REFUSALS, REFUSED_VALUES, answersInTurn, ordersOf } from '../../test/refusesInTurn.js';
import { RequiredLists } from '../forge/stages/requiredLists.js';
import { ValidationRulesOrg } from '../../test/validationRulesOrg.js';
import {
  errorsOfTheRefused,
  howSentAgain,
  recordsSentAgain,
  type RecordRefused,
} from './recordsSentAgain.js';
import type { PicklistRule, TargetFieldDescribe } from './loadTypes.js';

const GOLD: SaveErrorDetail = {
  statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
  message: 'bad value for restricted picklist field: Gold',
  fields: ['Tier__c'],
};
const ADDRESS = 'user-0a1b2c3d@example.invalid';

/** The target's account, as its describe gives it. */
const FIELDS: TargetFieldDescribe[] = [
  { name: 'Name', type: 'string', length: 255 },
  { name: 'Tier__c', type: 'picklist' },
  { name: 'Email__c', type: 'email', length: 80 },
  { name: 'Phone', type: 'phone', length: 40 },
  { name: 'Badge__c', type: 'string', length: 40 },
].map((field) => ({ ...field, createable: true, nillable: true, defaultedOnCreate: false }));

const refusal = (
  payload: Record<string, unknown>,
  ...errorDetails: SaveErrorDetail[]
): RecordRefused => ({
  referenceId: 'Account-000001',
  payload,
  outcome: {
    success: false,
    errors: [`${errorDetails[0].statusCode}: ${errorDetails[0].message}`],
    errorDetails,
  },
});

interface DecideOptions {
  /** What the target answers of the lists of its record types. */
  lists?: ConstructorParameters<typeof RequiredLists>[0];
  /** What the record was sent first. */
  firstSent?: Record<string, unknown>;
}

/** Decide on `refused` in an org that holds one rule, which reads the address. */
async function decide(
  refused: RecordRefused[],
  rule: PicklistRule = { action: 'clear' },
  { lists = {}, firstSent = {} }: DecideOptions = {},
) {
  const org = new ValidationRulesOrg([
    { object: 'Account', name: 'Ours', message: 'Not so', formula: 'ISBLANK(Email__c)' },
  ]);
  const fields = vi.fn(async () => FIELDS);
  const decided = await recordsSentAgain(refused, {
    objectApiName: 'Account',
    rules: new RefusingRules(org.reads()),
    fields,
    picklistRuleFor: () => rule,
    lists: new RequiredLists(lists),
    firstSent: (_referenceId, field) => firstSent[field],
  });
  return { ...decided, fields, org };
}

describe('recordsSentAgain', () => {
  it('goes without a value a picklist refused, or with the one its rule declares, and asks the target nothing', async () => {
    const refused = [refusal({ Name: 'A', Tier__c: 'Gold', Email__c: ADDRESS }, GOLD)];

    const cleared = await decide(refused);
    expect(cleared.again[0]).toMatchObject({
      payload: { Name: 'A', Email__c: ADDRESS },
    });
    expect(howSentAgain(cleared.again[0].fields)).toBe('without Tier__c');
    expect(cleared.again[0].payload).not.toHaveProperty('Tier__c');
    expect(cleared.fields).not.toHaveBeenCalled();
    expect(cleared.org.asked).toEqual([]);

    const replaced = await decide(refused, { action: 'replace', value: 'Silver' });
    expect(replaced.again[0].payload).toEqual({ Name: 'A', Tier__c: 'Silver', Email__c: ADDRESS });
    const same = await decide(refused, { action: 'replace', value: 'Gold' });
    expect(same.again[0].payload).not.toHaveProperty('Tier__c');
  });

  it('goes with the other form of an address and without a picklist refused with it, then without both', async () => {
    const unnamed = ValidationRulesOrg.refusal('Not so');
    const first = await decide([
      refusal({ Name: 'A', Tier__c: 'Gold', Email__c: ADDRESS }, GOLD, unnamed),
    ]);
    const [sent] = first.again;
    expect(sent).toMatchObject({
      payload: { Name: 'A', Email__c: 'user-0a1b2c3d@example.test' },
    });
    expect(howSentAgain(sent.fields)).toBe(
      'without Tier__c and with another form of Email__c that reaches no one',
    );

    const second = await decide([{ ...refusal(sent.payload, unnamed), sent }]);
    expect(second.again[0].payload).toEqual({ Name: 'A' });
    expect(howSentAgain(second.again[0].fields)).toBe('without Tier__c, Email__c');

    const third = await decide([
      { ...refusal(second.again[0].payload, unnamed), sent: second.again[0] },
    ]);
    expect(third.again).toEqual([]);
    expect(third.failed[0].errors.at(-1)).toBe(
      'Sent again without Tier__c, Email__c after the first refusal: ' +
        'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: Gold',
    );
  });

  it('goes with both addresses of a field two people are written to in another form', async () => {
    const unnamed = ValidationRulesOrg.refusal('Not so');
    const { again } = await decide([
      refusal({ Name: 'A', Email__c: 'a@acme.com.invalid; b@acme.com.invalid' }, unnamed),
    ]);

    expect(again[0]).toMatchObject({
      payload: { Name: 'A', Email__c: 'a@acme.com.test; b@acme.com.test' },
    });
  });

  it('goes without a text a rule refused that happens to be a number kept for fiction, and gives it no other form', async () => {
    const named = ValidationRulesOrg.refusal('Not so', ['Badge__c']);
    const { again } = await decide([
      refusal({ Name: 'A', Badge__c: '+33639981234', Phone: '+33639981235' }, named),
    ]);

    expect(again[0].payload).toEqual({ Name: 'A', Phone: '+33639981235' });
  });

  describe('refused for a picklist first, then for its address', () => {
    const unnamed = ValidationRulesOrg.refusal('Not so');
    const payload = { Name: 'A', Tier__c: 'Gold', Email__c: ADDRESS };
    const STATUS: SaveErrorDetail = { ...GOLD, fields: ['Status__c'] };
    /** The record once it went without its tier, as the second refusal finds it. */
    const withoutTier = async (more: Record<string, unknown> = {}) => {
      const [sent] = (await decide([refusal({ ...payload, ...more }, GOLD)])).again;
      return (...errors: SaveErrorDetail[]): RecordRefused => ({
        ...refusal(sent.payload, ...errors),
        sent,
      });
    };

    it('goes again with another form of it all the same, then without it', async () => {
      const refusedNext = await withoutTier();
      const second = await decide([refusedNext(unnamed)]);
      expect(second.again[0].payload).toEqual({
        Name: 'A',
        Email__c: 'user-0a1b2c3d@example.test',
      });

      const [sent] = second.again;
      const third = await decide([{ ...refusal(sent.payload, unnamed), sent }]);
      expect(third.again[0].payload).toEqual({ Name: 'A' });
      expect(howSentAgain(third.again[0].fields)).toBe('without Tier__c, Email__c');
    });

    it('goes again without another list the target names once the first is gone, and for both at once', async () => {
      const refusedNext = await withoutTier({ Status__c: 'Open' });

      const alone = await decide([refusedNext(STATUS)]);
      expect(alone.again[0].payload).toEqual({ Name: 'A', Email__c: ADDRESS });
      expect(howSentAgain(alone.again[0].fields)).toBe('without Tier__c, Status__c');

      const both = await decide([refusedNext(STATUS, unnamed)]);
      expect(both.again[0].payload).toEqual({
        Name: 'A',
        Email__c: 'user-0a1b2c3d@example.test',
      });
    });
  });

  /** Send a record again as a load does until it is in, or goes no further. */
  async function untilSettled(
    payload: Record<string, unknown>,
    answer: (row: Record<string, unknown>) => RecordRefused['outcome'],
    rule?: PicklistRule,
  ) {
    let writes = 1;
    let last: RecordRefused = { referenceId: 'Account-000001', payload, outcome: answer(payload) };
    for (;;) {
      if (last.outcome.success) return { writes, sent: last.sent, failed: [] };
      const { again, failed } = await decide([last], rule);
      if (again.length === 0) return { writes, sent: last.sent, failed };
      const [sent] = again;
      last = {
        referenceId: 'Account-000001',
        payload: sent.payload,
        outcome: answer(sent.payload),
        sent,
      };
      writes++;
    }
  }

  it('goes in without each of four values the target refuses, one a write, whatever the order', async () => {
    for (const [name, order] of ordersOf(['list', 'address', 'sender', 'price'])) {
      const answer = answersInTurn(order.map((each) => REFUSALS[each]));
      const { writes, sent } = await untilSettled({ Name: 'A', ...REFUSED_VALUES }, answer);

      expect(writes, name).toBe(5);
      expect(sent?.payload, name).toEqual({ Name: 'A' });
      expect(
        sent?.fields.map(({ field }) => field),
        name,
      ).toEqual(order.map((each) => REFUSALS[each].fields[0]));
    }
  });

  it('goes without a value its declared rule gives once that one is refused too', async () => {
    const { writes, sent } = await untilSettled(
      { Name: 'A', Tier__c: 'Gold' },
      answersInTurn([REFUSALS.list]),
      { action: 'replace', value: 'Silver' },
    );

    expect(writes).toBe(3);
    expect(sent?.payload).toEqual({ Name: 'A' });
    expect(howSentAgain(sent?.fields ?? [])).toBe('without Tier__c');
  });

  it('goes no further once rules refused it three times, and says so, the address its last one reads named', async () => {
    const fields = ['A__c', 'B__c', 'C__c', 'D__c'];
    const byRules = answersInTurn(
      fields.map((field) => ({ ...REFUSALS.price, message: 'Not so', fields: [field] })),
    );
    const row = Object.fromEntries(fields.map((field) => [field, 1]));

    const { writes, failed } = await untilSettled(row, byRules);
    expect(writes).toBe(4);
    expect(failed[0].errors[0]).toBe(
      'FIELD_CUSTOM_VALIDATION_EXCEPTION: Not so — Already sent again 3 times without the ' +
        'fields the validation rules of the target refused, the most a load does, it was not ' +
        'sent again.',
    );

    const gone = Array.from({ length: 3 }, () => [
      { field: 'A__c', refusedBy: 'validation-rule' as const, reason: '' },
    ]);
    const payload = { D__c: 1, Email__c: ADDRESS };
    const readsIt = ValidationRulesOrg.refusal('Not so', ['D__c']);
    const last = await decide([
      {
        ...refusal(payload, readsIt),
        sent: {
          referenceId: 'Account-000001',
          payload,
          fields: [],
          errors: [],
          firstErrors: ['first'],
          tried: new Map([['Email__c', { first: ADDRESS, tried: 9 }]]),
          othersLeft: gone,
        },
      },
    ]);
    expect(last.again).toEqual([]);
    expect(last.failed[0].errors[0]).toContain(
      'none of the other forms that reach no one was taken. Already sent again 3 times without ' +
        'the fields the validation rules of the target refused, the most a load does, it was ' +
        'not sent again.',
    );
  });

  describe('refused then for want of a value its list had refused', () => {
    const MISSING: SaveErrorDetail = {
      statusCode: 'REQUIRED_FIELD_MISSING',
      message: 'Required fields are missing: [Tier__c]',
      fields: ['Tier__c'],
    };
    const payload = { Name: 'A', Tier__c: 'Gold' };
    const lists = {
      describe: async () => [{ name: 'Tier__c', picklistValues: ['Bronze', 'Silver', 'Gold'] }],
      recordTypePicklists: async () =>
        new Map([['Tier__c', { values: ['Silver', 'Gold'], defaultValue: null }]]),
    };
    /** The record once it went without its tier, refused for want of one. */
    const wanting = async (): Promise<RecordRefused> => {
      const [sent] = (await decide([refusal(payload, GOLD)])).again;
      return { ...refusal(sent.payload, MISSING), sent };
    };

    it('goes with the first value its record type takes, and says it is the first of the list', async () => {
      const { again, failed } = await decide(
        [await wanting()],
        { action: 'clear' },
        { lists, firstSent: payload },
      );

      expect(failed).toEqual([]);
      expect(again[0].payload).toEqual({ Name: 'A', Tier__c: 'Silver' });
      expect(again[0].fields).toEqual([
        {
          field: 'Tier__c',
          refusedBy: 'restricted-picklist',
          reason: `${GOLD.statusCode}: ${GOLD.message}`,
          replacedWith: 'Silver',
          firstOfList: true,
        },
      ]);

      // Refused with that one too, it stays so.
      const last = await decide([{ ...refusal(again[0].payload, GOLD), sent: again[0] }]);
      expect(last.again).toEqual([]);
      expect(last.failed[0].errors.at(-1)).toMatch(
        /^Sent again with Tier__c set to "Silver" after the first refusal: /,
      );
    });

    it('stays refused where the target names no value it takes', async () => {
      const { again, failed } = await decide([await wanting()], undefined, { firstSent: payload });

      expect(again).toEqual([]);
      expect(failed[0].errors[0]).toContain('REQUIRED_FIELD_MISSING');
    });
  });

  it("leaves refused a record for any other error, its words the target's own", async () => {
    const record = refusal(
      { Name: 'A', Email__c: ADDRESS },
      { statusCode: 'REQUIRED_FIELD_MISSING', message: 'Industry', fields: ['Industry'] },
    );

    const { again, failed } = await decide([record]);

    expect(again).toEqual([]);
    expect(failed).toEqual([{ referenceId: 'Account-000001', errors: errorsOfTheRefused(record) }]);
    expect(failed[0].errors).toEqual(['REQUIRED_FIELD_MISSING: Industry']);
  });
});
