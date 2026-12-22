/**
 * What the MCP server's clone of a record and of the records a query chooses
 * (`clone_record`, `clone_records`) say of a production source: the clone
 * anonymizes such a source unless `--no-anonymize` is given, at every depth,
 * and no tool gives it. A person who means to copy a production's personal
 * data as it holds it does it on a terminal, or in a `sandforge.yaml` the
 * repository's reviewers read — as for a clone of the whole org, whose
 * words `sandforge-mcp.ts` keeps (`REAL_DATA_WORDS`).
 *
 * Its own module, so that the server's file gains the calls alone.
 */

import { commandOf } from './invocation.js';

/** What `clone_record` and `clone_records` say of a production source, in their description. */
export const ANONYMIZED_SOURCE_WORDS =
  'A source that is a production org, or will not say whether it is one, has its personal ' +
  'fields anonymized, always, as the line says before the run: no parameter copies them as ' +
  "they are. anonymize: true anonymizes any other source's too; the answer's anonymize says " +
  'whether the clone did.';

/** What the `anonymize` parameter of `clone_record` and `clone_records` says. */
export const ANONYMIZE_WORDS =
  "true: anonymize the source's personal fields whatever the source is. Left out, as on a " +
  "terminal: a production source's are anonymized, a sandbox's or a Developer Edition org's " +
  'copied as they are. false is refused.';

/** The records a terminal's clone takes as `clone_records` takes them, as its flag writes them. */
export const CLONE_RECORDS_QUERY_WORDS = '--query "SELECT Id FROM <object> WHERE … LIMIT <n>"';

/**
 * Where a person copies the personal data of a production source as it
 * holds it, in a clone of a record or of the records a query chooses, since
 * no tool does.
 *
 * @param roots - What the terminal's clone takes, as its flag writes it.
 */
export function scopedRealDataWords(roots: string): string {
  return (
    "An agent's clone of a production source always anonymizes its personal fields: no tool " +
    'copies them as the source holds them. A person who means to does it on a terminal, ' +
    `${commandOf('clone')} ${roots} --source <alias> --target <alias> --no-anonymize after ` +
    'its --dry-run, or in a sandforge.yaml whose resource says accept: { realData: true }, ' +
    `applied there with ${commandOf('env')} apply: env_apply refuses it (REAL_DATA_NOT_ALLOWED).`
  );
}

/**
 * The refusal of the arguments of a clone of a record or of a query that ask
 * for a production source's personal data as it holds it, in the words of
 * the tool, before they are read; nothing for any others. Its strict schema
 * refused them as keys it does not know, with no way to the copy the person
 * may mean.
 *
 * @param tool - The tool asked.
 * @param roots - What the terminal's clone takes, as its flag writes it.
 * @param raw - The arguments as the call gave them.
 */
export function realDataRefusalOf(
  tool: string,
  roots: string,
  raw: Record<string, unknown>,
): string | undefined {
  return raw['anonymize'] === false ||
    ['acceptRealData', 'noAnonymize', 'realData'].some((key) => key in raw)
    ? `${tool}: the personal fields of a production source cannot be left as they are. ` +
        `${scopedRealDataWords(roots)} Nothing was run.`
    : undefined;
}
