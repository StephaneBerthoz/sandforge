/**
 * The options a clone began with, each by a digest of its value, as its
 * journal keeps them for the clone `--resume` takes up.
 *
 * The run's fingerprint says that one of them is another, never which: a
 * refusal then listed a dozen the journal does not keep, for whoever typed the
 * line to compare one by one. A digest names the one, and holds no value of
 * it: a filter or an owner may name a person.
 */
import { createHash } from 'node:crypto';
import type { ForgeConfig } from '@sandforge/shared';
import { canonicalJson } from '../../src/modules/forge/runFingerprint.js';
import { asKeptBefore } from './choicesOfTheLine.js';

/** What each key of a clone's setup (`cliRunSetup`) is given by on the line. */
const OPTION_WORDS: Readonly<Record<string, string>> = {
  sample: '--fit and its --fit-* flags',
  source: '--source',
  record: '--record',
  tables: '--object and --where',
  query: '--query',
  records: '--record',
  maxRoots: '--max-roots',
  depth: '--depth',
  customDepth: '--custom-depth',
  maxNodes: '--max-nodes',
  maxRecordsPerObject: '--max',
  anonymize: '--anonymize',
  anonymizationMode: '--anonymize-everything',
  keepContactPoints: '--keep-contact-points',
  upsert: '--upsert',
  expandOrphans: '--expand-orphans',
  maxOrphans: '--max-orphans',
  applyAssignmentRules: '--apply-assignment-rules',
  fieldExclusions: '--exclude',
  excludedObjects: '--exclude-object',
  ownerMappings: '--owner-map',
  owners: '--owners',
  objectSoqlFilters: '--filter or --where',
  fieldMappings: '--map',
  decisions: 'the decisions of --config or --template',
  anonymizationRules: 'the anonymization methods of --config or --template',
  fieldsAsRead: 'the fields --config copies as read',
  anonymizeFields: 'the fields the template anonymizes',
  files: '--files, --max-file-size or --files-as-is',
  readCeiling: '--max-records-per-object',
};

/** The keys two runs of one setup may say otherwise: the ids of the orgs, held to on their own. */
const NOT_OPTIONS = new Set(['targetOrgId', 'sourceOrgId']);

/** A digest of an option's value: enough to tell two apart, nothing to read it by. */
function digestOf(value: unknown): string {
  return createHash('sha256')
    .update(canonicalJson(value ?? null))
    .digest('hex')
    .slice(0, 16);
}

/** Each option of `setup` as a journal keeps it: one that is not given is left out. */
export function optionsBegun(setup: Readonly<Record<string, unknown>>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(setup)
      .filter(([key, value]) => !NOT_OPTIONS.has(key) && value !== undefined && value !== null)
      .map(([key, value]) => [key, digestOf(value)]),
  );
}

/**
 * The options of the line that are not those the run began with, as they are
 * typed; none told of a journal that keeps none, as one of a version before
 * 1.96.0.
 */
export function optionsOtherwise(
  begun: Readonly<Record<string, string>> | undefined,
  setup: Readonly<Record<string, unknown>>,
): string[] {
  if (!begun) return [];
  const now = optionsBegun(setup);
  const keys = [...new Set([...Object.keys(begun), ...Object.keys(now)])];
  return [
    ...new Set(
      keys.filter((key) => begun[key] !== now[key]).map((key) => OPTION_WORDS[key] ?? key),
    ),
  ];
}

/** That the options named differ, one or several: some are named by words that hold several. */
export function optionsDiffer(options: readonly string[]): string {
  const one = options.length === 1 && !/^the | and /.test(options[0]);
  return `${options.join(', ')} ${one ? 'differs' : 'differ'}`;
}

/** What a config's keys are given by on the line, as a refused resume names what differs. */
const SETUP_KEY_WORDS: Readonly<Record<string, string>> = {
  sourceOrgId: '--source',
  depth: '--depth',
  customDepth: '--custom-depth',
  soqlQuery: 'the first --object and its --where',
  anonymizePII: '--anonymize',
  keepContactPoints: '--keep-contact-points',
  maxRecordsPerObject: '--max',
  objectSoqlFilters: '--filter or --where',
  excludedObjects: '--exclude-object',
  fieldExclusions: '--exclude',
  fieldMappings: '--map',
  ownerMappings: '--owner-map',
  owners: '--owners',
  applyAssignmentRules: '--apply-assignment-rules',
  sample: '--fit and its --fit-* flags',
  picklistValueMappings: 'the decisions of --config or --template',
  recordTypeMappings: 'the decisions of --config or --template',
  defaultValues: 'the decisions of --config or --template',
  truncateFields: 'the decisions of --config or --template',
  skippedRows: 'the decisions of --config or --template',
  ignoredGaps: 'the decisions of --config or --template',
};

/** What a journal's config holds that names no choice of the run, or is said apart: its record. */
const SETUP_KEYS_UNSAID = new Set([
  'inputMode',
  'recordId',
  'targetOrgId',
  'skipEmpty',
  'batchSize',
  'dryRun',
]);

/**
 * What a journal of a version before 1.96.0 tells instead: the options whose
 * value in the config it began with is another now, of those it keeps
 * ({@link asKeptBefore}).
 */
export function configOtherwise(
  begun: Partial<ForgeConfig> | undefined,
  config: Partial<ForgeConfig> | undefined,
): string[] {
  if (!begun || !config) return [];
  const then: Record<string, unknown> = { ...begun };
  const now: Record<string, unknown> = { ...asKeptBefore(begun, config) };
  const flags = new Set<string>();
  for (const key of new Set([...Object.keys(then), ...Object.keys(now)])) {
    if (SETUP_KEYS_UNSAID.has(key)) continue;
    if (JSON.stringify(then[key] ?? null) !== JSON.stringify(now[key] ?? null)) {
      flags.add(SETUP_KEY_WORDS[key] ?? key);
    }
  }
  return [...flags];
}
