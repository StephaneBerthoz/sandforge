import { describe, expect, it } from 'vitest';

import { quotesAStatement, withoutItsStatement } from './quotedStatement';

/** A refusal as Salesforce writes it: the statement, a caret under a word of it, and why. */
const quoted = (code: string, why: string): string =>
  `${code}: \nSELECT Id, Ssn__c FROM Lead WHERE Email = 'x'\n           ^\nERROR at Row:1:Column:12\n${why}`;

it('knows a statement an org quotes, on several lines or on one', () => {
  const said = quoted('INVALID_FIELD', 'No such column.');
  expect(quotesAStatement(said)).toBe(true);
  expect(quotesAStatement(said.replace(/\s+/g, ' '))).toBe(true);
  expect(quotesAStatement('INVALID_FIELD: No such column.')).toBe(false);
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

  const column = (field: string, object: string): string =>
    `No such column '${field}' on entity '${object}'.`;

  it.each([
    [
      'of two objects that both quote one',
      `Not read: Account (${quoted('INVALID_FIELD', column('A__c', 'Account'))}), ` +
        `Contact (${quoted('INVALID_FIELD', column('B__c', 'Contact'))}). Nothing was written.`,
      `Not read: Account (INVALID_FIELD: ${column('A__c', 'Account')}), ` +
        `Contact (INVALID_FIELD: ${column('B__c', 'Contact')}). Nothing was written.`,
    ],
    [
      'of an object that quotes none, before one that does',
      'Account (REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.), ' +
        `Contact (${quoted('INVALID_FIELD', column('B__c', 'Contact'))})`,
      'Account (REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.), ' +
        `Contact (INVALID_FIELD: ${column('B__c', 'Contact')})`,
    ],
    [
      'of three, the last quoting none',
      [
        quoted('INVALID_FIELD', column('A__c', 'Account')),
        quoted('MALFORMED_QUERY', "unexpected token: 'x'"),
        'QUERY_TIMEOUT: too long',
      ].join('; '),
      `INVALID_FIELD: ${column('A__c', 'Account')}; MALFORMED_QUERY: unexpected token: 'x'; ` +
        'QUERY_TIMEOUT: too long',
    ],
    [
      'of two that came without their code',
      `Account (\nSELECT A__c FROM Account\n ^\nERROR at Row:1:Column:8\n${column('A__c', 'Account')}), ` +
        `Contact (\nFROM Contact WHERE Id IN ('x')\n ^\nERROR at Row:1:Column:8\n${column('B__c', 'Contact')})`,
      `Account (${column('A__c', 'Account')}), Contact (${column('B__c', 'Contact')})`,
    ],
  ])('takes out every statement, and gives each its own reason: %s', (_label, said, kept) => {
    expect(withoutItsStatement(said)).toBe(kept);
    expect(withoutItsStatement(said.replace(/\s+/g, ' '))).toBe(kept);
  });

  it.each([
    ['a date the statement compares with', 'CreatedDate = THIS_MONTH AND Bad__c = 1'],
    ['a number of days', 'CreatedDate > LAST_N_DAYS:30 AND Bad__c = 1'],
    ['a value that reads as a code', "Name = 'see ERR_CODE: 7' AND Bad__c = 1"],
  ])('takes no word of the statement for the code of the refusal: %s', (_label, where) => {
    const said =
      `Reading Lead: INVALID_FIELD: \nSELECT Id FROM Lead WHERE ${where}\n   ^\n` +
      'ERROR at Row:1:Column:40\nNo such column.';
    expect(withoutItsStatement(said)).toBe('Reading Lead: INVALID_FIELD: No such column.');
  });

  it('leaves a refusal that quotes none as it is', () => {
    for (const said of ['QUERY_TIMEOUT: too long', 'No access to Chatter.']) {
      expect(withoutItsStatement(said)).toBe(said);
    }
  });
});
