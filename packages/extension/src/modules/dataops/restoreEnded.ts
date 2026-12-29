import type {
  DataOpsRollbackResponse,
  RestoreEndedShort,
  RestoreLeftMasked,
  RestoreShortObject,
} from '@sandforge/shared';

/** The counts of a restore, as its answer carries them. */
type RestoreTotals = Required<
  Pick<
    DataOpsRollbackResponse['payload'],
    'totalRestored' | 'totalBroughtBack' | 'totalFailed' | 'totalUnchanged'
  >
>;

/** What a restore came to beside its counts. */
export interface RestoreEnding {
  /** Whether a Stop ended it before every batch was written. */
  cancelled: boolean;
  /** The first refusals, in the org's words. */
  errors: ReadonlyArray<{ objectApiName: string; message: string }>;
  /** The objects its backup held only part of. */
  shortfall: readonly RestoreShortObject[];
  /** Whether its page lists records changed since, set again by the org, or not read back. */
  leftRecords: boolean;
  /** Whether the masking the backup is of still counts. */
  maskingCounts: boolean;
  /** What it put back that stays masked until other slices follow. */
  leftMasked?: RestoreLeftMasked;
  /** Of each object, the records it took for what an update of the Sync run wrote late. */
  landedLate: NonNullable<RestoreEndedShort['landedLate']>;
  /** What else it says, by the codes of the notifications that say it alone; none for nothing. */
  notices: ReadonlyArray<{ code?: string; params?: Record<string, string | number> }>;
}

/**
 * What the notification of a restore says, for the panel to say it in the
 * interface language: it showed the sentence of the log, the org's refusal at
 * the end of it.
 */
export function restoreEndedOf(
  org: string,
  totals: RestoreTotals,
  ending: RestoreEnding,
): RestoreEndedShort {
  const { cancelled, errors, shortfall, leftRecords, maskingCounts, leftMasked, landedLate } =
    ending;
  const [refusal] = errors;
  const notices = ending.notices.flatMap(({ code, params = {} }) =>
    code === undefined ? [] : [{ code, params }],
  );
  const listed = totals.totalFailed > 0 || shortfall.length > 0 || leftRecords || maskingCounts;
  return {
    org,
    ...(cancelled ? { cancelled: true as const } : {}),
    written: totals.totalRestored,
    broughtBack: totals.totalBroughtBack,
    unchanged: totals.totalUnchanged,
    failed: totals.totalFailed,
    ...(refusal
      ? { refusal: { objectApiName: refusal.objectApiName, said: refusal.message } }
      : {}),
    ...(shortfall.length > 0 ? { shortfall: [...shortfall] } : {}),
    ...(maskingCounts ? { maskingCounts: true as const } : {}),
    ...(listed ? { listed: true as const } : {}),
    ...(leftMasked ? { leftMasked } : {}),
    ...(landedLate.length > 0 ? { landedLate } : {}),
    ...(notices.length > 0 ? { notices } : {}),
  };
}
