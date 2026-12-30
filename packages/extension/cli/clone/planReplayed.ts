/**
 * The plan of a dry run a clone is given to write (`--fit-plan`), opened and
 * held to the choices it was drawn for; and what became of its source since,
 * by object, said before a row is read. A table emptied or filled refuses
 * nothing: the plan holds ids. An object the run can no longer copy, whose
 * records the plan holds, is refused by its name.
 */
import type { ForgeGraph } from '@sandforge/shared';
import { SAMPLE_PLAN_MISMATCH, sampleGateErrorOf } from '../../src/modules/forge/ForgeRunGate.js';
import { planFingerprintsOf, planInTheGraph } from '../../src/modules/forge/sample/planSetup.js';
import {
  SAMPLE_PLAN_MAX_AGE_MS,
  SamplePlan,
  SamplePlanError,
} from '../../src/modules/forge/sample/samplePlanStore.js';
import type { ObjectSince } from './graphTakenUp.js';

/** The run a plan is given to. */
export interface PlanRun {
  /** The alias of its source, and that org's own id. */
  source: string;
  sourceOrganizationId?: string;
  graph: ForgeGraph;
  /** Its setup, had its source been named by this alias. */
  setupOf: (source: string) => Record<string, unknown>;
}

/** What a run gives the plan of a dry run it writes, or why it cannot. */
export type PlanReplayed =
  | { plan: SamplePlan; since: ObjectSince[] }
  | { refused: { code: string; message: string } };

/** The most objects a refusal names. */
const NAMED_MOST = 10;

/** The plan in the folder `dir` as the run that writes it finds it: see the top of this file. */
export async function planReplayed(
  dir: string,
  run: PlanRun,
  now: Date = new Date(),
): Promise<PlanReplayed> {
  const refused = (code: string, message: string): PlanReplayed => ({
    refused: {
      code,
      message: message.replace(/ Nothing was written\.$/, ` Given: ${dir}. Nothing was written.`),
    },
  });
  let plan: SamplePlan;
  try {
    plan = await SamplePlan.open(dir, {
      sourceOrgId: run.source,
      sourceOrganizationId: run.sourceOrganizationId,
      // Drawn under another alias of the source, its setup names that one.
      fingerprint: (source) => planFingerprintsOf(run.graph, run.setupOf(source)),
    });
    if (plan.ageMs(now) >= SAMPLE_PLAN_MAX_AGE_MS) {
      throw new SamplePlanError('gone', 'The plan of this sample is a day old or more.');
    }
  } catch (err: unknown) {
    const stop = sampleGateErrorOf(err, 'replay');
    if (!stop) throw err;
    return refused(stop.code, stop.message);
  }
  const { sample } = plan.manifest;
  const { emptied, filled, notReached } = planInTheGraph(sample, run.graph);
  if (notReached.length > 0) {
    const named = notReached
      .slice(0, NAMED_MOST)
      .map(({ objectApiName, kept }) => `${kept} record(s) of ${objectApiName}`);
    const more = notReached.length - named.length;
    return refused(
      SAMPLE_PLAN_MISMATCH,
      `The plan given to --fit-plan holds ${named.join(', ')}${more > 0 ? ` and of ${more} more object(s)` : ''}, ` +
        `which this run cannot copy now: ${run.source} or the target no longer lists them, or no ` +
        'longer lets its user take them. Give them back and run this line again, or run the dry ' +
        'run again and replay the plan it prints. Nothing was written.',
    );
  }
  const then = new Map(sample.objects.map((object) => [object.objectApiName, object.sourceRows]));
  const counted = new Map(run.graph.nodes.map((node) => [node.objectApiName, node]));
  const since: ObjectSince[] = [
    ...emptied.map((objectApiName) => ({
      objectApiName,
      change: 'emptied' as const,
      recordsThen: then.get(objectApiName) ?? 0,
      recordsNow: 0,
      read: true,
    })),
    ...filled.map((objectApiName) => {
      const node = counted.get(objectApiName);
      return {
        objectApiName,
        change: 'filled' as const,
        recordsThen: 0,
        ...(node && node.recordCountUnknown !== true ? { recordsNow: node.recordCount } : {}),
        read: false,
      };
    }),
  ];
  return { plan, since };
}
