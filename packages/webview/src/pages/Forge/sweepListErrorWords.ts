import type { ForgeRunWriting } from '@sandforge/shared';
import type { TFunction } from 'i18next';

import { formatStoredDate } from '../../utils/formatters';

/** The words of a run at work, or of its removal, by where it was started. */
const WRITING_KEYS = {
  commandLine: {
    run: 'runRemoval.sweep.listRefused.writingCommandLine',
    removal: 'runRemoval.sweep.listRefused.removingCommandLine',
  },
  editor: {
    run: 'runRemoval.sweep.listRefused.writingEditor',
    removal: 'runRemoval.sweep.listRefused.removingEditor',
  },
} as const;

/** Which run still writes what the sweep would be read after, and how to go on. */
function writingWords(t: TFunction, writing: ForgeRunWriting): string {
  switch (writing.by) {
    case 'thisWindow':
      return t('runRemoval.sweep.listRefused.writingHere');
    case 'unread':
      return t('runRemoval.sweep.listRefused.lockUnread', {
        folder: writing.folder,
        said: writing.said,
      });
    default: {
      const { pid, host, lockFile } = writing;
      const said = t(WRITING_KEYS[writing.by][writing.removes ? 'removal' : 'run'], {
        since: formatStoredDate(writing.since, 'yyyy-MM-dd HH:mm') ?? t('common.dateUnknown'),
        // Ids, not counts: a process is never written 12,345.
        pid: String(pid),
        host,
      });
      return lockFile === undefined
        ? said
        : `${said} ${t('runRemoval.sweep.listRefused.lockLeft', { host, file: lockFile })}`;
    }
  }
}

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
    case 'RUN_WRITING': {
      const writing = errorPayload?.writing as ForgeRunWriting | undefined;
      return writing ? writingWords(t, writing) : error;
    }
    default:
      return error;
  }
}
