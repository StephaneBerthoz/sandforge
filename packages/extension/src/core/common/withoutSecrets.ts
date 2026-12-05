/**
 * Text fit to leave SandForge where others may read it: the Output channel, a
 * script's answer relayed to an MCP client, the log of a CI job, an error
 * shown in the panel. Each credential that can reach such a text is replaced
 * by {@link SECRET_STAND_IN}:
 *
 * - a session id — an access token: the org's id, `!`, then the session's own
 *   part; `sf org list --json` printed one for every org before CLI 2.150;
 * - the value of an `Authorization` header, by its `Bearer` or `OAuth` scheme;
 * - an SFDX auth URL (`force://<consumer key>:<secret>:<refresh token>@<host>`),
 *   whole: each of its parts lets a reader sign in;
 * - an Anthropic API key.
 *
 * An org id, a record id and a path are left as they are: they say which org
 * and which file a line speaks of, and none of them signs anyone in. A word
 * that only names a scheme (`the OAuth flow`) is left too: a header's value
 * is a run of token characters with a digit in it.
 */

/** What stands where a secret was. */
export const SECRET_STAND_IN = '<token>';

/**
 * Each secret by its shape, and what replaces it. None reaches past the end
 * of a line, so a text filtered a line at a time reads as the same text
 * filtered whole.
 */
const SECRETS: ReadonlyArray<readonly [RegExp, string]> = [
  // The `!` is `%21` in a query string.
  [/00D\w{12,15}(?:!|%21)[\w.]+/g, SECRET_STAND_IN],
  [/\b(Bearer|OAuth)([ \t]+)(?=[\w.~+/=!-]*\d)[\w.~+/=!-]{16,}/gi, `$1$2${SECRET_STAND_IN}`],
  // Up to a quote or a backslash, so that an escape of the JSON string around
  // it stays whole, and short of the punctuation of the sentence it ends.
  [/force:\/\/[^\s"'<>\\]*[^\s"'<>\\.,;:!?)\]}]/gi, `force://${SECRET_STAND_IN}`],
  [/\bsk-ant-[\w-]+/g, SECRET_STAND_IN],
];

/** `text` with every secret {@link SECRETS} knows replaced by {@link SECRET_STAND_IN}. */
export function withoutSecrets(text: string): string {
  let out = text;
  for (const [shape, standIn] of SECRETS) out = out.replace(shape, standIn);
  return out;
}
