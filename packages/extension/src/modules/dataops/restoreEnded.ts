import type { DataOpsRollbackResponse, RestoreEndedShort } from '@sandforge/shared';

/** The counts of a restore, as its answer carries them. */
type RestoreTotals = Required<
  Pick<
    DataOpsRollbackResponse['payload'],
    'totalRestored' | 'totalBroughtBack' | 'totalFailed' | 'totalUnchanged'
  >
>;

/**
 * What the notification of a restore says, for the panel to say it in the
 * interface language: it showed the sentence of the log, the org's refusal at
 * the end of it.
 *
 * @param errors - The first refusals, in the org's words.
 * @param rest - What the page has nowhere else, each a sentence or empty.
 * @param maskingCounts - Whether the masking the backup is of still counts.
 */
export function restoreEndedOf(
  org: string,
  totals: RestoreTotals,
  cancelled: boolean,
  errors: ReadonlyArray<{ objectApiName: string; message: string }>,
  rest: readonly string[],
  maskingCounts = false,
): RestoreEndedShort {
  const [refusal] = errors;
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
    ...(maskingCounts ? { maskingCounts: true as const } : {}),
    rest: rest.filter((said) => said !== '').map(asSentence),
  };
}

/** What the log joins with semicolons, as a sentence of its own. */
function asSentence(said: string): string {
  const text = said.charAt(0).toUpperCase() + said.slice(1);
  return /[.!?]$/u.test(text) ? text : `${text}.`;
}
