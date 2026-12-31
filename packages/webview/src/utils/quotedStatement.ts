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

/** A code with what heads its reason: `LAST_N_DAYS:30`, which a statement compares with, is none. */
const HEADS_A_REASON = /(?:^|[\s:(])[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+:(?!\d)/g;

/** The first word of a statement quoted whole. */
const A_STATEMENT = /^\s*(?:SELECT|FIND)\s/i;

/** Where a sentence that gives several refusals goes from one to the next. */
const NEXT_REFUSAL = /\), [^(]*\(|; | \| /;

/**
 * Where the statement quoted at the end of `said` begins: after the code of
 * its refusal. Of several codes, one that heads a whole statement, the others
 * being words of it, or else the last: those before it are of refusals that
 * quote none. Without a code, at its first word, or where its refusal begins.
 */
function statementStart(said: string, afterAnother: boolean): number {
  const heads = [...said.matchAll(HEADS_A_REASON)].map(({ index, 0: head }) => index + head.length);
  const head = heads.find((at) => A_STATEMENT.test(said.slice(at))) ?? heads.at(-1);
  if (head !== undefined) return head;
  const code = REFUSAL_CODE.exec(said);
  if (code) return code.index + code[0].length;
  const whole = /(?:^|[(:;|])(?=\s*(?:SELECT|FIND)\s)/i.exec(said);
  if (whole && !/\b(?:FROM|WHERE)\b/i.test(said.slice(0, whole.index))) {
    return whole.index + whole[0].length;
  }
  const next = afterAnother ? NEXT_REFUSAL.exec(said) : null;
  return next ? next.index + next[0].length : 0;
}

/**
 * `said` without the statements it quotes: of each refusal it gives, its code
 * and why. For a sentence that gives a refusal in passing, or one for each of
 * several objects, and says itself what to do.
 */
export function withoutItsStatement(said: string): string {
  let kept = '';
  let rest = said;
  for (;;) {
    const caret = POINTS_INTO_A_STATEMENT.exec(rest);
    if (!caret) return kept + rest;
    const quoted = rest.slice(0, caret.index);
    const before = quoted.slice(0, statementStart(quoted, kept !== ''));
    kept += /(?:^|[(\s])$/.test(before)
      ? before
      : before.endsWith(':')
        ? `${before} `
        : `${before}: `;
    rest = rest.slice(caret.index + caret[0].length).trim();
  }
}
