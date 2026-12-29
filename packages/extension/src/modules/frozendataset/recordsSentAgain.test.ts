import { describe, expect, it, vi } from 'vitest';
import { RefusingRules } from '../forge/stages/refusingRules.js';
import type { SaveErrorDetail } from '../../core/common/existingRecordMatch.js';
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

/** Decide on `refused` in an org that holds one rule, which reads the address. */
async function decide(
  refused: RecordRefused[],
  rule: PicklistRule = { action: 'clear' },
  { spent = false } = {},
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
    spent,
  });
  return { ...decided, fields, org };
}

describe('recordsSentAgain', () => {
  it('goes without a value a picklist refused, or with the one its rule declares, and asks the target nothing', async () => {
    const refused = [refusal({ Name: 'A', Tier__c: 'Gold', Email__c: ADDRESS }, GOLD)];

    const cleared = await decide(refused);
    expect(cleared.again[0]).toMatchObject({
      payload: { Name: 'A', Email__c: ADDRESS },
      formed: false,
    });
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
      formed: true,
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
      formed: true,
    });
  });

  it('goes without a text a rule refused that happens to be a number kept for fiction, and gives it no other form', async () => {
    const named = ValidationRulesOrg.refusal('Not so', ['Badge__c']);
    const { again } = await decide([
      refusal({ Name: 'A', Badge__c: '+33639981234', Phone: '+33639981235' }, named),
    ]);

    expect(again[0]).toMatchObject({
      payload: { Name: 'A', Phone: '+33639981235' },
      formed: false,
    });
    expect(again[0].payload).not.toHaveProperty('Badge__c');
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

    it('goes no second time without a field that is neither, and says so', async () => {
      const refusedNext = await withoutTier({ Status__c: 'Open' });

      const alone = await decide([refusedNext(STATUS)]);
      expect(alone.again).toEqual([]);
      expect(alone.failed[0].errors[0]).toBe(
        'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: Gold ' +
          '— Already sent again for a field a refusal named, which a load does once, it was ' +
          'not sent again.',
      );

      const both = await decide([refusedNext(STATUS, unnamed)]);
      expect(both.again).toEqual([]);
      expect(both.failed[0].errors[0]).toContain(
        'Validation rule Ours of the target refused the row without naming a field. It reads ' +
          'Email__c, which the run wrote unreachable: already sent again for a field a ' +
          'refusal named, which a load does once, it was not sent again.',
      );
    });

    it('goes no further once it went as many times as a load sends one, the rule read all the same', async () => {
      const refusedNext = await withoutTier();
      const last = await decide([refusedNext(unnamed)], { action: 'clear' }, { spent: true });

      expect(last.again).toEqual([]);
      expect(last.failed[0].errors[0]).toContain(
        'It reads Email__c, which the run wrote unreachable: already sent again 7 times, the ' +
          'most a load does, it was not sent again.',
      );
      expect(last.failed[0].errors[0]).not.toContain('something else');
      const named = await decide([refusedNext(STATUS)], { action: 'clear' }, { spent: true });
      expect(named.failed[0].errors[0]).toContain(
        'Already sent again 7 times, the most a load does, it was not sent again.',
      );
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
