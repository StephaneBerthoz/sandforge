import { lazy, Suspense, type FC } from 'react';
import { withEnglish } from '../../i18n/englishNamespaces';
import { PartBoundary } from './PartBoundary';
import type { ReportRunLinkProps, ReviewOnceLineProps } from './RunReport';

/*
 * The report of a run and the review asked once, each fetched with its words
 * the first time a page draws it: after a run, never on a page's first paint.
 * The error banner that offers the report is on the first paint of most
 * pages, which are held to a budget of what they parse before they paint.
 */

const LoadedReportRunLink = lazy(() =>
  withEnglish(() => import('./RunReport'), ['report'])().then((module) => ({
    default: module.ReportRunLink,
  })),
);

const LoadedReviewOnceLine = lazy(() =>
  withEnglish(() => import('./RunReport'), ['report'])().then((module) => ({
    default: module.ReviewOnceLine,
  })),
);

/** "Report this run": the bug form, filled with what the run's report may say. */
export const ReportRunLink: FC<ReportRunLinkProps> = (props) => (
  <PartBoundary>
    <Suspense fallback={null}>
      <LoadedReportRunLink {...props} />
    </Suspense>
  </PartBoundary>
);

/** "Worked on your org?", once on the machine. */
export const ReviewOnceLine: FC<ReviewOnceLineProps> = (props) => (
  <PartBoundary>
    <Suspense fallback={null}>
      <LoadedReviewOnceLine {...props} />
    </Suspense>
  </PartBoundary>
);
