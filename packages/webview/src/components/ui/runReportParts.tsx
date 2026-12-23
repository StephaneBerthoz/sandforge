import type { FC } from 'react';
import { withEnglish } from '../../i18n/englishNamespaces';
import { PartBoundary } from './PartBoundary';
import type { ConnectionHelpProps, ReportRunLinkProps, ReviewOnceLineProps } from './RunReport';
import { PartSuspense } from './PartSuspense';
import { lazyPart } from '../../utils/loadOnce';

/*
 * The report of a run and the review asked once, each fetched with its words
 * the first time a page draws it: after a run, never on a page's first paint.
 * The error banner that offers the report is on the first paint of most
 * pages, which are held to a budget of what they parse before they paint.
 */

const LoadedReportRunLink = lazyPart(() =>
  withEnglish(() => import('./RunReport'), ['report'])().then((module) => ({
    default: module.ReportRunLink,
  })),
);

const LoadedConnectionHelp = lazyPart(() =>
  withEnglish(() => import('./RunReport'), ['report'])().then((module) => ({
    default: module.ConnectionHelp,
  })),
);

const LoadedReviewOnceLine = lazyPart(() =>
  withEnglish(() => import('./RunReport'), ['report'])().then((module) => ({
    default: module.ReviewOnceLine,
  })),
);

/** "Report this run": the bug form, filled with what the run's report may say. */
export const ReportRunLink: FC<ReportRunLinkProps> = (props) => (
  <PartBoundary>
    <PartSuspense fallback={null}>
      <LoadedReportRunLink {...props} />
    </PartSuspense>
  </PartBoundary>
);

/** Under a connection that failed: what to check, and the bug form with the questions that find the cause. */
export const ConnectionHelp: FC<ConnectionHelpProps> = (props) => (
  <PartBoundary>
    <PartSuspense fallback={null}>
      <LoadedConnectionHelp {...props} />
    </PartSuspense>
  </PartBoundary>
);

/** "Did it do what you expected?", once on the machine. */
export const ReviewOnceLine: FC<ReviewOnceLineProps> = (props) => (
  <PartBoundary>
    <PartSuspense fallback={null}>
      <LoadedReviewOnceLine {...props} />
    </PartSuspense>
  </PartBoundary>
);
