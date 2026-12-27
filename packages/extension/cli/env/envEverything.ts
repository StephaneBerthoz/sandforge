/**
 * The mode `everything` of an environment: who asks it of a resource, and the
 * run it makes of one that copies an org's records.
 *
 * Three may ask: the resource where it says how it anonymizes, the file at
 * its top for every resource, and `SANDFORGE_ANONYMIZATION` for the command.
 * None can ask for less: over the file or the variable, a resource that
 * accepts real data, names the fields it anonymizes or does not mask is
 * anonymized whole, and the plan says so. A resource to leave out of it is
 * left out by giving the key to the others, not to the file.
 *
 * It reaches the `forge` and the `replay` resources, which copy what people
 * wrote in an org. A mask resource masks with the rules it names, as
 * `sandforge dataops` does whatever the variable says, and a frozen resource
 * loads its dataset as it was frozen: its plan says so. A seed and a users
 * resource copy no org's records.
 */

import { ANONYMIZATION_ENV, type EnvFile, type EnvForgeRun } from '@sandforge/shared';
import {
  anonymizationSettingRefusal,
  lineRunMode,
  type Environment,
  type SettingWords,
} from '../anonymizationSetting.js';
import type { EnvReplayRun } from './kinds/replay.js';

/**
 * Who has a resource go in the mode everything: the resource itself, the
 * file, or the variable; `none` when nobody does, in a file that asks it of
 * another resource.
 */
export type EverythingBy = 'resource' | 'file' | 'variable' | 'none';

/** What asks for everything of a forge resource, of a replay, and of the whole file. */
export const EVERYTHING_KEY = 'anonymize: { everything: true }';
export const REPLAY_EVERYTHING_KEY = 'mask: { everything: true }';

/** What the variable's two values have an environment do, as its refusal says it. */
const FILE_WORDS: SettingWords = {
  everything: `every forge and replay resource go as with ${EVERYTHING_KEY} in the file`,
  standard: 'each go as the file says',
  end: 'No org was reached.',
};

/** Why `plan` and `apply` refuse the variable's value, or undefined when they take it. */
export function envSettingRefusal(env: Environment): string | undefined {
  return anonymizationSettingRefusal(env, FILE_WORDS);
}

/**
 * Whether the variable asks for everything. A value it does not take asks for
 * nothing here: `plan` and `apply` refused it before, and the verbs that copy
 * no record go whatever it holds.
 */
function variableAsks(env: Environment): boolean {
  if (envSettingRefusal(env) !== undefined) return false;
  return lineRunMode(false, env) === 'everything';
}

/** Whether a resource asks for everything where it says how it anonymizes. */
function resourceAsks(resource: EnvFile['resources'][string]): boolean {
  if (resource.kind === 'forge') return resource.anonymize?.everything === true;
  return resource.kind === 'replay' && typeof resource.mask === 'object';
}

/**
 * Who asks for everything of a file's resources, by resource; undefined of
 * each when nobody asks it of any, as of every file before the key.
 */
export function everythingAskedOf(
  file: Pick<EnvFile, 'anonymize' | 'resources'>,
  env: Environment,
): (name: string) => EverythingBy | undefined {
  const above =
    file.anonymize?.everything === true ? 'file' : variableAsks(env) ? 'variable' : undefined;
  const rest = above ?? (Object.values(file.resources).some(resourceAsks) ? 'none' : undefined);
  return (name) => {
    const resource = file.resources[name];
    return resource !== undefined && resourceAsks(resource) ? 'resource' : rest;
  };
}

/** Whether what asks is above the resource, which it then changes. */
export function askedAbove(by: EverythingBy | undefined): by is 'file' | 'variable' {
  return by === 'file' || by === 'variable';
}

/** `of` without one of its optional keys. */
function without<T extends object, K extends keyof T>(of: T, key: K): Omit<T, K> {
  const left = { ...of };
  delete left[key];
  return left;
}

/**
 * A forge resource's run in the mode everything: its methods kept, the fields
 * its anonymization names set aside, which would have the other personal
 * fields of their objects copied as read.
 */
export function forgeInEverything<T extends EnvForgeRun>(run: T): T {
  if (run.wholeOrg) {
    return { ...run, wholeOrg: { ...run.wholeOrg, anonymize: true, everything: true } };
  }
  if (run.template === undefined) return run;
  const anonymization = without(run.template.anonymization ?? { rules: {} }, 'fields');
  return {
    ...run,
    template: {
      ...run.template,
      config: { ...run.template.config, anonymizePII: true, anonymizationMode: 'everything' },
      anonymization,
    },
  };
}

/** A replay resource's run in the mode everything, which is masking. */
export function replayInEverything(run: EnvReplayRun): EnvReplayRun {
  return { ...run, mask: true, everything: true };
}

/** How a run treats personal data: its mode, or `none` when it copies it as read. */
export type ModeOfRun = 'everything' | 'standard' | 'none';

/** A forge resource's run in the mode standard, and one that does not anonymize. */
function forgeInLess(run: EnvForgeRun): Array<{ run: EnvForgeRun; mode: ModeOfRun }> {
  if (run.wholeOrg) {
    const wholeOrg = without(run.wholeOrg, 'everything');
    return [
      { run: { ...run, wholeOrg }, mode: 'standard' },
      { run: { ...run, wholeOrg: { ...wholeOrg, anonymize: false } }, mode: 'none' },
    ];
  }
  if (run.template === undefined) return [];
  const config = without(run.template.config, 'anonymizationMode');
  const template = without(run.template, 'anonymization');
  return [
    { run: { ...run, template: { ...run.template, config } }, mode: 'standard' },
    {
      run: { ...run, template: { ...template, config: { ...config, anonymizePII: false } } },
      mode: 'none',
    },
  ];
}

/** A run as an earlier plan may have made it, and how it treated personal data. */
export interface RunOfOtherMode<Run> {
  run: Run;
  mode: ModeOfRun;
}

/**
 * A forge resource's run as it would be in the modes it does not go in now:
 * held to the fingerprint it was applied from, the one that answers it says
 * that the mode alone changed.
 *
 * @param written - The run as the file writes it, where more is asked above it.
 */
export function forgeOtherModes(
  run: EnvForgeRun,
  written?: EnvForgeRun,
): Array<RunOfOtherMode<EnvForgeRun>> {
  const inEverything = run.wholeOrg
    ? run.wholeOrg.everything === true
    : run.template?.config.anonymizationMode === 'everything';
  if (!inEverything) return [{ run: forgeInEverything(run), mode: 'everything' }];
  const own = written?.wholeOrg?.anonymize ?? written?.template?.config.anonymizePII;
  return [
    ...(written !== undefined
      ? [{ run: written, mode: own === true ? ('standard' as const) : ('none' as const) }]
      : []),
    ...forgeInLess(run),
  ];
}

/** The same of a replay's run. */
export function replayOtherModes(run: EnvReplayRun): Array<RunOfOtherMode<EnvReplayRun>> {
  if (run.everything !== true) return [{ run: replayInEverything(run), mode: 'everything' }];
  const standard = without(run, 'everything');
  return [
    { run: standard, mode: 'standard' },
    { run: { ...standard, mask: false }, mode: 'none' },
  ];
}

/** Who asks for everything, as a plan names it: the resource's own key, the file's, the variable. */
export function askerWords(by: Exclude<EverythingBy, 'none'>, ownKey: string): string {
  if (by === 'variable') return `${ANONYMIZATION_ENV}=everything asks`;
  return by === 'file' ? `the file’s ${EVERYTHING_KEY} asks` : `its ${ownKey} asks`;
}

/** What the plan says of a mask resource under a file or a variable that asks for everything. */
export function maskUnderEverythingNotes(by: EverythingBy | undefined): string[] {
  if (!askedAbove(by)) return [];
  return [
    `it masks with the rules it names: the mode everything, which ${askerWords(by, EVERYTHING_KEY)}, ` +
      'reaches the forge and replay resources alone',
  ];
}

/** What the plan says of a frozen resource under a file or a variable that asks for everything. */
export function frozenUnderEverythingNotes(by: EverythingBy | undefined): string[] {
  if (!askedAbove(by)) return [];
  return [
    `personal data: its records go in as its dataset was frozen, under the dataset’s own rules: ` +
      `the mode everything, which ${askerWords(by, EVERYTHING_KEY)}, does not change them`,
  ];
}
