import type {
  DataOpsRollbackResponse,
  RestoreEndedShort,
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
  /** What the page has nowhere else, each a sentence or empty. */
  rest: readonly string[];
}

/**
 * What the notification of a restore says, for the panel to say it in the
 * interface language: it showed the sentence of the log, the org's refusal at
 * the end of it.
 */
export function restoreEndedOf(
  org: string,
  totals: RestoreTotals,
  { cancelled, errors, shortfall, leftRecords, maskingCounts, rest }: RestoreEnding,
): RestoreEndedShort {
  const [refusal] = errors;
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
    rest: rest.filter((said) => said !== '').map(asSentence),
  };
}

/** What the log joins with semicolons, as a sentence of its own. */
function asSentence(said: string): string {
  const text = said.charAt(0).toUpperCase() + said.slice(1);
  return /[.!?]$/u.test(text) ? text : `${text}.`;
}
