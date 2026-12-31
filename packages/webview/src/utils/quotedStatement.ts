/**
 * What an org said of a reading it refused, without the statement it quotes.
 *
 * Salesforce quotes the statement it refuses and points a caret at a word of
 * it: SQL that whoever reads the page neither wrote nor can correct, and which
 * may hold what a filter of theirs compares with. The code before it and the
 * reason after it are what they can act on.
 */

/** The code of a refusal, in front of it or after what SandForge says first. */
export const REFUSAL_CODE = /(?:^|[\s:(])([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)(?=[\s:)]|$)/;

/** A statement quoted with the caret under the word Salesforce stops at. */
const POINTS_INTO_A_STATEMENT = /\^\s*ERROR at Row:\d+:Column:\d+/;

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
  const code = REFUSAL_CODE.exec(before);
  const kept = code ? `${before.slice(0, code.index + code[0].length)}: ` : '';
  return `${kept}${said.slice(caret.index + caret[0].length).trim()}`;
}
