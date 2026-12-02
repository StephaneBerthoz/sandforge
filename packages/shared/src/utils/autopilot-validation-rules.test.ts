import { describe, it, expect } from 'vitest';
import type { AutopilotPlanValidationRules } from '../types/autopilot.types.js';
import { VALIDATION_REFUSAL, ruleOfRefusal } from './autopilot-validation-rules.js';

const list: AutopilotPlanValidationRules = {
  rules: [
    { objectApiName: 'Account', name: 'Provider_Only', message: 'Only providers.' },
    { objectApiName: 'Account', name: 'Twin_One', message: 'Same words.' },
    { objectApiName: 'Account', name: 'Twin_Two', message: 'Same words.' },
  ],
};
const refused = (message: string, statusCode = VALIDATION_REFUSAL) => ({ statusCode, message });

describe('ruleOfRefusal', () => {
  it('names the one rule of the object that says the words a record was refused with', () => {
    expect(ruleOfRefusal(list, 'account', refused(' Only providers. '))?.name).toBe(
      'Provider_Only',
    );
  });

  it('names none when two rules say the words, another object does, or another code refused', () => {
    expect(ruleOfRefusal(list, 'Account', refused('Same words.'))).toBeUndefined();
    expect(ruleOfRefusal(list, 'Contact', refused('Only providers.'))).toBeUndefined();
    expect(
      ruleOfRefusal(list, 'Account', refused('Only providers.', 'REQUIRED_FIELD_MISSING')),
    ).toBeUndefined();
  });
});
