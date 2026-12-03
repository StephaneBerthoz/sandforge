import type { OrgHealthStatus } from '@sandforge/shared';

/** A single health signal contributing to overall org health */
export interface HealthSignal {
  name: string;
  /**
   * `unknown` when the signal could not be read. It used to answer `ok` with
   * a full score, so an org the monitor could not read at all came out
   * "healthy, 100".
   */
  status: 'ok' | 'warning' | 'critical' | 'unknown';
  score: number;
  message: string;
  /** Rows the signal counted (failed jobs, error logs); absent when it read none. */
  count?: number;
  /** The share of a limit in use (API requests, data storage), in percent; absent when none was read. */
  percent?: number;
  /**
   * The rows `count` was taken from, when the read that counted them stopped
   * at a bound: failed jobs are counted among the most recent jobs only.
   */
  outOf?: number;
}

/** Function that produces a health signal for an org */
export type HealthSignalProvider = (orgId: string) => Promise<HealthSignal>;

/** Score thresholds for health status classification */
const HEALTHY_THRESHOLD = 80;
const DEGRADED_THRESHOLD = 50;

/** Where a signal's warning band starts and ends, and where its score reaches 0. */
export interface ScoreBands {
  /** Up to this value the signal is OK and scores 100. */
  okUpTo: number;
  /** Above this value the signal is critical and scores under 50. */
  criticalAbove: number;
  /** From this value on, the signal scores 0. */
  zeroAt: number;
}

/**
 * A signal's score, drawn from the same bands as its status: 100 while it is
 * OK, 100 down to 50 through its warning band, under 50 once critical. A score
 * of 100 minus the percent used gave an org at 55% of its API requests and 40%
 * of its storage, no failed job and no error, "Degraded 76" while its four
 * badges said OK.
 */
export function bandedScore(value: number, bands: ScoreBands): number {
  const { okUpTo, criticalAbove, zeroAt } = bands;
  if (value <= okUpTo) return 100;
  if (value <= criticalAbove) {
    return Math.round(100 - (50 * (value - okUpTo)) / (criticalAbove - okUpTo));
  }
  return Math.max(0, Math.round(50 - (50 * (value - criticalAbove)) / (zeroAt - criticalAbove)));
}

const STATUS_RANK = { healthy: 0, degraded: 1, critical: 2 } as const;

/**
 * Computes overall org health by aggregating multiple health signal providers.
 * Each provider contributes a score (0-100) and status, which are combined
 * into a weighted average for the final health assessment.
 */
export class HealthCheck {
  private readonly providers: HealthSignalProvider[];

  constructor(providers: HealthSignalProvider[]) {
    this.providers = providers;
  }

  /** Aggregate all health signals into an OrgHealthStatus */
  async computeHealth(orgId: string): Promise<OrgHealthStatus> {
    const signals = await Promise.all(this.providers.map((provider) => provider(orgId)));

    const score = HealthCheck.computeScore(signals);
    // Never better than its worst signal: an average can carry one critical
    // signal past the healthy line, which its own badge does not hide.
    const overall = score === null ? 'unknown' : HealthCheck.overallOf(score, signals);

    const apiSignal = signals.find((s) => s.name === 'apiLimits');
    const storageSignal = signals.find((s) => s.name === 'storage');
    const jobsSignal = signals.find((s) => s.name === 'activeJobs');
    const errorsSignal = signals.find((s) => s.name === 'recentErrors');

    return {
      orgId,
      overall,
      score,
      apiLimitsStatus: apiSignal?.status ?? 'unknown',
      storageStatus: storageSignal?.status ?? 'unknown',
      // The counts the signals read, not the points they cost: the panel
      // labels them as jobs and logs, and showed a score gap instead. None
      // read is not zero found.
      failedJobs: jobsSignal?.status === 'unknown' ? null : (jobsSignal?.count ?? null),
      // The window the count holds for: without it, "3 failed" read as the
      // org's total over any period.
      failedJobsOutOf: jobsSignal?.status === 'unknown' ? null : (jobsSignal?.outOf ?? null),
      recentErrorLogs: errorsSignal?.status === 'unknown' ? null : (errorsSignal?.count ?? null),
      lastChecked: new Date().toISOString(),
    };
  }

  /**
   * Average score (0-100) of the signals that were read, or `null` when none
   * was: a signal that could not be read says nothing about the org.
   */
  static computeScore(signals: HealthSignal[]): number | null {
    const read = signals.filter((s) => s.status !== 'unknown');
    if (read.length === 0) {
      return null;
    }
    const total = read.reduce((sum, s) => sum + s.score, 0);
    return Math.round(total / read.length);
  }

  /** The worse of the score's status and of the worst signal read. */
  static overallOf(score: number, signals: HealthSignal[]): 'healthy' | 'degraded' | 'critical' {
    const fromScore = HealthCheck.statusFromScore(score);
    const read = signals.filter((s) => s.status !== 'unknown');
    const fromSignals = read.some((s) => s.status === 'critical')
      ? 'critical'
      : read.some((s) => s.status === 'warning')
        ? 'degraded'
        : 'healthy';
    return STATUS_RANK[fromSignals] > STATUS_RANK[fromScore] ? fromSignals : fromScore;
  }

  /** Map a numeric score to a health status label */
  static statusFromScore(score: number): 'healthy' | 'degraded' | 'critical' {
    if (score >= HEALTHY_THRESHOLD) {
      return 'healthy';
    }
    if (score >= DEGRADED_THRESHOLD) {
      return 'degraded';
    }
    return 'critical';
  }
}
