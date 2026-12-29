/**
 * A Forge run of the panel as the line that runs it again from a terminal,
 * and as a forge resource of `sandforge.yaml`.
 *
 * What a run decided beyond its input — the decisions taken on its gaps, the
 * objects and fields it left out, its filters and mappings, its depth and
 * caps, its anonymization down to the fields and its mode — is what a
 * template holds: the line and the resource name the run's template, as the
 * results' Export writes it, and say beside it what the run cloned from. A
 * clone of the whole org takes no template: its line says whether it
 * anonymizes, in the mode everything or
 * not, its contact points, its owners and its sample, and reads the choices
 * Review made from the file `--config` takes, a method other than a
 * category's default and a personal field copied as it is among them. Its
 * resource says the same where the file's keys can: a run with choices, the assignment rules
 * applied, or a sample drawn otherwise than a resource's `fit` says, is given
 * as a line alone, never as a resource that would clone more than the run
 * did.
 *
 * The command line and a resource hold a run to 10 000 records unless told
 * otherwise, which the panel never does: both say how many a larger run
 * takes. What Review chose beside the configuration — the files copied, the
 * target's automation muted, the checkpoint taken first — is on the line
 * alone: a resource has no key for them, nor a template read by one.
 */

import type { EnvForgeFit } from '../types/env.types.js';
import type {
  ForgeAnonymizationCategory,
  ForgeConfig,
  ForgeSampleOptions,
} from '../types/forge.types.js';
import type { AnonymizationMethod } from '../types/common.types.js';
import { FILE_COPY_DEFAULT_MAX_MB } from '../constants/file-copy.js';
import { FORGE_SAMPLE_DEFAULTS } from '../constants/forge-sample.js';
import {
  FORGE_MAX_TOTAL_DEFAULT,
  FORGE_RESOURCE_MAX_TOTAL,
  FORGE_ROOTS_MAX,
} from './forge-run-gate.js';
import { envResourceNameOf, sandforgeDryRunLine } from './command-line.js';
import { soqlRootQuery } from './soqlRoot.js';
import { yamlOf } from './yaml-text.js';

/** The role a resource names the org it clones from by. */
export const FORGE_SOURCE_ROLE = 'source';

/** The variable a file reads the source org's alias from, as its `orgs` example names it. */
export const FORGE_SOURCE_ALIAS_ENV = 'SANDFORGE_SOURCE_ALIAS';

/** The key of a `sandforge.yaml` that has its apply take a checkpoint first: no resource has one of its own. */
export const FORGE_FILE_CHECKPOINT_KEY = 'checkpoint.before';

/**
 * The keys of a Forge config `sandforge clone --config` reads: the decisions
 * taken in Review's Gaps row, the fields and objects left out, the filters,
 * the mappings and the owners. The command line refuses any other key.
 */
export const FORGE_CHOICES_FILE_KEYS = [
  'fieldExclusions',
  'excludedObjects',
  'ownerMappings',
  'owners',
  'objectSoqlFilters',
  'fieldMappings',
  'picklistValueMappings',
  'recordTypeMappings',
  'defaultValues',
  'truncateFields',
  'skippedRows',
  'ignoredGaps',
] as const satisfies ReadonlyArray<keyof ForgeConfig>;

/** The key of that file that says how the run anonymizes (`forgeAnonymizationChoicesSchema`), no Forge config holding it. */
export const FORGE_ANONYMIZATION_CHOICES_KEY = 'anonymization';

/** The method of each category of personal data when a run is given none. */
export const FORGE_DEFAULT_ANONYMIZATION_RULES: Readonly<
  Record<ForgeAnonymizationCategory, AnonymizationMethod>
> = {
  email: 'fake',
  phone: 'mask',
  name: 'fake',
  address: 'fake',
  ssn_id: 'redact',
  financial: 'hash',
  other: 'nullify',
};

/** How a run anonymizes beside its configuration, as Review holds it. */
export interface ForgeAnonymizationChoices {
  /** The method of each category; one left out takes its default. */
  rules?: Partial<Record<ForgeAnonymizationCategory, AnonymizationMethod>>;
  /** The personal fields it copies as they are, by object: those the person took out. */
  fieldsAsRead?: Record<string, string[]>;
}

/** The file the line of a clone of the whole org reads its choices from, as Export choices… writes it. */
export const FORGE_WHOLE_ORG_CHOICES_FILE = 'forge-choices-whole-org.json';

/** What a Forge run is given back as. */
export interface ForgeAsCode {
  /** `npx sandforge clone --dry-run --source <alias> --target <alias> …`. */
  line: string;
  /**
   * The resource's name and its keys, as the file's schema reads them; absent
   * where no resource says what the run did, which the line alone then says.
   */
  resource?: { name: string; keys: Record<string, unknown> };
  /** The org role and the resource, under `orgs:` and `resources:`, as YAML; absent with the resource. */
  yaml?: string;
  /**
   * Why no resource is given, absent beside one: the run took more records
   * than a resource lets one write (`records`), whatever else it did, or did
   * what a resource has no key for (`settings`).
   */
  noResource?: 'records' | 'settings';
  /** Whether the line, and the resource when there is one, read the run's template, which is to be exported first. */
  readsTemplate: boolean;
  /**
   * Of a clone of the whole org that made choices in Review: the file the
   * line reads them from (`--config`), to be written before the line runs.
   */
  choices?: { fileName: string; content: string };
  /**
   * The flags the line has and no resource a key for: those of the run's
   * files, its mute and its checkpoint; empty when it did none of them.
   */
  lineOnly: string[];
}

/** What a Forge run is turned into code from. */
export interface ForgeRunToCode {
  /** The run's configuration, as the results hold it. */
  config: ForgeConfig;
  /** The run's template: its file, as Export names it, and its id in the file. */
  template: { fileName: string; id: string };
  /** The orgs, by their aliases. */
  source: string;
  target: string;
  /** What the resource is named after, as the run's root object. */
  name: string;
  /** The records the run read to write them, or of a simulation would; unknown when absent. */
  recordCount?: number;
  /**
   * How the run anonymized: said by its template, or, of a clone of the whole
   * org, by the choices its line reads, where it is not each category by its
   * default method on every personal field.
   */
  anonymization?: ForgeAnonymizationChoices;
  /**
   * The files the run copied, the largest in MB, and whether they were
   * accepted as they are; absent when it copied none. A sample copies none,
   * whatever is given here.
   */
  files?: { maxFileSizeMB: number; acceptedAsIs: boolean };
  /** Whether the run muted the target's automation, or of a simulation would. */
  muteAutomation?: boolean;
  /** Whether the run took a checkpoint before its first write, or of a simulation would. */
  checkpointFirst?: boolean;
}

/** What a larger run than the default bound is rounded up to, for the records the source gained since. */
const MAX_TOTAL_STEP = 1_000;

/**
 * The most records the line and the resource let the clone write: none said
 * while the default bound holds the run; past it, the run's count up to the
 * next thousand. Left at the default, the line of a clone of the whole org
 * was refused, and that of a sample drew a smaller one, both without a word
 * of the run it was copied from.
 */
function maxTotalOf(recordCount: number | undefined): number | undefined {
  if (recordCount === undefined || recordCount <= FORGE_MAX_TOTAL_DEFAULT) return undefined;
  return (Math.floor(recordCount / MAX_TOTAL_STEP) + 1) * MAX_TOTAL_STEP;
}

/** Whether a configuration clones the whole org, which takes no template. */
function wholeOrg(config: ForgeConfig): boolean {
  return config.inputMode === 'org' || config.depth === 'all';
}

/**
 * What the run cloned from, in the flags of the line and the keys of a
 * resource: one record by its id, the records a query chose, a table under
 * its condition. Undefined for a configuration that names none of them.
 */
function inputOf(
  config: ForgeConfig,
): { words: string[]; keys: Record<string, unknown> } | undefined {
  if (config.inputMode === 'record' || (config.recordId && !config.soqlQuery)) {
    if (!config.recordId) return undefined;
    return { words: ['--record', config.recordId], keys: { record: { id: config.recordId } } };
  }
  if (!config.soqlQuery) return undefined;
  const query = soqlRootQuery(config.soqlQuery);
  if (query === null || query.unresolvedAlias === true) return undefined;
  if (config.queryScope === 'tables') {
    return {
      words: [
        '--object',
        query.objectApiName,
        ...(query.where !== null ? ['--where', query.where] : []),
      ],
      keys: {
        tables: [
          { object: query.objectApiName, ...(query.where !== null ? { where: query.where } : {}) },
        ],
      },
    };
  }
  const limit = Math.min(
    config.maxRoots ?? (Number.isInteger(query.limit) ? (query.limit as number) : FORGE_ROOTS_MAX),
    FORGE_ROOTS_MAX,
  );
  return {
    words: [
      '--query',
      config.soqlQuery,
      ...(config.maxRoots !== undefined ? ['--max-roots', String(config.maxRoots)] : []),
    ],
    keys: {
      records: {
        object: query.objectApiName,
        ...(query.where !== null ? { where: query.where } : {}),
        ...(query.orderBy !== null ? { orderBy: query.orderBy } : {}),
        limit,
      },
    },
  };
}

/** The org role the resource clones from, its alias read from the environment. */
const ORGS = { [FORGE_SOURCE_ROLE]: { alias: { env: FORGE_SOURCE_ALIAS_ENV } } };

/**
 * Whether a config anonymizes in the mode everything: the mode, and its
 * switch on. In the mode, a run whose switch was turned off anonymized nothing.
 */
function anonymizesEverything(config: ForgeConfig): boolean {
  return config.anonymizePII && config.anonymizationMode === 'everything';
}

/**
 * Whether a choice holds anything: an empty list or mapping chooses nothing,
 * nor does a mapping of an object to an empty one.
 */
function holdsAny(value: unknown, depth = 0): boolean {
  if (value === undefined || value === null) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') {
    const entries = Object.values(value);
    return depth > 0 ? entries.length > 0 : entries.some((entry) => holdsAny(entry, 1));
  }
  return true;
}

/**
 * The choices of a clone of the whole org that `--config` reads, its
 * anonymization among them, those it holds alone, or undefined when it holds
 * none. Its owners go on the line,
 * `--owners`, which a resource says too; an object left out is named once,
 * and an object whose list of fields left out is empty is not named.
 */
function wholeOrgChoicesOf(
  config: ForgeConfig,
  anonymization: ForgeAnonymizationChoices | undefined,
): Record<string, unknown> | undefined {
  const choices: Record<string, unknown> = {};
  for (const key of FORGE_CHOICES_FILE_KEYS) {
    if (key === 'owners') continue;
    const value = config[key];
    if (!holdsAny(value)) continue;
    if (key === 'excludedObjects') choices[key] = [...new Set(config.excludedObjects)];
    else if (key === 'fieldExclusions') {
      choices[key] = Object.fromEntries(
        Object.entries(config.fieldExclusions ?? {}).filter(([, fields]) => fields.length > 0),
      );
    } else choices[key] = value;
  }
  const anonymized = anonymizationChoicesOf(config, anonymization);
  if (anonymized) choices[FORGE_ANONYMIZATION_CHOICES_KEY] = anonymized;
  return Object.keys(choices).length > 0 ? choices : undefined;
}

/**
 * How a clone of the whole org anonymized, for its choices file: every method
 * where one is not its category's default, and the fields it copied as they
 * were. Undefined for a run that anonymized nothing, or all of it by default.
 */
function anonymizationChoicesOf(
  config: ForgeConfig,
  { rules = {}, fieldsAsRead = {} }: ForgeAnonymizationChoices = {},
): ForgeAnonymizationChoices | undefined {
  if (!config.anonymizePII) return undefined;
  const methods = { ...FORGE_DEFAULT_ANONYMIZATION_RULES, ...rules };
  const categories = Object.keys(methods) as ForgeAnonymizationCategory[];
  const chosen = categories.some(
    (category) => methods[category] !== FORGE_DEFAULT_ANONYMIZATION_RULES[category],
  );
  const asRead = Object.entries(fieldsAsRead).filter(([, fields]) => fields.length > 0);
  if (!chosen && asRead.length === 0) return undefined;
  return {
    ...(chosen ? { rules: methods } : {}),
    ...(asRead.length > 0 ? { fieldsAsRead: Object.fromEntries(asRead) } : {}),
  };
}

/** The flag that lets a clone write `maxTotal` records, nothing while its default holds it. */
function maxTotalWords(maxTotal: number | undefined): string[] {
  return maxTotal !== undefined ? ['--max-total', String(maxTotal)] : [];
}

/**
 * The flags of what a run did beside its configuration: its files, never
 * with `--fit`, which the command line refuses beside them, the mute and the
 * checkpoint. `--files-as-is` goes with the files of a run that anonymizes:
 * the command line refuses them without it, and the run was started with it
 * accepted.
 */
function runSettingsWords(run: ForgeRunToCode): string[] {
  const files = run.config.sample === undefined ? run.files : undefined;
  return [
    ...(files !== undefined
      ? [
          '--files',
          ...(files.maxFileSizeMB !== FILE_COPY_DEFAULT_MAX_MB
            ? ['--max-file-size', String(files.maxFileSizeMB)]
            : []),
          ...(run.config.anonymizePII && files.acceptedAsIs ? ['--files-as-is'] : []),
        ]
      : []),
    ...(run.muteAutomation === true ? ['--mute-automation'] : []),
    ...(run.checkpointFirst === true ? ['--checkpoint-first'] : []),
  ];
}

/** The flags among the words of a line, without the values they take. */
function flagsOf(words: readonly string[]): string[] {
  return words.filter((word) => word.startsWith('--'));
}

/** Whether a run took more records than a resource lets one write, whatever its file says. */
function pastTheResource(recordCount: number | undefined): boolean {
  return recordCount !== undefined && recordCount > FORGE_RESOURCE_MAX_TOTAL;
}

/** The key that lets a resource write `maxTotal` records, the most it takes at most; nothing while its default holds it. */
function maxTotalKey(maxTotal: number | undefined): { maxTotal?: number } {
  return maxTotal !== undefined ? { maxTotal: Math.min(maxTotal, FORGE_RESOURCE_MAX_TOTAL) } : {};
}

/** The word `--fit-window` and a resource's `fit.window` name each field of a window by. */
const WINDOW_WORDS = { CreatedDate: 'created', LastModifiedDate: 'modified' } as const;

/**
 * The flags a sample of the whole org is drawn by, after `--fit share`: each
 * option the run set, the flag of its name. Not the plan a dry run kept,
 * a path of this machine, nor a bound in records: the panel sets none, and
 * the line says, for every run past it, what replaces the default the command
 * line draws a sample under ({@link maxTotalOf}).
 */
export function forgeSampleWords(sample: ForgeSampleOptions): string[] {
  const window = sample.window;
  return [
    ...(sample.withinMB !== undefined ? ['--fit-within', String(sample.withinMB)] : []),
    ...(sample.seed !== undefined ? ['--fit-seed', String(sample.seed)] : []),
    ...(sample.draw !== undefined ? ['--fit-draw', sample.draw] : []),
    ...(window !== undefined
      ? [
          '--fit-window',
          window.lastDays !== undefined
            ? `${WINDOW_WORDS[window.field]}:${window.lastDays}d`
            : `${WINDOW_WORDS[window.field]}:${window.from ?? ''}..${window.to ?? ''}`,
        ]
      : []),
    ...Object.entries(sample.rootWhere ?? {}).flatMap(([object, where]) => [
      '--fit-where',
      `${object}=${where}`,
    ]),
    ...(sample.strata ?? []).flatMap((stratum) => ['--fit-strata', stratum]),
    ...(sample.parents !== undefined ? ['--fit-parents', sample.parents] : []),
    ...(sample.children !== undefined ? ['--fit-children', String(sample.children)] : []),
    ...(sample.whole ?? []).flatMap((object) => ['--fit-whole', object]),
    ...(sample.floor !== undefined ? ['--fit-floor', String(sample.floor)] : []),
  ];
}

/**
 * A sample as a forge resource's `fit` says it: `share`, or the options its
 * keys name. Undefined when the run drew it in a way `fit` has no key for —
 * its parents, its children or its floor away from their default, objects
 * copied whole —: a resource would draw another sample.
 */
function fitOf(sample: ForgeSampleOptions): 'share' | EnvForgeFit | undefined {
  if (
    (sample.parents !== undefined && sample.parents !== FORGE_SAMPLE_DEFAULTS.parents) ||
    (sample.children !== undefined && sample.children !== FORGE_SAMPLE_DEFAULTS.children) ||
    (sample.floor !== undefined && sample.floor !== FORGE_SAMPLE_DEFAULTS.floor) ||
    (sample.whole ?? []).length > 0
  ) {
    return undefined;
  }
  const window = sample.window;
  const fit: EnvForgeFit = {
    ...(sample.withinMB !== undefined ? { withinMB: sample.withinMB } : {}),
    ...(sample.seed !== undefined ? { seed: sample.seed } : {}),
    ...(sample.draw !== undefined ? { draw: sample.draw } : {}),
    ...(window !== undefined
      ? {
          window: {
            field: WINDOW_WORDS[window.field],
            ...(window.from !== undefined ? { from: window.from } : {}),
            ...(window.to !== undefined ? { to: window.to } : {}),
            ...(window.lastDays !== undefined ? { lastDays: window.lastDays } : {}),
          },
        }
      : {}),
    ...(Object.keys(sample.rootWhere ?? {}).length > 0 ? { where: { ...sample.rootWhere } } : {}),
    ...((sample.strata ?? []).length > 0 ? { strata: [...(sample.strata ?? [])] } : {}),
  };
  return Object.keys(fit).length > 0 ? fit : 'share';
}

/**
 * A clone of the whole org as its line, its choices file and, where a
 * resource's keys say all of it, its resource. The line names its
 * anonymization whatever it is: `sandforge clone --depth all` anonymizes
 * unasked a production source alone, and a full copy holding production's
 * people would be copied as read.
 */
function wholeOrgAsCode(
  config: ForgeConfig,
  name: string,
  orgWords: readonly string[],
  recordCount: number | undefined,
  settingsWords: readonly string[],
  anonymization: ForgeAnonymizationChoices | undefined,
): ForgeAsCode {
  const maxTotal = maxTotalOf(recordCount);
  const everything = anonymizesEverything(config);
  const choices = wholeOrgChoicesOf(config, anonymization);
  const sample = config.sample;
  const fit = sample !== undefined ? fitOf(sample) : undefined;
  const lineOnly = flagsOf(settingsWords);
  const line = sandforgeDryRunLine(
    ['clone'],
    [
      ...orgWords,
      '--depth',
      'all',
      ...(choices !== undefined ? ['--config', FORGE_WHOLE_ORG_CHOICES_FILE] : []),
      !config.anonymizePII
        ? '--no-anonymize'
        : everything
          ? '--anonymize-everything'
          : '--anonymize',
      ...(config.keepContactPoints === true ? ['--keep-contact-points'] : []),
      ...(config.applyAssignmentRules === true ? ['--apply-assignment-rules'] : []),
      ...(config.owners !== undefined ? ['--owners', config.owners] : []),
      ...(sample !== undefined ? ['--fit', 'share', ...forgeSampleWords(sample)] : []),
      ...maxTotalWords(maxTotal),
      ...settingsWords,
    ],
  );
  const choicesFile =
    choices !== undefined
      ? {
          choices: {
            fileName: FORGE_WHOLE_ORG_CHOICES_FILE,
            content: `${JSON.stringify(choices, null, 2)}\n`,
          },
        }
      : {};
  // A resource of the whole org has no key for the choices of Review, the
  // assignment rules or a sample's other options: given, it would clone more
  // than the run did. Nor does it take a run past its most records.
  const noResource = pastTheResource(recordCount)
    ? 'records'
    : choices !== undefined ||
        config.applyAssignmentRules === true ||
        (sample !== undefined && fit === undefined)
      ? 'settings'
      : undefined;
  if (noResource !== undefined) {
    return { line, noResource, readsTemplate: false, ...choicesFile, lineOnly };
  }
  const keys: Record<string, unknown> = {
    kind: 'forge',
    source: FORGE_SOURCE_ROLE,
    depth: 'all',
    // Each category by its default method: the resource of the whole org takes
    // no rules, and a run that chose others is given none.
    ...(everything
      ? { anonymize: { everything: true } }
      : config.anonymizePII
        ? { anonymize: { rules: {} } }
        : {}),
    ...(config.keepContactPoints === true ? { keepContactPoints: true } : {}),
    ...(config.owners !== undefined ? { owners: config.owners } : {}),
    ...(fit !== undefined ? { fit } : {}),
    ...maxTotalKey(maxTotal),
  };
  return {
    line,
    resource: { name, keys },
    yaml: yamlOf({ orgs: ORGS, resources: { [name]: keys } }),
    readsTemplate: false,
    lineOnly,
  };
}

/**
 * A Forge run as the line and the resource that clone it again, or undefined
 * when its configuration names nothing a line can say it cloned from.
 */
export function forgeAsCode(run: ForgeRunToCode): ForgeAsCode | undefined {
  const { config } = run;
  const name = envResourceNameOf(run.name, 'clone');
  const orgWords = ['--source', run.source, '--target', run.target];
  const maxTotal = maxTotalOf(run.recordCount);
  const settingsWords = runSettingsWords(run);
  if (wholeOrg(config)) {
    return wholeOrgAsCode(
      config,
      name,
      orgWords,
      run.recordCount,
      settingsWords,
      run.anonymization,
    );
  }
  const input = inputOf(config);
  if (input === undefined) return undefined;
  const keys: Record<string, unknown> = {
    kind: 'forge',
    source: FORGE_SOURCE_ROLE,
    ...input.keys,
    template: { file: run.template.fileName, id: run.template.id },
    ...maxTotalKey(maxTotal),
  };
  return {
    // The template holds the mode, which the command line reads from it; the
    // flag says it on the line too. A clone of a production org anonymizes
    // unless told: the line of a run that anonymized nothing tells it.
    line: sandforgeDryRunLine(
      ['clone'],
      [
        ...orgWords,
        ...input.words,
        '--template',
        run.template.fileName,
        ...(anonymizesEverything(config) ? ['--anonymize-everything'] : []),
        ...(config.anonymizePII ? [] : ['--no-anonymize']),
        ...maxTotalWords(maxTotal),
        ...settingsWords,
      ],
    ),
    ...(pastTheResource(run.recordCount)
      ? { noResource: 'records' as const }
      : {
          resource: { name, keys },
          yaml: yamlOf({ orgs: ORGS, resources: { [name]: keys } }),
        }),
    readsTemplate: true,
    lineOnly: flagsOf(settingsWords),
  };
}
