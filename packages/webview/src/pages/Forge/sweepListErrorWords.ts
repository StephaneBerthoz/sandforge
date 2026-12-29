import type { TFunction } from 'i18next';

import { runWritingWords } from '../../utils/runWritingWords';

/** What a read of a sweep's list ended on, as `useBridgeMutation` holds it. */
export interface SweepListError {
  error: string;
  errorCode: string | null;
  errorPayload?: Record<string, unknown> | null;
}

/**
 * Why what a sweep would take could not be listed, in the page's language, of
 * a clone, a Sync run or a seed: SandForge's own reasons come by their code.
 * What the org answered has none here, and is shown as it came.
 */
export function sweepListErrorWords(
  t: TFunction,
  { error, errorCode, errorPayload }: SweepListError,
): string {
  switch (errorCode) {
    case 'NOT_KEPT':
      return t('runRemoval.sync.notKept');
    case 'ORG_GONE':
      return t('runRemoval.sync.refusedOrgGone');
    case 'RUN_NOT_IN_HISTORY':
      return t('runRemoval.sweep.listRefused.notInHistory');
    case 'NOT_RECORDED':
      return `${t('errors.notRecorded.explanation')} ${t('errors.journalGone.action')}`;
    case 'JOURNAL_GONE':
      return `${t('errors.journalGone.explanation')} ${t('errors.journalGone.action')}`;
    case 'TIMEOUT':
      return t('runRemoval.sweep.listRefused.timedOut');
    case 'RUN_WRITING':
      return runWritingWords(errorPayload?.writing, t) ?? error;
    default:
      return error;
  }
}
