/**
 * `SANDFORGE_ANONYMIZATION` and the steps of a pipeline. `sandforge pipeline`
 * read none of it: started with `everything` in its environment, as the other
 * commands of a job are, a Sync step whose configuration does not say whether
 * it anonymizes copied the personal data as the source holds it, and nothing
 * said so. Without the variable such a step still goes that way, and the plan
 * says it: the editor the file came from may anonymize it, by a setting the
 * file does not carry.
 */

import {
  ANONYMIZATION_ENV,
  fileCopyRefusal,
  type PipelineFileSyncConfig,
  type SandforgePipelineFile,
} from '@sandforge/shared';
import { onCiRunner } from '../src/core/common/onCiRunner.js';
import { FROZEN_SALT_ENV_VAR } from '../src/modules/frozendataset/DeterministicPseudonymizer.js';
import {
  anonymizationSettingRefusal,
  lineRunMode,
  type Environment,
  type SettingWords,
} from './anonymizationSetting.js';
import { anonymizationWords } from './anonymizationWords.js';
import { relayedBy } from './relayWords.js';
import type { PlanRefusal } from './sandforge-pipeline.js';

/** What the variable's two values have a pipeline do, as its refusal says it. */
const PIPELINE_WORDS: SettingWords = {
  everything:
    'each Sync step whose configuration does not say whether it anonymizes go as with ' +
    'anonymize: true',
  standard: 'each go as the file says',
  end: 'Nothing was run.',
};

/** Why `plan` and `run` refuse the variable's value, or undefined when they take it. */
export function pipelineSettingRefusal(env: Environment): string | undefined {
  return anonymizationSettingRefusal(env, PIPELINE_WORDS);
}

/** What of a pipeline file says what its steps anonymize. */
type StepsAndSyncs = Pick<SandforgePipelineFile, 'pipeline' | 'syncConfigs'>;

/** A pipeline file as the variable has it run, and what the plan says of it. */
export interface PipelineAsAsked<F extends StepsAndSyncs> {
  file: F;
  notes: string[];
  refusals: PlanRefusal[];
}

/** What a configuration says of its anonymization: true, false, or nothing. */
function anonymizeOf(config: PipelineFileSyncConfig): unknown {
  return config['anonymize'] ?? undefined;
}

/** Whether a configuration copies the files of its records without their acceptance. */
function filesUnaccepted(config: PipelineFileSyncConfig): boolean {
  const files = config['files'] as { acceptedAsIs?: unknown } | null | undefined;
  return files != null && fileCopyRefusal(true, files.acceptedAsIs === true) !== null;
}

/** The names of steps, as a note opens on them. */
function named(type: string, steps: readonly string[]): string {
  return `${type} ${steps.map((name) => `"${name}"`).join(', ')}`;
}

/** What a plan says of the Sync steps that copy personal data for want of a word on it. */
function copiedAsHeld(file: StepsAndSyncs): string[] {
  const steps = file.pipeline.steps.flatMap(({ name, type, config }) => {
    const sync = type === 'sync' ? file.syncConfigs[String(config['configId'] ?? '')] : undefined;
    return sync !== undefined && anonymizeOf(sync) === undefined ? [name] : [];
  });
  if (steps.length === 0) return [];
  return [
    `${named('Sync', steps)}: personal data copied as the source holds it, but for emails and ` +
      'phone numbers unless kept: its configuration does not say whether it anonymizes, and ' +
      `${ANONYMIZATION_ENV} does not ask for it. To have it anonymized, set ` +
      `${ANONYMIZATION_ENV}=everything where the run starts, and ${FROZEN_SALT_ENV_VAR} for ` +
      'the same pseudonyms on every run.',
  ];
}

/**
 * The file with each Sync configuration that does not say whether it
 * anonymizes set to, when the variable asks for everything; as it is
 * otherwise, those steps said. What a configuration says of itself stays, as
 * on the command line of Sync, and so do the rules of an Anonymize step's
 * template: each is said. A Sync that copies files nobody accepted as they
 * are is refused here, where its run would stop on it once the steps before
 * it had written.
 *
 * @param env - The environment, whose value `plan` and `run` took.
 */
export function pipelineAsAsked<F extends StepsAndSyncs>(
  file: F,
  env: Environment,
): PipelineAsAsked<F> {
  if (lineRunMode(false, env) !== 'everything') {
    return { file, notes: copiedAsHeld(file), refusals: [] };
  }
  const asked: string[] = [];
  const own: string[] = [];
  const off: string[] = [];
  const templated: string[] = [];
  const refusals: PlanRefusal[] = [];
  for (const { name, type, config } of file.pipeline.steps) {
    if (type === 'anonymize') templated.push(name);
    const sync = type === 'sync' ? file.syncConfigs[String(config['configId'] ?? '')] : undefined;
    if (sync === undefined) continue;
    const says = anonymizeOf(sync);
    (says === undefined ? asked : says === false ? off : own).push(name);
    if (says !== false && filesUnaccepted(sync)) {
      refusals.push({
        code: 'FILES_NOT_ACCEPTED',
        step: name,
        message:
          `Sync step "${name}" copies the files of its records, and anonymizes the records: a ` +
          'file cannot be anonymized, its content and its name go as the source holds them.',
        wayOut:
          'Accept under Options on the Sync page that the files are copied as they are, or turn ' +
          'the copy off, save, and export the pipeline again; or in this file, set ' +
          "files.acceptedAsIs to true in the Sync's configuration.",
      });
    }
  }
  const words = `${anonymizationWords('everything')} The field an upsert matches on stays as read.`;
  const salt = env[FROZEN_SALT_ENV_VAR]
    ? ''
    : onCiRunner(env)
      ? ` ${FROZEN_SALT_ENV_VAR} is not set, and a CI runner keeps no salt: each run gives the ` +
        'same values other pseudonyms, and reads every record of a delta configuration again. ' +
        'Keep a salt in a secret of the job, and give it in that variable.'
      : ` ${FROZEN_SALT_ENV_VAR} is not set: the runs of this machine share a salt kept here, and ` +
        'a run elsewhere, on a CI runner say, gives the same values other pseudonyms, and ' +
        'reads every record of a delta configuration again.';
  const everything = (steps: readonly string[], why: string): string =>
    `${named('Sync', steps)}: personal data in the mode everything, as ${why}. ${words}${salt}`;
  // A plan the MCP server relays is run by a person, elsewhere: planned with
  // the server's variable, its run without it copies the data as it is held.
  const variableAsks =
    `${ANONYMIZATION_ENV} asks` +
    (relayedBy() !== undefined ? ', which the terminal its run is started from must hold too' : '');
  return {
    file: {
      ...file,
      syncConfigs: Object.fromEntries(
        Object.entries(file.syncConfigs).map(([id, config]) => [
          id,
          anonymizeOf(config) === undefined ? { ...config, anonymize: true } : config,
        ]),
      ),
    },
    notes: [
      ...(asked.length > 0 ? [everything(asked, variableAsks)] : []),
      ...(own.length > 0 ? [everything(own, 'its configuration says anonymize: true')] : []),
      ...(off.length > 0
        ? [
            `${named('Sync', off)}: personal data copied as the source holds it, but for emails ` +
              'and phone numbers unless kept: its configuration says anonymize: false, which ' +
              `${ANONYMIZATION_ENV} does not change. To have it anonymized, tick it under ` +
              'Options on the Sync page, save, and export the pipeline again, or set anonymize ' +
              'to true in its configuration in this file.',
          ]
        : []),
      ...(templated.length > 0
        ? [
            `${named('Anonymize', templated)}: masked with the template the step names, which ` +
              `${ANONYMIZATION_ENV} does not change.`,
          ]
        : []),
    ],
    refusals,
  };
}
