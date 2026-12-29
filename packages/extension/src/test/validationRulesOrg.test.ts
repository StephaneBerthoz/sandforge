import { describe, it, expect } from 'vitest';
import { validationFormulaSoql, validationRulesSoql } from '../modules/forge/TargetGapReader.js';
import { ValidationRulesOrg } from './validationRulesOrg.js';

describe('ValidationRulesOrg', () => {
  it('lists the rules of the objects asked without their formula, and gives it by id', async () => {
    const org = new ValidationRulesOrg([
      { object: 'Contact', name: 'No_Invalid', message: 'No', formula: 'ISBLANK(Email)' },
      { object: 'Lead', name: 'Other', message: 'Other' },
    ]);

    const rows = await org.tooling(validationRulesSoql(['Contact']));

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ ValidationName: 'No_Invalid', ErrorMessage: 'No' });
    expect(rows[0]).not.toHaveProperty('Metadata');
    expect(await org.tooling(validationFormulaSoql(String(rows[0]['Id'])))).toEqual([
      { Metadata: { errorConditionFormula: 'ISBLANK(Email)' } },
    ]);
    expect(org.asked).toHaveLength(2);
  });

  it('keeps a formula the org does not give to itself', async () => {
    const org = new ValidationRulesOrg([{ object: 'Lead', name: 'Hidden', message: 'No' }]);
    const [rule] = await org.tooling(validationRulesSoql(['Lead']));

    expect(await org.tooling(validationFormulaSoql(String(rule['Id'])))).toEqual([
      { Metadata: null },
    ]);
  });

  it('refuses a row in the words of the rule, their quotes, ampersands and angle brackets as entities', () => {
    expect(
      ValidationRulesOrg.refusal(`No "fake" domain & no <other>, it's said`, ['Email']),
    ).toEqual({
      statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
      message: "No &quot;fake&quot; domain &amp; no &lt;other&gt;, it's said",
      fields: ['Email'],
    });
  });
});
