import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, it, expect } from 'vitest';
import { TEMPLATE_FIELD_PATTERN, savedTemplateRuleSchema } from '@sandforge/shared';
import type { AnonymizationTemplateRule } from '@sandforge/shared';

import { AnonymizationEngine } from '../../modules/dataops/AnonymizationEngine.js';
import { personAccountFieldOf } from '../../modules/dataops/personAccountMasking.js';
import { ANONYMIZATION_TEMPLATES } from './anonymizationTemplates.js';
import { realDescribe } from '../../test/realDescribes.js';

/** The methods the DataOps masking engine applies; any other name is left as it is. */
const ENGINE_METHODS = [
  'mask',
  'hash',
  'fake',
  'nullify',
  'shuffle',
  'truncate',
  'constant',
  'preserve_format',
  'redact',
];

/** The fields a template that ships names, as `Object.Field`. */
function fieldsOf(id: string): string[] {
  return (ANONYMIZATION_TEMPLATES.find((t) => t.id === id)?.rules ?? []).map(
    (rule) => rule.fieldPattern,
  );
}

/**
 * The standard fields that hold a contact's, a lead's or a case's personal
 * data: their phones and fax, birthdate, other address, the coordinates of
 * their addresses, assistant, the requester a web form gave a case, and the
 * free text of their description. GDPR Standard names none of them, and
 * leaves them in clear.
 */
const PERSONAL_FIELDS_GDPR_STANDARD_LEAVES = [
  'Contact.MobilePhone',
  'Contact.HomePhone',
  'Contact.OtherPhone',
  'Contact.Birthdate',
  'Contact.OtherStreet',
  'Contact.OtherCity',
  'Contact.OtherPostalCode',
  'Contact.Fax',
  'Contact.MailingLatitude',
  'Contact.MailingLongitude',
  'Contact.OtherLatitude',
  'Contact.OtherLongitude',
  'Contact.AssistantName',
  'Contact.AssistantPhone',
  'Contact.Description',
  'Lead.MobilePhone',
  'Lead.Fax',
  'Lead.City',
  'Lead.PostalCode',
  'Lead.Latitude',
  'Lead.Longitude',
  'Lead.Description',
  'Case.SuppliedName',
  'Case.SuppliedEmail',
  'Case.SuppliedPhone',
  'Case.Description',
];

/** The fields GDPR Standard and CCPA California named when they shipped, unchanged since. */
const SHIPPED_FIELDS: Record<string, string[]> = {
  'tpl-gdpr-standard': [
    'Contact.FirstName',
    'Contact.LastName',
    'Contact.Email',
    'Contact.Phone',
    'Contact.MailingStreet',
    'Contact.MailingCity',
    'Contact.MailingPostalCode',
    'Lead.FirstName',
    'Lead.LastName',
    'Lead.Email',
    'Lead.Phone',
    'Lead.Street',
    'Account.BillingStreet',
    'Account.Phone',
  ],
  'tpl-ccpa-california': [
    'Contact.FirstName',
    'Contact.LastName',
    'Contact.Email',
    'Contact.Phone',
    'Contact.MailingStreet',
    'Contact.MailingCity',
    'Contact.MailingPostalCode',
    'Contact.Birthdate',
    'Lead.Email',
    'Lead.Phone',
  ],
};

/** The person account fields that hold, on an account, what those Contact fields hold. */
const PERSON_ACCOUNT_FIELDS = new Set([
  'PersonMobilePhone',
  'PersonHomePhone',
  'PersonOtherPhone',
  'PersonBirthdate',
  'PersonOtherStreet',
  'PersonOtherCity',
  'PersonOtherPostalCode',
  // A person account shares its fax with its account, as its phone.
  'Fax',
  'PersonMailingLatitude',
  'PersonMailingLongitude',
  'PersonOtherLatitude',
  'PersonOtherLongitude',
  'PersonAssistantName',
  'PersonAssistantPhone',
]);

describe('what the templates that ship cover', () => {
  // A masking is refused whole for a rule on a field the user may not write:
  // the user takes the rule off a template of their own, never off these.
  it('masks only fields an org lets a user edit', () => {
    const fields = ANONYMIZATION_TEMPLATES.flatMap((template) =>
      template.rules.map((rule) => rule.fieldPattern),
    );
    const closed = fields.filter((pattern) => {
      const [object, field] = pattern.split('.');
      return !realDescribe(object)?.fields[field]?.includes('update');
    });
    expect(fields.length).toBeGreaterThan(40);
    expect(closed).toEqual([]);
  });

  it('masks in GDPR Complete every personal field GDPR Standard leaves, the descriptions redacted', () => {
    const rules = ANONYMIZATION_TEMPLATES.find((t) => t.id === 'tpl-gdpr-complete')?.rules ?? [];

    expect(fieldsOf('tpl-gdpr-complete')).toEqual(
      expect.arrayContaining(PERSONAL_FIELDS_GDPR_STANDARD_LEAVES),
    );
    for (const field of [
      'Contact.Description',
      'Lead.Description',
      'Account.Description',
      'Case.Description',
    ]) {
      expect(rules.find((r) => r.fieldPattern === field)?.ruleType, field).toBe('redact');
    }
  });

  it('says of GDPR Complete what it leaves: middle names, states and countries, which no rule names', () => {
    const complete = ANONYMIZATION_TEMPLATES.find((t) => t.id === 'tpl-gdpr-complete');
    const named = fieldsOf('tpl-gdpr-complete').filter((f) => /MiddleName|State|Country/.test(f));

    // An org without middle names lacks the field, and a rule on it would refuse the whole run.
    expect(named).toEqual([]);
    expect(complete?.description).toContain('Middle names, states and countries stay');
  });

  it('masks in GDPR Complete every field GDPR Standard masks, the same way', () => {
    const standard = ANONYMIZATION_TEMPLATES.find((t) => t.id === 'tpl-gdpr-standard')?.rules;
    const complete = ANONYMIZATION_TEMPLATES.find((t) => t.id === 'tpl-gdpr-complete')?.rules;

    expect(complete).toEqual(expect.arrayContaining([...(standard ?? [])]));
  });

  it('writes every email address, whatever the template, at a domain that receives no mail', () => {
    const engine = new AnonymizationEngine(undefined, 'test');
    const written = ANONYMIZATION_TEMPLATES.flatMap((template) =>
      template.rules
        .filter((rule) => rule.fieldPattern.endsWith('Email'))
        .map((rule) => {
          const [objectApiName, fieldApiName] = rule.fieldPattern.split('.');
          const value = engine.applyRule('john@acme.com', {
            objectApiName,
            fieldApiName,
            method: rule.ruleType,
            config: { ...('config' in rule ? rule.config : {}), hashSalt: 'test' },
          });
          return `${template.id} ${rule.fieldPattern} ${String(value)}`;
        }),
    );

    expect(written.length).toBeGreaterThan(0);
    expect(written.filter((line) => !line.endsWith('@example.invalid'))).toEqual([]);
  });

  it.each(Object.entries(SHIPPED_FIELDS))(
    'keeps %s to the fields it named: a run of it that passed is not refused over a field it never named',
    (id, fields) => {
      // A describe lists only what the connected user may read: a template
      // naming one more field refuses, `MASKING_FIELDS_UNSEEN`, every run of
      // a user from whom field-level security hides it.
      expect(fieldsOf(id)).toEqual(fields);
    },
  );

  it('gives each Contact field of GDPR Complete the person account field that holds it on an account', () => {
    const derived = PERSONAL_FIELDS_GDPR_STANDARD_LEAVES.filter((f) => f.startsWith('Contact.'))
      .map((f) => personAccountFieldOf(f.split('.')[1]))
      .filter((field): field is string => field !== undefined && field !== 'PersonDescription');
    expect(new Set(derived)).toEqual(PERSON_ACCOUNT_FIELDS);
  });

  it.each(ANONYMIZATION_TEMPLATES.map((t) => [t.name, t] as const))(
    'saves %s as the editor saves a template, every rule as it is',
    (_name, template) => {
      for (const rule of template.rules) {
        const { fieldPattern, ruleType } = rule;
        const config = 'config' in rule ? rule.config : undefined;
        expect(
          savedTemplateRuleSchema.safeParse({ fieldPattern, ruleType, config }).success,
          fieldPattern,
        ).toBe(true);
      }
    },
  );
});

/** Every rule of every template that ships, named by template and field. */
const RULES: Array<[string, AnonymizationTemplateRule]> = ANONYMIZATION_TEMPLATES.flatMap(
  (template) =>
    template.rules.map((rule): [string, AnonymizationTemplateRule] => [
      `${template.name} ${rule.fieldPattern}`,
      rule,
    ]),
);

describe('the masking templates that ship', () => {
  it.each(RULES)('%s names its field Object.Field, with a method DataOps applies', (_, rule) => {
    expect(rule.fieldPattern).toMatch(TEMPLATE_FIELD_PATTERN);
    expect(ENGINE_METHODS).toContain(rule.ruleType);
  });

  it('gives every constant the value it writes and every truncation the length it keeps', () => {
    // Without them the run wrote an empty website and emptied every postal
    // code, under names that promise a placeholder and a shortened code.
    const constants = RULES.filter(([, r]) => r.ruleType === 'constant');
    const truncations = RULES.filter(([, r]) => r.ruleType === 'truncate');
    expect(constants.length + truncations.length).toBeGreaterThan(0);
    for (const [where, rule] of constants) {
      expect(rule.config?.constantValue ?? '', where).toMatch(/\S/);
    }
    for (const [where, rule] of truncations) {
      expect(rule.config?.truncateLength ?? 0, where).toBeGreaterThan(0);
    }
  });

  it('promises for no template more than the fields it names, on the page as here', () => {
    const { shipped } = (
      JSON.parse(
        readFileSync(join(__dirname, '../../../../webview/src/i18n/locales/en.json'), 'utf8'),
      ) as { dataops: { shipped: Record<string, string> } }
    ).dataops;
    const said = ANONYMIZATION_TEMPLATES.map(({ description }) => description);
    expect(said.filter((words) => /\b(?:all|every|any)\b/i.test(words))).toEqual([]);
    expect(Object.values(shipped).sort()).toEqual([...said].sort());
  });

  it('carries no salt: the run supplies the key a hash is made with', () => {
    // A salt in a template ships to everyone who installs SandForge, and
    // anyone holding it can hash a list of addresses and match the digests.
    for (const [where, rule] of RULES) {
      expect(Object.keys(rule.config ?? {}), where).not.toContain('hashSalt');
    }
  });
});
