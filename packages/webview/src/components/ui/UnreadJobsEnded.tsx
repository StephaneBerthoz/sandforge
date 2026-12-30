import React from 'react';
import { useTranslation } from 'react-i18next';
import { actStarted } from '../../hooks/useOutcomeFocus';
import { Button } from './Button';

/** What the page goes on with once the person has said the jobs ended. */
export type UnreadJobsAct = 'read' | 'rewind' | 'undo' | 'restore' | 'removal';

const ACT_KEYS: Readonly<Record<UnreadJobsAct, string>> = {
  read: 'errors.unreadJobs.ended.read',
  rewind: 'errors.unreadJobs.ended.rewind',
  undo: 'errors.unreadJobs.ended.undo',
  restore: 'errors.unreadJobs.ended.restore',
  removal: 'errors.unreadJobs.ended.removal',
};

/** Props for {@link UnreadJobsEnded}. */
export interface UnreadJobsEndedProps {
  /**
   * The jobs a refusal, or a removal's answer, waits for that the org cannot
   * be asked about (`unreadJobs`), as the host sent them.
   */
  jobs: unknown;
  /** The org, as the page names it. */
  orgName: string;
  act: UnreadJobsAct;
  /** Of a removal that takes the run's other records alone, what it does of the job's, as its page says it. */
  left?: string;
  /** Ask again, naming the jobs as ended (`acceptUnreadJobs`). */
  onEnded: (jobs: string[]) => void;
}

/**
 * Under a rewind, an undo, a restore or a removal that waits for the Bulk API
 * jobs a run left without an answer, those the org would not let be read: where to
 * look them up in its Setup, and the button that says they have ended. Such a
 * refusal held for the seven days the org keeps a job, with nothing to do
 * about it. Nothing for a refusal that names none: what it waits for ends by
 * itself, and its message says when.
 */
export const UnreadJobsEnded: React.FC<UnreadJobsEndedProps> = ({
  jobs,
  orgName,
  act,
  left,
  onEnded,
}) => {
  const { t } = useTranslation();
  const ids = Array.isArray(jobs)
    ? jobs.filter((job): job is string => typeof job === 'string')
    : [];
  if (ids.length === 0) return null;
  return (
    <div
      className="flex flex-col items-start gap-2 text-xs text-text-primary"
      data-testid="unread-jobs"
    >
      <p className="wrap-break-word">
        {t('errors.unreadJobs.lookUp', { count: ids.length, org: orgName, jobs: ids.join(', ') })}
      </p>
      {left && (
        <p className="wrap-break-word" data-testid="unread-jobs-left">
          {left}
        </p>
      )}
      <Button
        variant="secondary"
        size="sm"
        onClick={() => {
          actStarted();
          onEnded(ids);
        }}
        data-testid="unread-jobs-ended"
      >
        {t(ACT_KEYS[act])}
      </Button>
    </div>
  );
};
