/**
 * Whether a clone anonymizes the personal data it copies, from its flags, its
 * template and its source: a production org's is anonymized unless the line
 * says otherwise, whatever the clone takes of it — a record, the records a
 * query chooses, tables or the whole org.
 *
 * A clone of the whole org applied the rule alone. A clone of a record or of
 * a query copied a production org's names, addresses and numbers as read
 * unless `--anonymize` was given: a copy of real people's data into an org
 * built for tests, for want of a flag, with nothing said but "anonymize:
 * off". The panel ticks Anonymize PII for such a source at every depth too.
 *
 * The rule reads the source's Organization record once, as `typeOrg` types
 * the target: a dry run as the real run, whose audit reads it anyway. A
 * flag, `SANDFORGE_ANONYMIZATION=everything` or a template that anonymizes
 * decides without it; `--no-anonymize` copies the data as the source holds
 * it, a production org's too. A source whose record cannot be read is
 * anonymized as a production org would be, and the line says it could not be
 * told from one: a clone of the whole org leaves the read to fail the run, as
 * it did.
 *
 * In a module of its own, so that `sandforge-clone.ts` keeps one call.
 */
import { extractErrorMessage } from '../../src/core/common/extractErrorMessage.js';
import type { CliArgs } from './args.js';
import { organizationRead } from '../../src/core/precheck/orgKindLive.js';
import { readOrgRecord } from '../targetKind.js';
import { productionRefusal, type TypedOrg } from './remove.js';

/** The source as the clone read it: typed from its Organization record, or why it could not be. */
export type SourceRead = { typed: TypedOrg } | { unread: string };

/** What the rule reads of the line. */
export type SourceRuleArgs = Pick<CliArgs, 'source' | 'anonymize' | 'anonymizeGiven' | 'files'>;

/** Whether a run anonymizes, and what it says of it. */
export interface SourceRule {
  /** Whether the run anonymizes the personal data it copies. */
  anonymize: boolean;
  /**
   * Why it does, when its source made it: the words `anonymizeLine` puts
   * after "anonymize: on, ". Nothing when the line or a template decided.
   */
  why?: string;
  /**
   * Why the run is refused, exit 2: `--files` from a source the rule
   * anonymizes, the content of a file being beyond anonymization, without
   * `--files-as-is`.
   */
  filesRefusal?: string;
}

/** What the line of a production source says lifts its anonymization. */
const AS_IT_IS = '--no-anonymize copies its personal data as it is';

/**
 * Whether the rule reads the source to decide: always for a clone of the
 * whole org, whose sample is drawn of the source's own id; for any other,
 * only when nothing on the line or in its template said whether it
 * anonymizes.
 */
export function readsSource(args: SourceRuleArgs, wholeOrg: boolean): boolean {
  return wholeOrg || (!args.anonymizeGiven && !args.anonymize);
}

/** Why the source could not be typed, as the line says it: the reader's words, without their last stop. */
function unreadWords(read: { unread: string }): string {
  return read.unread.replace(/\.+$/, '');
}

/**
 * Whether a run anonymizes, from its line and its source as read: what the
 * line, the variable or a template says, or else, of a production source or
 * one that could not be typed, on, with why; of a sandbox or a Developer
 * Edition org, off. Exported so it can be tested.
 */
export function sourceRuleOf(
  args: SourceRuleArgs,
  wholeOrg: boolean,
  read: SourceRead | undefined,
): SourceRule {
  if (args.anonymizeGiven || args.anonymize || read === undefined) {
    return { anonymize: args.anonymize };
  }
  if ('typed' in read && productionRefusal(args.source, read.typed, 'clone') === undefined) {
    return { anonymize: false };
  }
  const why =
    'typed' in read
      ? `${args.source} being a production org (${AS_IT_IS})`
      : `${args.source} could not be told from a production org (its Organization record could ` +
        `not be read: ${unreadWords(read)}; ${AS_IT_IS})`;
  if (!args.files || args.files.acceptedAsIs) return { anonymize: true, why };
  const source =
    'typed' in read
      ? `${args.source} is a production org, whose personal data a clone${wholeOrg ? ' of the whole org' : ''} anonymizes`
      : `${args.source} could not be told from a production org (its Organization record could ` +
        `not be read: ${unreadWords(read)}), whose personal data a clone then anonymizes`;
  return {
    anonymize: true,
    why,
    filesRefusal:
      `--files: ${source} unless --no-anonymize is given, and the content of a file cannot be ` +
      'anonymized: add --files-as-is to accept that files are copied as they are, give ' +
      '--no-anonymize, or leave out --files.',
  };
}

/**
 * The read of the source, made once whoever asks first: the run's audit, and
 * the rule. A rejection is kept as well, and given to each.
 */
export function typedOnce(read: () => Promise<TypedOrg>): () => Promise<TypedOrg> {
  let held: Promise<TypedOrg> | undefined;
  return () => (held ??= read());
}

/**
 * Whether a run anonymizes, its source read for it when the rule needs it,
 * and the source as typed. A clone of the whole org lets the read fail the
 * run, as it did; any other clone anonymizes a source that could not be
 * typed.
 */
export async function sourceAnonymizationOf(
  args: SourceRuleArgs,
  wholeOrg: boolean,
  typeSource: () => Promise<TypedOrg>,
): Promise<{ rule: SourceRule; typed?: TypedOrg }> {
  if (wholeOrg) {
    const typed = await readOrgRecord(args.source, typeSource);
    return { rule: sourceRuleOf(args, true, { typed }), typed };
  }
  if (!readsSource(args, false)) return { rule: sourceRuleOf(args, false, undefined) };
  const read: SourceRead = await organizationRead(args.source, typeSource).then(
    (typed) => ({ typed }),
    (err: unknown) => ({ unread: extractErrorMessage(err) }),
  );
  return {
    rule: sourceRuleOf(args, false, read),
    ...('typed' in read ? { typed: read.typed } : {}),
  };
}

/**
 * What a refused `--resume` says when the run taken up copied its source's
 * personal data as the source holds it, and this one anonymizes it because
 * of its source alone: a run journaled before a production source was
 * anonymized by default, taken up with the very flags it ran with. The
 * refusal said "--anonymize differ", a flag nobody gave; `--no-anonymize`
 * takes the run up as it began. Nothing for any other refusal.
 *
 * @param takenUp - The config the run taken up began with, as its journal keeps it.
 * @param now - The source, and whether this run anonymizes and why.
 */
export function resumeAnonymizedWords(
  takenUp: { anonymizePII?: boolean } | undefined,
  now: { source: string; anonymize: boolean; why?: string },
): string {
  if (takenUp?.anonymizePII !== false || !now.anonymize || now.why === undefined) return '';
  return (
    ` The run taken up copied the personal data of ${now.source} as it holds it, and this one ` +
    'anonymizes it, as its anonymize line says: --no-anonymize takes it up as it began.'
  );
}
