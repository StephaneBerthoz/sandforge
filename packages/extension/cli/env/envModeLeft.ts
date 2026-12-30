/**
 * What stays in the org of a resource whose anonymization mode went up.
 *
 * Asked in a higher mode than it was applied in, a forge or a replay resource
 * is replaced: its earlier runs are taken back, then it runs again. The
 * removal keeps a record someone changed since, and one that holds what
 * someone added under it: a colleague's work, which no apply deletes. Both
 * keep the personal data their run wrote, and no later apply comes back to
 * them: the next one read an environment in order, and ended 0.
 *
 * Which mode a run went in is read from what it left beside the state: the
 * answer it printed, kept as its summary, or, stopped before it printed one,
 * the payload it was given. The state holds nothing more than it did: a run
 * whose removal kept a record is not marked taken back.
 */

import { readFileSync } from 'node:fs';
import type {
  EnvPersonalDataLeft,
  EnvPlan,
  EnvResourceState,
  EnvRunResult,
  EnvState,
  EnvStepResult,
} from '@sandforge/shared';
import { z } from 'zod';
import { DUPLICATE_SET_OBJECT } from '../../src/modules/forge/duplicateRecordSets.js';
import { commandOf, typedWord } from '../invocation.js';
import type { ModeOfRun } from './envEverything.js';
import type { EnvFileResource } from './envFile.js';
import type { EnvPreviewRead } from './kinds/common.js';
import { keptByOption, keptRegardlessWords } from './keptRegardless.js';
import { runTemplatePathOf } from './envState.js';

/** The mode each run of a resource went in, by its rank; none of a run that does not say it. */
export type RunModes = ReadonlyMap<number, ModeOfRun>;

/** From the one that leaves personal data as read to the one that replaces the most. */
const RANK: Readonly<Record<ModeOfRun, number>> = { none: 0, standard: 1, everything: 2 };

const mode = z.enum(['standard', 'everything']).optional().catch(undefined);

/** What a run's files say of its mode: a clone's summary, its template, a replay's answer or payload. */
const saysModeSchema = z.union([
  z.object({ anonymize: z.boolean(), anonymizationMode: mode }),
  z
    .object({ config: z.object({ anonymizePII: z.boolean(), anonymizationMode: mode }) })
    .transform(({ config }) => ({
      anonymize: config.anonymizePII,
      anonymizationMode: config.anonymizationMode,
    })),
  z
    .object({ choices: z.object({ mask: z.boolean(), anonymizationMode: mode }) })
    .transform(({ choices }) => ({
      anonymize: choices.mask,
      anonymizationMode: choices.anonymizationMode,
    })),
]);

/** The mode a file of a run says it went in; undefined when it is not there, or says none. */
function modeOfFile(file: string): ModeOfRun | undefined {
  try {
    const read = saysModeSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    if (!read.success) return undefined;
    return read.data.anonymize ? (read.data.anonymizationMode ?? 'standard') : 'none';
  } catch {
    return undefined;
  }
}

/** Whether a resource of the state copies an org's records: the kinds that have a mode. */
function hasMode(resource: Pick<EnvResourceState, 'kind'>): boolean {
  return resource.kind === 'forge' || resource.kind === 'replay';
}

/**
 * The mode of each run of a resource of the state, a destroyed one included.
 *
 * @param fileOf - Where a file of the state's folder is, by the path the state names it with.
 */
export function modesOfRuns(
  name: string,
  kept: Pick<EnvResourceState, 'kind' | 'runs'>,
  fileOf: (relativePath: string) => string,
): RunModes {
  const modes = new Map<number, ModeOfRun>();
  if (!hasMode(kept)) return modes;
  for (const run of kept.runs) {
    const said =
      (run.summary !== undefined ? modeOfFile(fileOf(run.summary)) : undefined) ??
      modeOfFile(fileOf(runTemplatePathOf(name, run.n)));
    if (said !== undefined) modes.set(run.n, said);
  }
  return modes;
}

/** {@link modesOfRuns} of every forge and replay resource of a state, by name. */
export function modesOfState(
  state: EnvState | undefined,
  fileOf: (relativePath: string) => string,
): Record<string, RunModes> {
  return Object.fromEntries(
    Object.entries(state?.resources ?? {})
      .filter(([, kept]) => hasMode(kept))
      .map(([name, kept]) => [name, modesOfRuns(name, kept, fileOf)]),
  );
}

/** The mode a resource goes in now; undefined of a kind that has none. */
export function modeNow(resource: EnvFileResource): ModeOfRun | undefined {
  if (resource.kind === 'replay') {
    const { mask, everything } = resource.run;
    return everything === true ? 'everything' : mask === true ? 'standard' : 'none';
  }
  if (resource.kind !== 'forge') return undefined;
  const { wholeOrg, template } = resource.run;
  if (wholeOrg !== undefined) {
    if (wholeOrg.everything === true) return 'everything';
    return wholeOrg.anonymize === true ? 'standard' : 'none';
  }
  if (template?.config.anonymizePII !== true) return 'none';
  return template.config.anonymizationMode ?? 'standard';
}

/**
 * The ranks of the runs of a resource not taken back whole that went in a
 * lower mode than it goes in now. A run that does not say its mode is one of
 * them where the resource goes in everything alone: nothing says it went so.
 * None of a resource the file gives another kind, whose runs are taken back
 * whole before the new kind runs.
 */
export function runsInLess(
  resource: EnvFileResource,
  kept: Pick<EnvResourceState, 'kind' | 'runs'> | undefined,
  modes: RunModes | undefined,
): ReadonlySet<number> {
  const now = modeNow(resource);
  if (now === undefined || kept === undefined || kept.kind !== resource.kind) return new Set();
  return new Set(
    kept.runs
      .filter((run) => {
        if (run.takenBack === true) return false;
        const went = modes?.get(run.n);
        return went === undefined ? now === 'everything' : RANK[went] < RANK[now];
      })
      .map((run) => run.n),
  );
}

/** Records per object, those of the same object added up, none of zero. */
export function summedLeft(objects: readonly EnvPersonalDataLeft[]): EnvPersonalDataLeft[] {
  const sums = new Map<string, number>();
  for (const { object, records } of objects) sums.set(object, (sums.get(object) ?? 0) + records);
  return [...sums].flatMap(([object, records]) => (records > 0 ? [{ object, records }] : []));
}

/** What the org holds of runs that went in a lower mode, by the previews of their removals. */
export interface LeftInLess {
  /** What a removal would keep: what stays once the resource is replaced. */
  kept: EnvPersonalDataLeft[];
  /** Every record of them still there. */
  present: EnvPersonalDataLeft[];
  /** A replace would take them all: nothing was changed, and what hangs from them was read. */
  free: boolean;
}

/**
 * {@link LeftInLess} of the previews of the runs {@link runsInLess} names. A
 * set in which the org's duplicate rules report records alike is none of
 * them: it names records, and holds no personal data of theirs.
 */
export function leftInLess(previews: ReadonlyArray<Pick<EnvPreviewRead, 'preview'>>): LeftInLess {
  const objects = previews.flatMap(({ preview }) =>
    preview.objects.filter((object) => object.objectApiName !== DUPLICATE_SET_OBJECT),
  );
  const keptOf = (object: (typeof objects)[number]): number =>
    object.keptChanged + (object.keptDependents ?? 0) + object.undeletable;
  const kept = summedLeft(
    objects.map((object) => ({ object: object.objectApiName, records: keptOf(object) })),
  );
  return {
    kept,
    present: summedLeft(
      objects.map((object) => ({
        object: object.objectApiName,
        records: keptOf(object) + object.toDelete,
      })),
    ),
    free:
      kept.length === 0 &&
      objects.every((object) => object.toDelete === 0 || object.keptDependents !== undefined),
  };
}

/** The line that takes an environment back, records changed since included. */
export function wholeDestroyLine(org: string, file?: string): string {
  return (
    `${commandOf('env')} destroy${file !== undefined ? ` --file ${typedWord(file)}` : ''} ` +
    `--org ${typedWord(org)} --include-changed`
  );
}

/** `N record(s) of its earlier runs stay in <org> with the personal data they were written with (…)`. */
function stayWords(left: readonly EnvPersonalDataLeft[], org: string, stay: string): string {
  const records = left.reduce((sum, each) => sum + each.records, 0);
  const objects = left.map((each) => `${each.object} ${each.records}`).join(', ');
  return (
    `${records} record(s) of its earlier runs ${stay} in ${org} with the personal data they were ` +
    `written with (${objects})`
  );
}

/**
 * How many records stay with the personal data a lower mode wrote, why no
 * apply takes them, and the way that does.
 *
 * @param stay - `would stay`, of a plan that replaces; `stay`, of what is there.
 * @param destroy - {@link wholeDestroyLine}.
 */
export function leftWords(
  left: readonly EnvPersonalDataLeft[],
  org: string,
  stay: 'would stay' | 'stay',
  destroy: string,
): string {
  return (
    `${stayWords(left, org, stay)}: changed since, or holding what someone added. No apply ` +
    'deletes them, and each ends in exit 3 while they are there. To delete them, with the ' +
    `rest of the environment and what people changed or added under it since: ${destroy}; then ` +
    'apply'
  );
}

/** The same of records nothing holds any more: a replace takes them. */
export function leftFreeWords(
  left: readonly EnvPersonalDataLeft[],
  org: string,
  resource: string,
): string {
  return (
    `${stayWords(left, org, 'stay')}, which nothing holds there any more: ` +
    `--replace ${resource} deletes them and runs it again. An apply without it leaves them, ` +
    'and ends in exit 3'
  );
}

/** The same of records the org refused to delete, or would refuse with the option too. */
function leftRefusedWords(
  left: readonly EnvPersonalDataLeft[],
  org: string,
  resource: string,
  destroy: string,
): string {
  return (
    `${stayWords(left, org, 'stay')}. ${keptRegardlessWords(destroy)}, then --replace ${resource} ` +
    'deletes them and runs it again'
  );
}

/** A step of an apply, as far as what it left is read. */
type RemovalStep = Pick<EnvStepResult, 'resource' | 'phase' | 'run' | 'objects'>;

/**
 * What an apply leaves with the personal data a lower mode wrote, per
 * resource, once its steps ended: what the removals of those runs kept, and
 * what its plan found there and let be. None where nothing stays.
 *
 * @param lessOf - The runs of each resource that went in a lower mode, as
 *   the state named them before the first step.
 */
export function leftByApply(input: {
  plan: Pick<EnvPlan, 'actions' | 'org'>;
  steps: readonly RemovalStep[];
  lessOf: ReadonlyMap<string, ReadonlySet<number>>;
  destroyLine: string;
}): NonNullable<EnvRunResult['personalDataLeft']> {
  const org = input.plan.org.alias ?? input.plan.org.organizationId;
  return input.plan.actions.flatMap((action) => {
    const { resource } = action;
    if (action.action === 'drifted' && action.personalDataLeft !== undefined) {
      return [{ resource, objects: action.personalDataLeft, message: action.why }];
    }
    const less = input.lessOf.get(resource);
    if (action.action !== 'replace' || less === undefined) return [];
    const kept = input.steps
      .filter((step) => step.resource === resource && step.phase === 'remove')
      .filter((step) => less.has(step.run))
      .flatMap((step) => step.objects);
    const objects = summedLeft(kept.map(({ object, kept: records }) => ({ object, records })));
    const { taken, regardless } = keptByOption(kept);
    const message = [
      ...(taken.length > 0 ? [leftWords(summedLeft(taken), org, 'stay', input.destroyLine)] : []),
      ...(regardless.length > 0
        ? [leftRefusedWords(summedLeft(regardless), org, resource, input.destroyLine)]
        : []),
    ].join('. And ');
    return objects.length > 0 ? [{ resource, objects, message }] : [];
  });
}
