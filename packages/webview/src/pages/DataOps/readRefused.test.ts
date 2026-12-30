import { beforeAll, describe, expect, it } from 'vitest';

import i18n from '../../i18n';
import en from '../../i18n/locales/en.json';
import fr from '../../i18n/locales/fr.json';
import { quotesAStatement, readRefusedWords, withoutItsStatement } from './readRefused';

const t = (key: string, options?: Record<string, unknown>): string => i18n.t(key, options ?? {});
const { readRefused } = en.dataops;
const filled = (text: string, values: Record<string, string>): string =>
  Object.entries(values).reduce((said, [name, value]) => said.replace(`{{${name}}}`, value), text);

/** A refusal as Salesforce writes it: the statement, a caret under a word of it, and why. */
const quoted = (code: string, why: string): string =>
  `${code}: \nSELECT Id, Ssn__c FROM Lead WHERE Email = 'x'\n           ^\nERROR at Row:1:Column:12\n${why}`;

const NO_COLUMN =
  "No such column 'Ssn__c' on entity 'Lead'. If you are attempting to use a custom field, be sure to append the '__c' after the custom field name.";

beforeAll(() => {
  i18n.addResourceBundle('fr', 'translation', fr);
});

describe('readRefusedWords', () => {
  it.each([
    [quoted('INVALID_FIELD', NO_COLUMN), 'field', { field: 'Ssn__c', object: 'Lead' }],
    [
      "INVALID_FIELD: No such column 'Ssn__c' on sobject of type Lead",
      'field',
      { field: 'Ssn__c', object: 'Lead' },
    ],
    [
      quoted('INVALID_TYPE', "sObject type 'Visit__c' is not supported. If you are attempting"),
      'object',
      { object: 'Visit__c' },
    ],
    ['QUERY_TIMEOUT: Your query request was running for too long.', 'tooMuch', {}],
    ['OPERATION_TOO_LARGE: exceeded 100000 distinct who/what ids', 'tooMuch', {}],
    ['Reading Lead failed (SERVER_UNAVAILABLE)', 'busy', {}],
    ['REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.', 'requests', {}],
    ['REQUEST_LIMIT_EXCEEDED: ConcurrentRequests Limit exceeded.', 'busy', {}],
    ['MALFORMED_QUERY: unexpected token', 'other', {}],
    [quoted('INVALID_SOMETHING', 'field cannot be grouped'), 'other', {}],
    [
      'INVALID_TYPE_FOR_OPERATION: entity type ProcessInstanceHistory does not support query',
      'other',
      {},
    ],
  ] as const)('says %j by what to do, its code beside', (said, key, values) => {
    const code = /[A-Z]+(?:_[A-Z]+)+/.exec(said)?.[0] ?? '';
    const words = readRefusedWords(said, t);
    expect(words).toBe(filled(readRefused[key], { ...values, code }));
    expect(words).not.toMatch(/SELECT|\^|Row:|\{\{/);
  });

  it('is in the language of the interface', async () => {
    await i18n.changeLanguage('fr');
    try {
      expect(readRefusedWords('QUERY_TIMEOUT', t)).toBe(
        filled(fr.dataops.readRefused.tooMuch, { code: 'QUERY_TIMEOUT' }),
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('leaves the refusal of a write, and any other sentence, to its own words', () => {
    for (const said of [
      'FIELD_CUSTOM_VALIDATION_EXCEPTION: Fill the phone first.',
      'No access to Chatter.',
      'UNABLE_TO_LOCK_ROW',
      'ENOSPC: no space left on device',
    ]) {
      expect(readRefusedWords(said, t)).toBeUndefined();
      expect(quotesAStatement(said)).toBe(false);
    }
  });

  it('knows a statement quoted on one line, as a log or a journal keeps it', () => {
    const said = quoted('INVALID_FIELD', NO_COLUMN).replace(/\s+/g, ' ');
    expect(quotesAStatement(said)).toBe(true);
    expect(readRefusedWords(said, t)).toContain('the field Ssn__c of Lead');
  });
});

describe('withoutItsStatement', () => {
  it('keeps the code of a refusal and why, on several lines or on one', () => {
    const said = quoted('INVALID_FIELD', "No such column 'Ssn__c' on entity 'Lead'.");
    const kept = "INVALID_FIELD: No such column 'Ssn__c' on entity 'Lead'.";
    expect(withoutItsStatement(said)).toBe(kept);
    expect(withoutItsStatement(said.replace(/\s+/g, ' '))).toBe(kept);
    expect(withoutItsStatement(`Reading Lead: ${said}`)).toBe(`Reading Lead: ${kept}`);
    expect(withoutItsStatement('SELECT Id FROM ^ ERROR at Row:1:Column:15 unexpected end')).toBe(
      'unexpected end',
    );
  });

  it('leaves a refusal that quotes none as it is', () => {
    for (const said of ['QUERY_TIMEOUT: too long', 'No access to Chatter.']) {
      expect(withoutItsStatement(said)).toBe(said);
    }
  });
});
