/**
 * What a clone, a copy or a masking anonymizes by default: the values of the
 * `sandforge.anonymization.mode` setting, and the mode a run goes in.
 *
 * - `ask`: nothing chosen yet. The first Forge clone, Autopilot run or DataOps
 *   masking started from the panel asks once, and the answer is kept in the
 *   setting. A question closed unanswered keeps `ask`, and the run goes as
 *   `standard`.
 * - `standard`: each module as it did before the setting.
 * - `everything`: what SandForge recognizes as personal is anonymized by
 *   default — the names of people and accounts, the addresses, the email
 *   addresses and phone numbers, the birthdates, the fields the org
 *   classifies, and what it finds in texts. A field it does not recognize is
 *   copied as it is.
 *
 * A command line and a pipeline have no editor setting: they go `standard`
 * unless given `--anonymize-everything`, or the environment variable
 * {@link ANONYMIZATION_ENV} set to `everything`.
 *
 * In a module that holds no schema, so a panel reads it without zod.
 */

/** The values of the `sandforge.anonymization.mode` setting. */
export type AnonymizationModeSetting = 'ask' | 'standard' | 'everything';

/** The mode a run goes in: a question has no place in a run. */
export type RunAnonymizationMode = 'standard' | 'everything';

/** Every value of the setting, the default first. */
export const ANONYMIZATION_MODE_SETTINGS = [
  'ask',
  'standard',
  'everything',
] as const satisfies readonly AnonymizationModeSetting[];

/** The environment variable a command line reads the mode from. */
export const ANONYMIZATION_ENV = 'SANDFORGE_ANONYMIZATION';

/** The flag a command line takes for `everything`. */
export const ANONYMIZE_EVERYTHING_FLAG = '--anonymize-everything';

/** The DataOps template that masks every personal field of the objects a run plans. */
export const AUTO_PERSONAL_TEMPLATE_ID = 'tpl-auto-personal';

/** Whether `value` is a value of the setting. */
export function isAnonymizationModeSetting(value: unknown): value is AnonymizationModeSetting {
  return (
    typeof value === 'string' && (ANONYMIZATION_MODE_SETTINGS as readonly string[]).includes(value)
  );
}

/**
 * The setting as the editor holds it: one of its three values, `ask`
 * otherwise. A settings.json edited by hand can say anything, and a value
 * nobody chose is no answer to the question.
 */
export function anonymizationModeSettingOf(value: unknown): AnonymizationModeSetting {
  return isAnonymizationModeSetting(value) ? value : 'ask';
}

/**
 * The mode a run goes in when the setting is not asked about: `everything`
 * only when the setting says so.
 */
export function runModeOf(setting: AnonymizationModeSetting): RunAnonymizationMode {
  return setting === 'everything' ? 'everything' : 'standard';
}

/**
 * The mode a command line runs in: `everything` when it was given the flag,
 * or when {@link ANONYMIZATION_ENV} says `everything` (whatever its case);
 * `standard` otherwise — a value the variable does not know included, since
 * nothing changes silently.
 *
 * @param flagGiven - Whether the command line was given {@link ANONYMIZE_EVERYTHING_FLAG}.
 * @param env - The environment, `process.env` in a command line.
 */
export function commandLineRunMode(
  flagGiven: boolean,
  env: Readonly<Record<string, string | undefined>>,
): RunAnonymizationMode {
  if (flagGiven) return 'everything';
  return env[ANONYMIZATION_ENV]?.trim().toLowerCase() === 'everything' ? 'everything' : 'standard';
}
