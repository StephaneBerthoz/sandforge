import { describe, expect, it } from 'vitest';
import { envFileSchema, envMaskResourceSchema } from '../schemas/env.schema';
import { maskingAsCode, type MaskingTemplateToCode } from './masking-as-code';

const SHIPPED: MaskingTemplateToCode = {
  id: 'tpl-gdpr-standard',
  name: 'GDPR Standard',
  rules: [{ fieldPattern: 'Contact.Email', ruleType: 'fake' }],
};

const SAVED: MaskingTemplateToCode = {
  id: 'user-1',
  name: 'Contacts — team',
  saved: true,
  rules: [
    { fieldPattern: 'Contact.Email', ruleType: 'fake', config: { salt: 'never', maskKeepLast: 2 } },
    { fieldPattern: 'Contact.Phone', ruleType: 'mask', config: { maskKeepLast: 4 } },
  ],
};

describe('maskingAsCode', () => {
  it('names a template that ships by its id, on the line and in the resource', () => {
    const code = maskingAsCode({ template: SHIPPED, org: 'uat' });
    expect(code.line).toBe(
      'npx sandforge dataops anonymize --dry-run --org uat --template tpl-gdpr-standard',
    );
    expect(code.resource?.keys).toEqual({ kind: 'mask', rules: { template: 'tpl-gdpr-standard' } });
    expect(code.rulesFile).toBeUndefined();
  });

  it("names one of the user's by its file on the line, and its rules as the file's own set", () => {
    const code = maskingAsCode({
      template: SAVED,
      org: 'uat',
      object: 'Contact',
      where: "MailingCountry = 'FR'",
    });
    expect(code.line).toBe(
      'npx sandforge dataops anonymize --dry-run --org uat --rules contacts-team.masking.json ' +
        '--object Contact --where "MailingCountry = \'FR\'"',
    );
    expect(code.rulesFile).toBe('contacts-team.masking.json');
    expect(code.resource?.keys).toEqual({
      kind: 'mask',
      rules: 'contacts-team',
      object: 'Contact',
      where: "MailingCountry = 'FR'",
    });
    expect(code.yaml).toContain('masking:\n  contacts-team:\n    rules:');
  });

  it('writes no salt: a rule keeps its field, its method and its setting alone', () => {
    const code = maskingAsCode({ template: SAVED, org: 'uat' });
    expect(code.yaml).not.toContain('salt');
    expect(code.yaml).not.toContain('never');
  });

  it('runs the automatic template by its flag, and gives no resource, which does not take it', () => {
    const code = maskingAsCode({
      template: {
        id: 'tpl-auto-personal',
        name: 'Recognized personal fields (automatic)',
        automatic: true,
        rules: [],
      },
      org: 'uat',
    });
    expect(code.line).toBe(
      'npx sandforge dataops anonymize --dry-run --org uat --anonymize-everything',
    );
    expect(code.resource).toBeUndefined();
    expect(code.yaml).toBeUndefined();
  });

  it('gives a resource, and a file around it, that the schema of sandforge.yaml takes', () => {
    for (const template of [SHIPPED, SAVED]) {
      const code = maskingAsCode({ template, org: 'uat', object: 'Contact' });
      if (code.resource === undefined) throw new Error('no resource');
      expect(envMaskResourceSchema.safeParse(code.resource.keys).error).toBeUndefined();
      const masking =
        typeof code.resource.keys['rules'] === 'string'
          ? {
              [code.resource.name]: {
                rules: [
                  { fieldPattern: 'Contact.Email', ruleType: 'fake' },
                  { fieldPattern: 'Contact.Phone', ruleType: 'mask', config: { maskKeepLast: 4 } },
                ],
              },
            }
          : undefined;
      const file = {
        version: 1,
        name: 'uat-after-refresh',
        targets: { kinds: ['sandbox'], sandboxes: [{ myDomain: 'acme--uat' }] },
        ...(masking ? { masking } : {}),
        resources: { [code.resource.name]: code.resource.keys },
      };
      expect(envFileSchema.safeParse(file).error).toBeUndefined();
    }
  });
});
