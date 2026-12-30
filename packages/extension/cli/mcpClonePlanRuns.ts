/**
 * What the MCP server says of a run of a plan of `clone_org` once the plan
 * cannot simply be written: a run its script refused, and a plan a run of it
 * already wrote. Each names the calls that go on from there, and only calls
 * that answer.
 */

import type { ClonePlanReceipt, ClonePlanRun } from './mcpClonePlans.js';

/** The call that takes a clone back, by its journal, ending on what it would delete. */
export function takeBackWords(target: string, journal: string, what = 'it'): string {
  return (
    `run_remove with module "forge", org "${target}" and run "${journal}" deletes what ${what} ` +
    'wrote: preview: true first says what it would delete.'
  );
}

/** The call that takes up the run of a plan stopped part way. */
function resumeCall(receipt: ClonePlanReceipt): string {
  return `clone_org with plan "${receipt.id}", resume: true and confirm "${receipt.target}"`;
}

/**
 * The refusals of a run of a plan that only a new plan answers: its copy
 * changed or gone, an alias that names another org since, a source that grew
 * past its count, a target with less room or more automation than it was
 * planned with. Its receipt is marked
 * dead, and `clone_org` refuses it after.
 */
const PLAN_NO_LONGER_HOLDS: ReadonlySet<string> = new Set([
  'SAMPLE_PLAN_MISMATCH',
  'SAMPLE_PLAN_GONE',
  'ORG_MOVED',
  'MAX_TOTAL_EXCEEDED',
  'STORAGE_EXCEEDED',
  'AUTOMATION_NOT_ACCEPTED',
]);

/** Of those, the ones a person can put right in the target, and what a resume then waits for. */
const PUT_RIGHT_IN_THE_TARGET: Readonly<Record<string, (target: string) => string>> = {
  STORAGE_EXCEEDED: (target) => `Or, once ${target} has the room named above, `,
  AUTOMATION_NOT_ACCEPTED: (target) =>
    `Or, once the automation named above no longer runs in ${target}, `,
};

/** The refusal of a run of a plan, as its script answered it. */
export interface RefusedRun {
  code: string;
  /** From when a resume may go again, when the refusal says so. */
  retryAt?: string;
}

/**
 * What follows a run of `receipt` its script refused: the calls that go on
 * from there, and whether the plan is dead. `journal` is that of a run taken
 * up by `resume`: an earlier part of the plan is in the target, and stays
 * there. Sent to plan again as after a first run refused, with no word of
 * that part, an agent had the whole of it written a second time.
 */
export function refusedRunWords(
  receipt: ClonePlanReceipt,
  journal: string | undefined,
  refusal: RefusedRun,
): { words: string[]; dead: boolean } {
  const { code, retryAt } = refusal;
  if (PLAN_NO_LONGER_HOLDS.has(code)) {
    const planAgain =
      'clone_org_plan again with the same parameters says what a clone would write now; show ' +
      'the person its question, then clone_org with its plan.';
    if (journal === undefined) {
      return {
        dead: true,
        words: [
          `The plan no longer holds (${code}): what it was drawn or counted from changed since. ` +
            `${planAgain} Nothing was written.`,
        ],
      };
    }
    const putRight = PUT_RIGHT_IN_THE_TARGET[code]?.(receipt.target);
    return {
      dead: false,
      words: [
        `The run was not taken up (${code}), and this call wrote nothing. The part of plan ` +
          `"${receipt.id}" written before is still in ${receipt.target}: its journal is ${journal}.`,
        `${takeBackWords(receipt.target, journal, 'that part')} Then ${planAgain} Written with ` +
          `that part still there, the new plan would put its records in ${receipt.target} twice.`,
        ...(putRight !== undefined
          ? [`${putRight}${resumeCall(receipt)} takes the run up, writing nothing twice.`]
          : []),
      ],
    };
  }
  if (code === 'API_BUDGET_EXCEEDED') {
    return {
      dead: false,
      words: [
        journal === undefined
          ? `Plan "${receipt.id}" still holds until ${receipt.expiresAt}: clone_org with it again ` +
            'once the org has the requests it takes, within its day, or clone_org_plan again. ' +
            'Nothing was written.'
          : `${resumeCall(receipt)} again once the org has the requests it takes: the part ` +
            `written before is still in ${receipt.target}, and this call wrote nothing. ` +
            takeBackWords(receipt.target, journal, 'that part'),
      ],
    };
  }
  if (code === 'RESUME_UNCERTAIN') {
    return {
      dead: false,
      words: [
        retryAt !== undefined
          ? `${resumeCall(receipt)} again from ${retryAt}, once the calls the run left under way ` +
            'have ended. Nothing was written.'
          : `${journal !== undefined ? takeBackWords(receipt.target, journal) : 'run_remove deletes what it wrote'} ` +
            'Nothing was written.',
      ],
    };
  }
  return { dead: false, words: [] };
}

/** A plan a run of it wrote, as `clone_org` finds it again. */
export interface PlanWritten {
  receipt: ClonePlanReceipt;
  /** The last run of it. */
  run: ClonePlanRun;
  journal?: string;
  /** Whether this server still runs it. */
  under: boolean;
  /**
   * Whether `run_status` has something to say of the run: held by this
   * server, or handed back by one before it. A run that ended within its
   * call left no handle, and `run_status` answered that it knows no such run.
   */
  followed: boolean;
}

/** The refusal of a plan already written, or of its resume with no journal to take up. */
export function planWrittenRefusal(
  written: PlanWritten,
  resume: boolean,
  exitWords: (code: number) => string,
): { code: 'PLAN_USED' | 'NOTHING_TO_RESUME'; message: string } | undefined {
  const { receipt, run, journal, under, followed } = written;
  const { id, target } = receipt;
  const nothing = 'Refused: nothing was read or written.';
  // Its call gave its answer: how it ended is said here, from the receipt.
  const ended =
    under || followed
      ? ''
      : run.ended !== undefined
        ? `, which ended on ${run.ended.code} (${exitWords(run.ended.code)})`
        : ', whose end no server saw';
  const removal =
    journal !== undefined
      ? `run_remove with module "forge", org "${target}" and run "${journal}" (preview: true ` +
        'first) deletes what it wrote'
      : followed
        ? `run_status with run "${run.run}" says what is known of it`
        : `runs_left with org "${target}" says what the runs of this machine left there`;
  if (!resume || under) {
    return {
      code: 'PLAN_USED',
      message:
        `clone_org: plan "${id}" ${under ? 'is being written by' : 'was written by'} run ` +
        `"${run.run}"${ended}` +
        `${journal !== undefined ? `, ${ended !== '' ? 'and ' : ''}whose journal is ${journal}` : ''}: ` +
        'a plan is written once. ' +
        (under
          ? `run_status with run "${run.run}" follows it, and run_stop stops it; `
          : followed
            ? `run_status with run "${run.run}" says how it ended; `
            : '') +
        `${resumeCall(receipt)} takes up a run of it that stopped part way; ${removal}. ${nothing}`,
    };
  }
  if (journal === undefined) {
    return {
      code: 'NOTHING_TO_RESUME',
      message:
        `clone_org: run "${run.run}" of plan "${id}" named no journal, so nothing says what it ` +
        `wrote and no resume takes it up. ${removal}. ${nothing}`,
    };
  }
  return undefined;
}
