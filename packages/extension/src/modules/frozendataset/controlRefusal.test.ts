import { describe, expect, it } from 'vitest';
import { controlRefusalOf } from './controlRefusal.js';
import type { ControlViolation, NonReidentificationReport } from './NonReidentificationControl.js';
import { parsePseudonymRules } from './rulesFile.js';

const rules = parsePseudonymRules({
  rulesVersion: '1.0.0',
  rules: {
    'Case.Description': { generator: 'redact' },
    'Contact.LastName': { generator: 'lastName' },
  },
});

const reportOf = (...fields: string[]): Pick<NonReidentificationReport, 'checks'> => ({
  checks: [
    {
      name: 'substitution',
      passed: fields.length === 0,
      violations: fields.map((of, n): ControlViolation => {
        const [objectApiName, field] = of.split('.');
        const referenceId = `${objectApiName}-${n + 1}`;
        return { check: 'substitution', objectApiName, referenceId, field, detail: 'left' };
      }),
    },
  ],
});

describe('the refusal of a dataset by its control', () => {
  it('names each text something stayed in, once, with how many records and the rule that leaves it out', () => {
    expect(controlRefusalOf(reportOf('Case.Description', 'Case.Description'), rules)).toMatch(
      /^Non-reidentification control FAILED — nothing was written\. .* the texts redact keeps of Case\.Description \(2 records\): give such a field the generator "clear" in the rules file, .* extract again\.$/,
    );
  });

  it('says no such thing of a field another rule replaces', () => {
    expect(controlRefusalOf(reportOf('Contact.LastName'), rules)).toMatch(/failing checks\)\.$/);
  });

  it('names ten texts at most, and how many more there are', () => {
    const names = Array.from({ length: 12 }, (_, n) => `Text_${n + 1}__c`);
    const redacted = parsePseudonymRules({
      rulesVersion: '1.0.0',
      rules: Object.fromEntries(names.map((name) => [`Case.${name}`, { generator: 'redact' }])),
    });
    const said = controlRefusalOf(reportOf(...names.map((name) => `Case.${name}`)), redacted);
    expect(said).toContain('Case.Text_10__c (1 record) and 2 more: give');
    expect(said).not.toContain('Text_11__c');

    const withAName = parsePseudonymRules({
      rulesVersion: '1.0.0',
      rules: Object.fromEntries(
        [...names, 'SuppliedName'].map((name) => [`Case.${name}`, { generator: 'redact' }]),
      ),
    });
    expect(
      controlRefusalOf(
        reportOf(...[...names, 'SuppliedName'].map((name) => `Case.${name}`)),
        withAName,
      ),
    ).toContain('keeps of Case.SuppliedName (1 record), Case.Text_1__c (1 record)');
  });
});
