/**
 * What a clone's dry run ends on (`dryRunVerdict.ts`): the records it would
 * insert, as its simulation counted them — as its write gate did, of one that
 * stops there —, and the line of the real run — the dry run's, with the plan
 * of ids a sample's dry run drew, so that the run writes the records the dry
 * run counted, and without the summary the dry run wrote, which a run refuses
 * to write over.
 *
 * In a module of its own so that the clone only calls it.
 */

import { existsSync } from 'node:fs';
import { realRunWords, type DryRunVerdict } from '../dryRunVerdict.js';
import type { RunRefusal } from '../runRefused.js';

/** The flag whose file a clone refuses to write over, which its dry run writes. */
const SUMMARY = '--summary';

/** What a clone's dry run ends on is said from. */
export interface CloneDryRun {
  target: string;
  /** The dry run's line after the program and the script. */
  words: readonly string[];
  /** What its write gate counted, per object, some of it at most; absent when no row reached it. */
  plan?: { objects: ReadonlyArray<{ objectApiName: string; rows: number }> };
  /** What its simulation counted past that gate, per object: absent when it stopped there. */
  simulated?: ReadonlyArray<{ objectApiName: string; rows: number }>;
  /** The rows it could not plan, which a real run would fail on. */
  failed?: number;
  refusals: readonly RunRefusal[];
  /** Of a sample of the whole org, the plan of ids it drew and where it is kept. */
  samplePlan?: { path: string; drawnBy: 'run' | 'dryRun' };
  /** Whether a file is there: the file system, by default. */
  exists?: (path: string) => boolean;
}

/** The verdict of a clone's dry run. */
export function cloneDryRunVerdict(run: CloneDryRun): DryRunVerdict {
  const exists = run.exists ?? existsSync;
  const at = run.words.indexOf(SUMMARY);
  const wroteSummary = at >= 0 && run.words[at + 1] !== undefined && exists(run.words[at + 1]);
  // A sample drawn again by the run would not be the one the dry run counted.
  const fitPlan =
    run.samplePlan?.drawnBy === 'dryRun' && !run.words.includes('--fit-plan')
      ? ['--fit-plan', run.samplePlan.path]
      : [];
  return {
    target: run.target,
    writes: {
      verb: 'write',
      objects: (run.simulated ?? run.plan?.objects ?? []).map(({ objectApiName, rows }) => ({
        objectApiName,
        count: rows,
      })),
      ...(run.failed !== undefined ? { failed: run.failed } : {}),
    },
    refusals: run.refusals,
    realRun: {
      tool: 'clone',
      words: realRunWords(run.words, {
        dropValues: wroteSummary ? [SUMMARY] : [],
        add: fitPlan,
      }),
    },
    ...(wroteSummary
      ? {
          notes: [
            `  ${SUMMARY} left out: this dry run wrote its file, which a run does not write over. ` +
              "Give another to keep the run's.",
          ],
        }
      : {}),
  };
}
