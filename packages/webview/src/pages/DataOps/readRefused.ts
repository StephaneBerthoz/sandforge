/**
 * What an org refuses a reading of the DataOps page with, in words its reader
 * can act on.
 *
 * Salesforce quotes the statement it refuses and points a caret at a word of
 * it: SQL that whoever answers a person's request neither wrote nor can
 * correct. What they can do is told by its code: an access to give, a moment
 * to wait. The refusal of a write is no matter of this: what the org says
 * there is mostly the rule of an administrator, in their own words.
 */

import type { Translate } from '../../utils/refusalSentences';

/** The code of a refusal, in front of it or after what SandForge says first. */
const CODE = /(?:^|[\s:(])([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)(?=[\s:)]|$)/;

/** A statement quoted with the caret under the word Salesforce stops at. */
const POINTS_INTO_A_STATEMENT = /\^\s*ERROR at Row:\d+:Column:\d+/;

const NO_COLUMN = /No such column '([\w.]+)' on (?:entity|sobject of type) '?(\w+)/i;
const NO_OBJECT = /sObject type '(\w+)' is not supported/i;

/** What to do, by the code; a code of none of these leaves the org's own words. */
const BY_CODE: Readonly<Record<string, string>> = {
  OPERATION_TOO_LARGE: 'dataops.readRefused.tooMuch',
  QUERY_TIMEOUT: 'dataops.readRefused.tooMuch',
  SERVER_UNAVAILABLE: 'dataops.readRefused.busy',
  REQUEST_LIMIT_EXCEEDED: 'dataops.readRefused.requests',
  INVALID_TYPE_FOR_OPERATION: 'dataops.readRefused.other',
  INVALID_QUERY_FILTER_OPERATOR: 'dataops.readRefused.other',
  MALFORMED_QUERY: 'dataops.readRefused.other',
};

/** Whether a refusal quotes the statement it is of. */
export const quotesAStatement = (said: string): boolean => POINTS_INTO_A_STATEMENT.test(said);

/**
 * `said` without the statement it quotes: its code, and why. For a sentence
 * that gives a refusal in passing, and says itself what to do.
 */
export function withoutItsStatement(said: string): string {
  const caret = POINTS_INTO_A_STATEMENT.exec(said);
  if (!caret) return said;
  const before = said.slice(0, caret.index);
  const code = CODE.exec(before);
  const kept = code ? `${before.slice(0, code.index + code[0].length)}: ` : '';
  return `${kept}${said.slice(caret.index + caret[0].length).trim()}`;
}

/** `said`, the org's refusal of a reading, in the interface language; undefined of any other. */
export function readRefusedWords(said: string, t: Translate): string | undefined {
  const code = CODE.exec(said)?.[1] ?? 'SOQL';
  const column = NO_COLUMN.exec(said);
  if (column) {
    return t('dataops.readRefused.field', { field: column[1], object: column[2], code });
  }
  const object = NO_OBJECT.exec(said)?.[1];
  if (object !== undefined) return t('dataops.readRefused.object', { object, code });
  // Too many long requests at once, not the day's count: it passes in a moment.
  if (code === 'REQUEST_LIMIT_EXCEEDED' && /concurrent/i.test(said)) {
    return t('dataops.readRefused.busy', { code });
  }
  if (code in BY_CODE) return t(BY_CODE[code], { code });
  return quotesAStatement(said) ? t('dataops.readRefused.other', { code }) : undefined;
}
