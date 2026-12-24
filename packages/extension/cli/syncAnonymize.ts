/**
 * What `sandforge sync` says and keeps of the anonymization of a run: whether
 * it anonymizes and why, the salt it reads, and what its `--json` says.
 *
 * A run anonymizes in the mode everything (`--anonymize-everything`, or
 * `SANDFORGE_ANONYMIZATION=everything`), or when its configuration says so
 * (`anonymize` in a `--config-file`). Its pseudonyms are keyed by the salt
 * Frozen reads on the command line: `SANDFORGE_FROZEN_SALT`, else the file
 * `--salt-file` names. Neither given, it draws one of its own, and its
 * pseudonyms are its own.
 */

import type { NamesInTexts, RunAnonymizationMode, SyncConfig } from '@sandforge/shared';
import { ANONYMIZATION_ENV, ANONYMIZE_EVERYTHING_FLAG } from '@sandforge/shared';
import { FROZEN_SALT_ENV_VAR } from '../src/modules/frozendataset/DeterministicPseudonymizer.js';
import {
  commandLineSaltKeeper,
  fingerprintOf,
  saltProblem,
  type FrozenSalt,
} from '../src/modules/frozendataset/FrozenSalt.js';
import {
  syncAnonymizes,
  type SyncAnonymizationReportWithTexts,
} from '../src/modules/sync/syncAnonymization.js';
import { typedWord } from './invocation.js';

/** The flag naming the file that holds the salt, as `sandforge frozen` reads it. */
export const SALT_FILE_FLAG = '--salt-file';

/**
 * The flag that accepts the files of the records copied as they are, as
 * `sandforge clone` names it: a run that anonymizes its records is refused
 * without it, since a file cannot be anonymized.
 */
export const FILES_AS_IS_FLAG = '--files-as-is';

/**
 * The salt a run's pseudonyms are keyed by, from `SANDFORGE_FROZEN_SALT` or
 * the file given, or nothing when neither is given; or why the line is
 * refused, before any org is reached: a file that cannot be read, or a salt
 * too short. A file given and unread fell back on a salt of the run's own,
 * and the next run, the file read, gave every record other pseudonyms.
 *
 * @param saltFile - The file `--salt-file` names.
 */
export async function readSyncSalt(
  env: NodeJS.ProcessEnv,
  saltFile: string | undefined,
): Promise<{ salt?: FrozenSalt } | { refused: string }> {
  let salt: FrozenSalt | undefined;
  try {
    salt = await commandLineSaltKeeper(env, saltFile).read();
  } catch (err: unknown) {
    return {
      refused:
        `${SALT_FILE_FLAG} ${typedWord(saltFile ?? '')}: the salt could not be read ` +
        `(${err instanceof Error ? err.message : String(err)}). Nothing was read or written.`,
    };
  }
  if (salt === undefined) {
    return saltFile === undefined
      ? {}
      : {
          refused: `${SALT_FILE_FLAG} ${typedWord(saltFile)} holds no salt. Nothing was read or written.`,
        };
  }
  const problem = saltProblem(salt.salt);
  return problem === undefined ? { salt } : { refused: `${problem} Nothing was read or written.` };
}

/**
 * What a run says before it reads anything of its anonymization: on, and
 * why — the flag or the variable, or its configuration — with the salt it
 * keys its pseudonyms by; or off as its configuration says, in the mode
 * everything. Nothing for a run in the mode standard that its configuration
 * leaves as it is. A run that copies the files of its records, accepted as
 * they are, says they go as the source holds them: "every personal field"
 * alone let the anonymization of the records suggest it covered the files.
 *
 * @param mode - The run's mode.
 * @param config - The configuration it runs.
 * @param flagGiven - Whether the line gave `--anonymize-everything`.
 * @param salt - The salt read; none, the run draws its own.
 */
export function syncAnonymizeLine(
  mode: RunAnonymizationMode,
  config: Pick<SyncConfig, 'anonymize' | 'files'>,
  flagGiven: boolean,
  salt: FrozenSalt | undefined,
): string | undefined {
  if (!syncAnonymizes(config, mode)) {
    return mode === 'everything'
      ? 'anonymize: off, as the configuration says (anonymize: false)'
      : undefined;
  }
  const why =
    config.anonymize === true
      ? 'the configuration says anonymize: true'
      : flagGiven
        ? ANONYMIZE_EVERYTHING_FLAG
        : `${ANONYMIZATION_ENV}=everything`;
  const keyed = salt
    ? `pseudonyms keyed by the salt ${fingerprintOf(salt.salt)} (` +
      `${salt.source === 'environment' ? FROZEN_SALT_ENV_VAR : SALT_FILE_FLAG})`
    : `no salt given (${FROZEN_SALT_ENV_VAR} or ${SALT_FILE_FLAG}): pseudonyms drawn for this ` +
      'run alone: the next run gives the same values other pseudonyms';
  const files =
    config.files?.acceptedAsIs === true
      ? '; the files of the records copied as the source holds them, content and name ' +
        '(accepted as they are)'
      : '';
  return `anonymize: on, the personal fields SandForge recognizes (${why}); ${keyed}${files}`;
}

/**
 * What `--json` says of the run's anonymization: the mode asked for, whether
 * the run anonymizes, and, once it read what it reads, the fields it
 * anonymizes per object, as `sandforge clone` names them, and the short
 * texts it reads for the personal data they hold (`shortTexts`), when it
 * reads any. The head named the fields alone while `result.anonymization`
 * named the short texts too: a pipeline that read the head took a run that
 * rewrote a reference field for one that left it as read. With them, how many
 * people and companies of the source every text was read for, and those it
 * was not (`namesInTexts`).
 *
 * @param report - What the run anonymized, or a dry run would.
 */
export function syncAnonymizationJson(
  mode: RunAnonymizationMode,
  anonymized: boolean,
  report?: SyncAnonymizationReportWithTexts,
): {
  anonymizationMode: RunAnonymizationMode;
  anonymized: boolean;
  anonymizedFields?: Record<string, string[]>;
  shortTexts?: Record<string, string[]>;
  namesInTexts?: NamesInTexts;
} {
  const shortTexts = report?.shortTexts;
  const namesInTexts = report?.namesInTexts;
  return {
    anonymizationMode: mode,
    anonymized,
    ...(anonymized && report ? { anonymizedFields: report.fields } : {}),
    ...(anonymized && shortTexts && Object.keys(shortTexts).length > 0 ? { shortTexts } : {}),
    ...(anonymized && namesInTexts ? { namesInTexts } : {}),
  };
}
