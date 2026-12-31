/**
 * What the line of a clone chooses — the fields and the objects it leaves
 * out, the fields it renames, its filters, its owners, its decisions — as the
 * config of its run holds them, and what a journal kept of them.
 *
 * Every form of a clone goes by these: from a record, from the records of a
 * query, of whole tables, of the whole org. A clone from records wrote none of
 * them at the head of its journal, and `--verify` of that journal counted
 * missing the lookup the clone had been told to leave out.
 */
import type { ForgeConfig } from '@sandforge/shared';

import type { ForgeRunResumeHead } from '../../src/modules/forge/ForgeRunJournal.js';
import type { CliArgs } from './args.js';

/** What of a line says its choices. */
type ChoicesGiven = Pick<
  CliArgs,
  | 'fieldExclusions'
  | 'excludedObjects'
  | 'ownerMappings'
  | 'owners'
  | 'objectSoqlFilters'
  | 'fieldMappings'
  | 'keepContactPoints'
  | 'applyAssignmentRules'
  | 'dryRun'
> &
  Partial<Pick<CliArgs, 'decisions'>>;

/** Whether a map or a list of choices holds one. */
const some = (choices: object): boolean => Object.keys(choices).length > 0;

/** The choices of the line, each in the field of the config the run reads it from; none it does not give. */
export function choicesOfTheLine(args: ChoicesGiven): Partial<ForgeConfig> {
  const { fieldExclusions, excludedObjects, ownerMappings, objectSoqlFilters, fieldMappings } =
    args;
  return {
    ...(some(fieldExclusions) ? { fieldExclusions } : {}),
    ...(some(excludedObjects) ? { excludedObjects } : {}),
    ...(some(ownerMappings) ? { ownerMappings } : {}),
    ...(args.owners !== undefined ? { owners: args.owners } : {}),
    ...(some(objectSoqlFilters) ? { objectSoqlFilters } : {}),
    ...(some(fieldMappings) ? { fieldMappings } : {}),
    ...(args.keepContactPoints ? { keepContactPoints: true } : {}),
    ...(args.applyAssignmentRules ? { applyAssignmentRules: true } : {}),
    ...(args.dryRun ? { dryRun: true } : {}),
    ...args.decisions,
  };
}

/** Whether a run's config copies the records it names, or those a query chooses, and no whole table. */
function fromRecords(config: Partial<Pick<ForgeConfig, 'inputMode' | 'queryScope'>>): boolean {
  return config.inputMode === 'record' || config.queryScope === 'records';
}

/**
 * The config the journal of a clone says its run was begun with, when it says
 * the choices of its line as well; nothing when it does not. The command line
 * of a version before 1.96.0, whose journals keep no `options`, wrote those of
 * a clone from records nowhere: read as none, a lookup it had been told to
 * leave out would be said broken, and nothing would say it may be by choice.
 */
export function choicesKeptIn(
  head: Pick<ForgeRunResumeHead, 'options' | 'startedWith'> | undefined,
): Partial<ForgeConfig> | undefined {
  const config = head?.startedWith?.config;
  if (!config || head.options !== undefined || !fromRecords(config)) return config;
  return config.fieldExclusions || config.fieldMappings ? config : undefined;
}

/** What the config of a clone from records says in a journal of the command line before 1.96.0. */
const KEPT_BEFORE: ReadonlySet<string> = new Set([
  'inputMode',
  'recordId',
  'soqlQuery',
  'queryScope',
  'maxRoots',
  'depth',
  'customDepth',
  'sourceOrgId',
  'targetOrgId',
  'anonymizePII',
  'anonymizationMode',
  'skipEmpty',
  'batchSize',
]);

/**
 * `config` held to what the journal of an earlier version could say of it,
 * for the two to be compared: of a clone from records, none of its choices.
 * Compared whole, every choice of the line read as one the run had not been
 * begun with, and the refused resume named them all.
 */
export function asKeptBefore(
  begun: Partial<ForgeConfig>,
  config: Partial<ForgeConfig>,
): Partial<ForgeConfig> {
  if (!fromRecords(begun)) return config;
  return Object.fromEntries(
    Object.entries(config).filter(([key]) => KEPT_BEFORE.has(key) || key in begun),
  );
}
