/**
 * What `sandforge sync` says and keeps of the anonymization of a run: whether
 * it anonymizes and why, the salt it reads, and what its `--json` says.
 *
 * A run anonymizes in the mode everything (`--anonymize-everything`, or
 * `SANDFORGE_ANONYMIZATION=everything`), or when its configuration says so
 * (`anonymize` in a `--config-file`). Its pseudonyms are keyed by the salt
 * Frozen reads on the command line: `SANDFORGE_FROZEN_SALT`, else the file
 * `--salt-file` names. Neither given, the first run draws one and keeps it on
 * this machine for the next ones (`keptSalt.ts`), but for a CI runner, where
 * each run draws its own.
 */

import type { Connection } from 'jsforce';
import type {
  NamesInTexts,
  RunAnonymizationMode,
  SyncConfig,
  WrittenOverHistoryLeft,
} from '@sandforge/shared';
import {
  ANONYMIZATION_ENV,
  ANONYMIZE_EVERYTHING_FLAG,
  filterInWords,
  valuesToType,
} from '@sandforge/shared';
import { onCiRunner } from '../src/core/common/onCiRunner.js';
import { FROZEN_SALT_ENV_VAR } from '../src/modules/frozendataset/DeterministicPseudonymizer.js';
import {
  fingerprintOf,
  saltProblem,
  type FrozenSalt,
} from '../src/modules/frozendataset/FrozenSalt.js';
import {
  readOrgClassification,
  toolingReadOf,
} from '../src/core/precheck/readOrgClassification.js';
import {
  syncCopiedAsHeldOf,
  type CopiedAsHeldReads,
  type SyncCopiedAsHeld,
} from '../src/modules/sync/copiedAsHeld.js';
import { leftAsReadOf } from '../src/modules/sync/keysAsRead.js';
import {
  syncAnonymizes,
  type SyncAnonymizationReportWithTexts,
} from '../src/modules/sync/syncAnonymization.js';
import { commandOf, typedWord } from './invocation.js';
import { keepingSaltKeeper, keptSaltPath } from './keptSalt.js';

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
 * the file given, else the one this machine keeps; or why the line is
 * refused, before any org is reached: a file that cannot be read, or a salt
 * too short. A file given and unread fell back on a salt of the run's own,
 * and the next run, the file read, gave every record other pseudonyms.
 *
 * @param saltFile - The file `--salt-file` names.
 * @param keeps - Whether the run keeps one from now on where there is none: a dry run does not.
 */
export async function readSyncSalt(
  env: NodeJS.ProcessEnv,
  saltFile: string | undefined,
  keeps = false,
): Promise<{ salt?: FrozenSalt } | { refused: string }> {
  let salt: FrozenSalt | undefined;
  try {
    const keeper = keepingSaltKeeper(env, saltFile, keeps);
    salt = await keeper.read();
    // The one kept from now on; none where the disk keeps none, and the run draws its own.
    if (salt === undefined && saltFile === undefined && keeps) {
      salt = await keeper.forExtraction().catch(() => undefined);
    }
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

/** What to do on a CI runner, where no salt is kept (`keptSalt.ts`). */
const SALT_AS_A_SECRET =
  'to have every run give the same ones, keep a salt in a secret of the job and give it as ' +
  FROZEN_SALT_ENV_VAR;

/** Where a salt came from, as the line before a run says it. */
function saltPlaceOf({ source }: FrozenSalt): string {
  if (source === 'machine') return `kept on this machine, ${keptSaltPath()}`;
  return source === 'environment' ? FROZEN_SALT_ENV_VAR : SALT_FILE_FLAG;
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
 * @param dryRun - Whether it is a dry run, which keeps no salt: the run it announces does.
 */
export function syncAnonymizeLine(
  mode: RunAnonymizationMode,
  config: Pick<SyncConfig, 'anonymize' | 'files'>,
  flagGiven: boolean,
  salt: FrozenSalt | undefined,
  dryRun = false,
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
    ? `pseudonyms keyed by the salt ${fingerprintOf(salt.salt)} (${saltPlaceOf(salt)})`
    : `no salt given (${FROZEN_SALT_ENV_VAR} or ${SALT_FILE_FLAG}): ` +
      (dryRun && !onCiRunner()
        ? `the run draws one and keeps it on this machine (${keptSaltPath()}), so that the next ` +
          'runs give the same values the same pseudonyms'
        : 'pseudonyms drawn for this run alone: the next run gives the same values other pseudonyms' +
          (onCiRunner() ? `. A CI runner keeps none: ${SALT_AS_A_SECRET}` : ''));
  const files =
    config.files?.acceptedAsIs === true
      ? '; the files of the records copied as the source holds them, content and name ' +
        '(accepted as they are)'
      : '';
  return `anonymize: on, the personal fields SandForge recognizes (${why}); ${keyed}${files}`;
}

/**
 * What a run says, before it reads anything, in the mode `everything` of a
 * configuration that says `anonymize: false`: that it copies the personal
 * data as the source holds it — emails and phone numbers aside — and the two
 * ways that do not. Nothing for a run that anonymizes, nor in the mode
 * `standard`, which promised nothing of the kind.
 *
 * @param anonymizes - Whether the run anonymizes (`syncAnonymizes`).
 */
export function copiedAsHeldLine(
  args: { anonymizationMode: RunAnonymizationMode; source: string; target: string },
  objects: ReadonlyArray<{ objectApiName: string; where?: string }>,
  anonymizes = false,
): string | undefined {
  if (args.anonymizationMode !== 'everything' || anonymizes) return undefined;
  const typed = (words: readonly string[]): string => words.map((w) => typedWord(w)).join(' ');
  // The line is said of every run, and a job's log keeps it: a filter may name a person.
  const inWords = objects.map(({ objectApiName, where }) => ({
    objectApiName,
    ...(where !== undefined ? { where: filterInWords(where) } : {}),
  }));
  const [values = ''] = objects.map(({ where = '' }) => valuesToType(where)).filter(Boolean);
  return (
    `anonymize everything: the configuration says anonymize: false, and Sync copies the ` +
    `personal data as ${args.source} holds it (emails and phone numbers neutralized unless ` +
    `kept). A copy that ` +
    `anonymizes: ${commandOf('clone')} ${typed(anonymizedCopyArgs(args, inWords))}${values}; or mask ` +
    `the target afterwards: ${commandOf('dataops')} ` +
    `${typed(['anonymize', '--org', args.target, ANONYMIZE_EVERYTHING_FLAG])}.`
  );
}

/**
 * The line of a clone that copies what a run of Sync copies, anonymized: the
 * run's orgs, each of its objects with its filter, every personal field. It
 * named the command alone, with no org and no object: copied as it stood, it
 * did not run.
 *
 * @param objects - The objects the run copies, each with its filter.
 */
export function anonymizedCopyArgs(
  args: { source: string; target: string },
  objects: ReadonlyArray<{ objectApiName: string; where?: string }>,
): string[] {
  return [
    '--source',
    args.source,
    '--target',
    args.target,
    ...objects.flatMap((o) => [
      '--object',
      o.objectApiName,
      ...(o.where !== undefined && o.where.trim() !== '' ? ['--where', o.where] : []),
    ]),
    ANONYMIZE_EVERYTHING_FLAG,
  ];
}

/**
 * The personal fields a run that does not anonymize copies between two orgs
 * (`syncCopiedAsHeldOf`): a describe of each object in both, and how the
 * source classifies their fields.
 *
 * @param describeTarget - The target's describes, kept for the run.
 */
export function copiedAsHeldBetween(
  config: Pick<SyncConfig, 'objects' | 'keepContactPoints'>,
  source: Pick<Connection, 'sobject' | 'tooling'>,
  describeTarget: CopiedAsHeldReads['describeTarget'],
): Promise<SyncCopiedAsHeld> {
  return syncCopiedAsHeldOf(config, {
    describeTarget,
    describeSource: async (objectApiName) => source.sobject(objectApiName).describe(),
    classify: (objects) => readOrgClassification(toolingReadOf(source), objects),
  });
}

/**
 * What a run that does not anonymize says before it writes: how many personal
 * fields it copies as the source holds them, by object, and what would
 * replace them; then what was not read of them. Names under `--json` alone,
 * as a clone's: no line when it copies none and read them all.
 *
 * @param copied - What it copies: `syncCopiedAsHeldOf`.
 * @param source - The alias of the org it reads.
 */
export function syncCopiedAsHeldLines(
  copied: SyncCopiedAsHeld | undefined,
  source: string,
  config: Pick<SyncConfig, 'anonymize'>,
): string[] {
  if (copied === undefined) return [];
  const objects = Object.entries(copied.fields).sort(
    ([a, x], [b, y]) => y.length - x.length || a.localeCompare(b),
  );
  const fields = objects.reduce((sum, [, names]) => sum + names.length, 0);
  const { classificationUnread = [], undescribed = [] } = copied;
  return [
    ...(fields > 0
      ? [
          `copies as ${source} holds them ${fields} field(s) of ${objects.length} object(s) ` +
            'it recognizes as personal: ' +
            `${objects.map(([object, names]) => `${object} ${names.length}`).join(', ')} (--json ` +
            'names each); ' +
            (config.anonymize === false
              ? 'the configuration says anonymize: false'
              : `${ANONYMIZE_EVERYTHING_FLAG} replaces them, but for those the write matches on ` +
                'and those the target holds unique'),
        ]
      : []),
    ...(classificationUnread.length > 0
      ? [
          `${source} did not say how it classifies the fields of ` +
            `${classificationUnread.join(', ')} in Setup: a field it alone classifies as personal ` +
            'is copied and not counted',
        ]
      : []),
    ...(undescribed.length > 0
      ? [
          `${undescribed.join(', ')}: not described by both orgs, so none of ` +
            `${undescribed.length === 1 ? 'its' : 'their'} fields was looked at`,
        ]
      : []),
  ];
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
 * was not (`namesInTexts`); and, as a clone names its own, the fields that
 * are personal or hold personal data and went as read, a write finding
 * records by them (`keysAsRead`).
 *
 * Of a run that does not anonymize, the personal fields it copies as the
 * source holds them, per object, as `sandforge clone` names those it leaves
 * (`personalFieldsCopied`), and the objects it could not tell them all of.
 *
 * @param report - What the run anonymized, or a dry run would.
 * @param copied - What a run that does not anonymize copies: `syncCopiedAsHeldOf`.
 */
export function syncAnonymizationJson(
  mode: RunAnonymizationMode,
  anonymized: boolean,
  report?: SyncAnonymizationReportWithTexts,
  copied?: SyncCopiedAsHeld,
): {
  anonymizationMode: RunAnonymizationMode;
  anonymized: boolean;
  anonymizedFields?: Record<string, string[]>;
  shortTexts?: Record<string, string[]>;
  keysAsRead?: Record<string, string[]>;
  namesInTexts?: NamesInTexts;
  historyLeft?: WrittenOverHistoryLeft[];
  personalFieldsCopied?: Record<string, string[]>;
  classificationUnread?: string[];
  undescribed?: string[];
} {
  const shortTexts = report?.shortTexts;
  const namesInTexts = report?.namesInTexts;
  const keysAsRead = leftAsReadOf(report);
  return {
    anonymizationMode: mode,
    anonymized,
    ...(anonymized && report ? { anonymizedFields: report.fields } : {}),
    ...(anonymized && shortTexts && Object.keys(shortTexts).length > 0 ? { shortTexts } : {}),
    ...(anonymized && keysAsRead ? { keysAsRead } : {}),
    ...(anonymized && namesInTexts ? { namesInTexts } : {}),
    ...(anonymized && report?.historyLeft ? { historyLeft: report.historyLeft } : {}),
    ...(copied
      ? {
          personalFieldsCopied: copied.fields,
          ...(copied.classificationUnread
            ? { classificationUnread: copied.classificationUnread }
            : {}),
          ...(copied.undescribed ? { undescribed: copied.undescribed } : {}),
        }
      : {}),
  };
}
