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

  it('leaves a refusal that quotes none as it is', () => {
    for (const said of ['QUERY_TIMEOUT: too long', 'No access to Chatter.']) {
      expect(withoutItsStatement(said)).toBe(said);
    }
  });
});
