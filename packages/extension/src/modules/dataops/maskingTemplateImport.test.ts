import { describe, expect, it } from 'vitest';
import {
  MASKING_TEMPLATE_FILE_MAX_CHARS,
  TEMPLATE_NAME_MAX_LENGTH,
  maskingTemplateFileText,
} from '@sandforge/shared';

import { ANONYMIZATION_TEMPLATES } from '../../bridge/templates/anonymizationTemplates.js';
import { freeTemplateName, problemsText, readTemplateFile } from './maskingTemplateImport.js';

describe('readTemplateFile', () => {
  it('reads back every template that ships, as its export wrote it, with the same rules', () => {
    for (const template of ANONYMIZATION_TEMPLATES) {
      const read = readTemplateFile(maskingTemplateFileText(template), 'export.json');
      expect(read).toEqual({
        ok: true,
        template: {
          name: template.name,
          rules: template.rules.map((rule) => ({
            fieldPattern: rule.fieldPattern,
            ruleType: rule.ruleType,
            ...('config' in rule ? { config: rule.config } : {}),
          })),
        },
      });
    }
  });

  it('names a file of rules alone after the file, as --rules does', () => {
    const read = readTemplateFile(
      JSON.stringify([{ fieldPattern: 'Contact.Email', ruleType: 'hash' }]),
      'contacts.json',
    );
    expect(read).toEqual({
      ok: true,
      template: {
        name: 'Rules from contacts.json',
        rules: [{ fieldPattern: 'Contact.Email', ruleType: 'hash' }],
      },
    });
  });

  it('says what is wrong with each rule, by its number and its field', () => {
    const read = readTemplateFile(
      JSON.stringify({
        name: 'Broken',
        rules: [
          { fieldPattern: 'Contact.Email', ruleType: 'hash' },
          { fieldPattern: 'Contact.Phone', ruleType: 'truncate' },
          { fieldPattern: 'Email', ruleType: 'fake' },
          { fieldPattern: 'Contact.Title', ruleType: 'encrypt' },
        ],
      }),
      'broken.json',
    );
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.problems).toEqual([
      {
        rule: 2,
        field: 'Contact.Phone',
        code: 'truncateLengthMissing',
        params: { max: 255 },
        message: 'A Truncate rule needs how many characters it keeps, 1 to 255',
      },
      { rule: 3, field: 'Email', code: 'fieldInvalid', message: 'Expected Object.Field' },
      expect.objectContaining({
        rule: 4,
        field: 'Contact.Title',
        code: 'method',
        params: { methods: expect.stringContaining('truncate') },
      }),
    ]);
  });

  it('names the rule that gives a field a second rule, and the first one', () => {
    const read = readTemplateFile(
      JSON.stringify({
        name: 'Twice',
        rules: [
          { fieldPattern: 'Contact.Email', ruleType: 'hash' },
          { fieldPattern: 'Contact.Phone', ruleType: 'nullify' },
          { fieldPattern: 'contact.email', ruleType: 'fake' },
        ],
      }),
      'twice.json',
    );
    expect(read).toEqual({
      ok: false,
      problems: [
        {
          rule: 3,
          field: 'contact.email',
          code: 'twice',
          params: { rule: 1 },
          message: 'Rule 1 masks this field already: a field takes one rule',
        },
      ],
    });
  });

  it('refuses a salt beside the rules, which it saved and dropped without a word', () => {
    const read = readTemplateFile(
      JSON.stringify({
        name: 'Salted',
        salt: 'a-secret',
        rules: [{ fieldPattern: 'Contact.Email', ruleType: 'hash' }],
      }),
      'salted.json',
    );
    expect(read).toEqual({
      ok: false,
      problems: [
        {
          code: 'salt',
          params: { keys: 'salt' },
          message:
            'A template carries no salt: the run draws its key as it starts. Take salt out of the file',
        },
      ],
    });
  });

  it('names a key the file holds beside the name and the rules, and saves nothing', () => {
    const read = readTemplateFile(
      JSON.stringify({
        name: 'Described',
        description: 'From the other machine',
        rules: [{ fieldPattern: 'Contact.Email', ruleType: 'hash' }],
      }),
      'described.json',
    );
    expect(read).toEqual({
      ok: false,
      problems: [
        {
          code: 'keys',
          params: { keys: 'description' },
          message: '"description" is not a key of a template, which takes name and rules',
        },
      ],
    });
  });

  it('refuses a salt, which no template carries', () => {
    const read = readTemplateFile(
      JSON.stringify({
        name: 'Salted',
        rules: [
          { fieldPattern: 'Contact.Email', ruleType: 'hash', config: { hashSalt: 'a-secret' } },
        ],
      }),
      'salted.json',
    );
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.problems).toEqual([
      {
        rule: 1,
        field: 'Contact.Email',
        code: 'salt',
        params: { keys: 'hashSalt' },
        message:
          'A template carries no salt: the run draws its key as it starts. Take hashSalt out of the file',
      },
    ]);
  });

  it('says a file that is not JSON, or holds no rule, is not a template', () => {
    const notJson = readTemplateFile('{ name: ', 'bad.json');
    expect(notJson.ok).toBe(false);
    if (!notJson.ok) expect(notJson.problems[0]?.message).toMatch(/^Not JSON: /);

    const empty = readTemplateFile(JSON.stringify({ name: 'Empty', rules: [] }), 'empty.json');
    expect(empty.ok).toBe(false);
    if (!empty.ok)
      expect(empty.problems[0]).toMatchObject({ message: expect.stringMatching(/rule/i) });
    if (!empty.ok) expect(empty.problems[0]?.rule).toBeUndefined();
  });

  it('gives every problem a code, whatever the file holds wrong', () => {
    const rule = { fieldPattern: 'Contact.Email', ruleType: 'hash' };
    const codes = (file: unknown): string[] => {
      const read = readTemplateFile(
        typeof file === 'string' ? file : JSON.stringify(file),
        'rules.json',
      );
      return read.ok ? [] : read.problems.map(({ code }) => code);
    };
    const ruled = (over: object): string[] => codes({ name: 'One', rules: [{ ...rule, ...over }] });

    expect(codes('{ name: ')).toEqual(['notJson']);
    expect(codes(' '.repeat(MASKING_TEMPLATE_FILE_MAX_CHARS + 1))).toEqual(['tooLong']);
    expect([codes('"text"'), codes({ name: 'None' })]).toEqual([['shape'], ['shape']]);
    expect(codes({ name: ' ', rules: [rule] })).toEqual(['nameMissing']);
    expect(codes({ name: 'x'.repeat(500), rules: [rule] })).toEqual(['nameLong']);
    expect(codes({ name: 'Empty', rules: [] })).toEqual(['noRule']);
    expect(
      codes(Array.from({ length: 5000 }, (_, n) => ({ ...rule, fieldPattern: `C.F${n}` }))),
    ).toEqual(['tooManyRules']);
    expect(ruled({ ruleType: 'constant' })).toEqual(['constantValueMissing']);
    expect(new Set(ruled({ ruleType: 'mask', config: { maskKeepLast: -1 } }))).toEqual(
      new Set(['maskKeepLastInvalid']),
    );
    expect(ruled({ ruleType: 'truncate', config: { truncateLength: '5' } })).toEqual([
      'truncateLengthMissing',
    ]);
    expect(ruled({ config: { truncateLength: 5 } })).toEqual(['settingNotTaken']);
    expect(ruled({ config: { length: 5 } })).toEqual(['settingKeys']);
    expect(
      ruled({ ruleType: 'truncate', config: { truncateLength: 5, truncateKeep: 'mid' } }),
    ).toEqual(['value']);
    expect(codes({ name: 'One', rules: ['Contact.Email'] })).toEqual(['value']);
  });

  it('refuses a file longer than any template', () => {
    const read = readTemplateFile(' '.repeat(MASKING_TEMPLATE_FILE_MAX_CHARS + 1), 'huge.json');
    expect(read.ok).toBe(false);
  });
});

describe('problemsText', () => {
  it('puts the file and every problem in one message, each rule by its number and field', () => {
    expect(
      problemsText('broken.json', [
        {
          rule: 2,
          field: 'Contact.Phone',
          message: 'A Truncate rule needs how many characters it keeps, 1 to 255',
        },
        { message: 'name: Too long' },
      ]),
    ).toBe(
      'broken.json is not a masking template SandForge can import. ' +
        'Rule 2 (Contact.Phone): A Truncate rule needs how many characters it keeps, 1 to 255. ' +
        'name: Too long.',
    );
  });

  it('refuses a setting written beside a rule’s config, and a salt in a rule', () => {
    const read = readTemplateFile(
      JSON.stringify({
        name: 'Beside',
        rules: [
          { fieldPattern: 'Contact.Phone', ruleType: 'mask', maskKeepLast: 4 },
          { fieldPattern: 'Contact.Email', ruleType: 'hash', hashSalt: 'a-secret' },
          { fieldPattern: 'Contact.Title', ruleType: 'redact', description: 'their job' },
        ],
      }),
      'beside.json',
    );
    expect(read).toEqual({
      ok: false,
      problems: [
        {
          rule: 1,
          field: 'Contact.Phone',
          code: 'ruleKeys',
          params: { keys: 'maskKeepLast' },
          message:
            '"maskKeepLast" is not a key of a masking rule, which takes fieldPattern, ruleType, ' +
            'config. Write it inside config',
        },
        {
          rule: 2,
          field: 'Contact.Email',
          code: 'salt',
          params: { keys: 'hashSalt' },
          message:
            'A template carries no salt: the run draws its key as it starts. Take hashSalt out of ' +
            'the file',
        },
      ],
    });
  });
});

describe('freeTemplateName', () => {
  it('keeps a name no template goes by', () => {
    expect(freeTemplateName('Contacts', ['GDPR Standard'])).toBe('Contacts');
  });

  it('numbers a name another template goes by, whatever its case, with the first number free', () => {
    expect(freeTemplateName('GDPR Standard', ['gdpr standard', 'GDPR Standard (2)'])).toBe(
      'GDPR Standard (3)',
    );
  });

  it('shortens a long name so the number fits', () => {
    const long = 'x'.repeat(TEMPLATE_NAME_MAX_LENGTH);
    const free = freeTemplateName(long, [long]);
    expect(free).toHaveLength(TEMPLATE_NAME_MAX_LENGTH);
    expect(free.endsWith(' (2)')).toBe(true);
  });
});
