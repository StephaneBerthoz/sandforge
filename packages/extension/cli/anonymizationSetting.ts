/**
 * `SANDFORGE_ANONYMIZATION`, read in one place by every command and by the
 * MCP server: the mode it asks for, and the refusal of a value it does not
 * take. `all`, `true` or `1` was read as nothing given: the run went on in
 * the mode `standard`, and whoever set the variable believed it went further.
 */

import {
  ANONYMIZATION_ENV,
  ANONYMIZE_EVERYTHING_FLAG,
  type RunAnonymizationMode,
} from '@sandforge/shared';
import { saidLines } from './saidLine.js';

/** An environment, `process.env` in a command. */
export type Environment = Readonly<Record<string, string | undefined>>;

/** What each of the two values has whoever reads the variable do, and what its refusal ends on. */
export interface SettingWords {
  /** What `everything` has: "the run go as with --anonymize-everything". */
  everything: string;
  /** What `standard`, or leaving it out, has: "it go as its line says". */
  standard: string;
  /** What the refusal kept from happening: "Nothing was run.". */
  end: string;
}

/** The words of a command that takes `--anonymize-everything`. */
const LINE_WORDS: SettingWords = {
  everything: `the run go as with ${ANONYMIZE_EVERYTHING_FLAG}`,
  standard: 'it go as its line says',
  end: 'Nothing was run.',
};

/** The variable's value as it is compared: its case and the spaces around it mean nothing. */
function valueOf(env: Environment): string {
  return env[ANONYMIZATION_ENV]?.trim().toLowerCase() ?? '';
}

/**
 * Why the value of `SANDFORGE_ANONYMIZATION` is refused, naming the two it
 * takes, or undefined when it is one of them, or empty.
 */
export function anonymizationSettingRefusal(
  env: Environment = process.env,
  words: SettingWords = LINE_WORDS,
): string | undefined {
  if (['', 'standard', 'everything'].includes(valueOf(env))) return undefined;
  return (
    `${ANONYMIZATION_ENV} is "${env[ANONYMIZATION_ENV]}": everything has ${words.everything}, ` +
    `standard or leaving it out has ${words.standard}. ${words.end}`
  );
}

/**
 * The mode a run goes in: `everything` when it was asked for it, or when the
 * variable says so; `standard` otherwise. A value the variable does not take
 * stops it, whatever the run was asked.
 *
 * @param asked - Whether the line, or the call, asks for everything itself.
 * @param refuse - Stops what reads it: a command says the line and exits 2.
 * @param words - What the refusal says of the two values.
 */
export function lineRunMode(
  asked: boolean,
  env: Environment,
  refuse: (line: string) => never = exitOnSetting,
  words: SettingWords = LINE_WORDS,
): RunAnonymizationMode {
  const refusal = anonymizationSettingRefusal(env, words);
  if (refusal !== undefined) return refuse(refusal);
  return asked || valueOf(env) === 'everything' ? 'everything' : 'standard';
}

/** Says the refusal of a command's line and ends it, exit 2. */
function exitOnSetting(line: string): never {
  process.stderr.write(`${saidLines(line)}\n`);
  process.exit(2);
}
