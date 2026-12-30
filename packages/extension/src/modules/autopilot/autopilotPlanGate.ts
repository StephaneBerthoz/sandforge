/**
 * What the panel's review says of a plan against its target before Run, and
 * what the audit trail keeps of a fit.
 *
 * A plan of 64.5 MB for a sandbox with 22 MB left said nothing of it until
 * Run, and its refusal then carried no figure. The review reads `/limits`
 * once as the plan is made and says what a run would come to.
 *
 * Kept apart from `autopilotFit.ts`, which loads the scanner: the bridge reads
 * this on the activation path.
 */

import type {
  AuditFit,
  AutopilotFitReport,
  AutopilotPlanSourceRequests,
  AutopilotPlanWriteGate,
  ExecutionPlan,
} from '@sandforge/shared';
import type { ApiBudgetCheck, StorageCheck, WritePlan } from '../forge/ForgeRunGate.js';

/** The source a plan reads, as its review says it: see {@link planWriteGateOf}. */
export interface PlanSourceReads {
  /** The source, as the run's question names it. */
  org: string;
  /** The plan's reads against what it has left today (`autopilotSourceApiCheck`). */
  check: ApiBudgetCheck;
  /** What the scan and the fit of the plan read of it; absent when none was counted. */
  readBefore?: { scan?: number; fit?: number };
}

/** The source's part of a plan's write gate: its figures, or why it gave none. */
function sourceOf({ org, check, readBefore }: PlanSourceReads): AutopilotPlanSourceRequests {
  return {
    org,
    estimate: check.estimate,
    verdict: check.verdict,
    ...(check.verdict === 'unread'
      ? { unread: check.unread }
      : { remaining: check.remaining, max: check.max }),
    ...(readBefore ? { readBefore: { ...readBefore } } : {}),
  };
}

/**
 * A plan against the target's storage and its API requests, as the run's gate
 * would judge them from the same `/limits`; and its reads of its source
 * against what the source has left, beside what the scan and the fit read of
 * it. Review said nothing of the source, which the run reads every record of
 * and is often a production org.
 *
 * @param plan - The records it writes (`autopilotWritePlan`).
 * @param check - Its storage against what the target has left.
 * @param api - Its requests against what the target has left of the day's.
 * @param source - Its reads of the source; absent when they were not read.
 */
export function planWriteGateOf(
  plan: Pick<WritePlan, 'totalRows'>,
  check: StorageCheck,
  api: ApiBudgetCheck,
  source?: PlanSourceReads,
): AutopilotPlanWriteGate {
  return {
    records: plan.totalRows,
    estimateMB: check.estimateMB,
    verdict: check.verdict,
    ...(check.verdict === 'unread'
      ? { unread: check.unread }
      : { remainingMB: check.remainingMB, maxMB: check.maxMB }),
    ...(api.verdict === 'unread'
      ? {}
      : {
          apiRequests: {
            estimate: api.estimate,
            remaining: api.remaining,
            max: api.max,
            verdict: api.verdict,
          },
        }),
    ...(source ? { source: sourceOf(source) } : {}),
  };
}

/**
 * The API requests a run of the plan is expected to take of its two orgs: what
 * the gate weighs against each, which counts the reads its plan alone does
 * not, or the plan's own count when an org did not say what it has left. The
 * run counts the same as it goes, under the same name on the page.
 */
export function expectedRequestsOf(
  plan: Pick<ExecutionPlan, 'estimatedApiCalls'>,
  gate: AutopilotPlanWriteGate | undefined,
): number {
  const { apiRequests, source } = gate ?? {};
  return Math.max(plan.estimatedApiCalls, (apiRequests?.estimate ?? 0) + (source?.estimate ?? 0));
}

/**
 * What the audit trail keeps of the fit a run's plan came from: the share or
 * that it was capped, the bound asked, the records the fitted run set out to
 * write and those the plan it was fitted from held. Counts, never ids.
 *
 * @param kept - The records of the fitted plan.
 * @param inSource - The records of the plan it was fitted from.
 */
export function autopilotAuditFitOf(
  report: Pick<AutopilotFitReport, 'mode' | 'share'>,
  kept: number,
  inSource: number,
): AuditFit {
  const { mode, share } = report;
  const capped = mode.all !== undefined || Object.keys(mode.caps ?? {}).length > 0;
  return {
    module: 'autopilot',
    ...(share !== undefined ? { share } : {}),
    ...(capped ? { capped: true as const } : {}),
    ...(mode.withinMB !== undefined ? { withinMB: mode.withinMB } : {}),
    kept,
    inSource,
  };
}
