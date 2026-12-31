import type { FC } from 'react';
import { withEnglish } from '../../i18n/englishNamespaces';
import { PartBoundary } from '../../components/ui/PartBoundary';
import type { SyncRunRemovalProps } from './SyncRunRemoval';
import type { SyncRunVerifyProps } from './SyncRunVerify';
import { PartSuspense } from '../../components/ui/PartSuspense';
import { lazyPart } from '../../utils/loadOnce';

/*
 * What a Sync run created and wrote over, with its removal, the runs that
 * never ended and the sessions of the Real-Time tab: drawn once a run has
 * ended, under History, or under Real-Time, each a chunk of its own fetched
 * with its English (`runRemoval`, and `orgAutomation` for the sweep's
 * listing) the first time it is drawn. Parsed with the page, they and their
 * words took Sync past the 900 kB a page may parse before it paints.
 */

const LoadedRunRemoval = lazyPart(() =>
  withEnglish(
    () => import('./SyncRunRemoval'),
    ['common-rowNote', 'maskingsAhead', 'orgAutomation', 'removalReasons', 'runRemoval'],
  )().then((module) => ({
    default: module.SyncRunRemoval,
  })),
);

// The verification of what a run wrote, with Forge's words for what its
// records come to (`forgeRun`), which it shows as Forge shows them.
const LoadedRunVerify = lazyPart(() =>
  withEnglish(
    () => import('./SyncRunVerify'),
    [
      'dataops',
      'dataops-acts',
      'dataops-people',
      'forge',
      'forgeRun',
      'maskingVerify',
      'syncVerify',
    ],
  )().then((module) => ({
    default: module.SyncRunVerify,
  })),
);

const LoadedUnfinishedRuns = lazyPart(() =>
  withEnglish(
    () => import('./SyncUnfinishedRuns'),
    ['common-rowNote', 'maskingsAhead', 'orgAutomation', 'removalReasons', 'runRemoval'],
  )().then((module) => ({
    default: module.SyncUnfinishedRuns,
  })),
);

const LoadedSessionRuns = lazyPart(() =>
  withEnglish(
    () => import('./RealtimeSessionRuns'),
    ['common-rowNote', 'maskingsAhead', 'orgAutomation', 'removalReasons', 'runRemoval'],
  )().then((module) => ({
    default: module.RealtimeSessionRuns,
  })),
);

/** A run's removal card: what it created and wrote over, and how to take it back. */
export const SyncRunRemoval: FC<SyncRunRemovalProps> = (props) => (
  <PartBoundary>
    <PartSuspense fallback={null}>
      <LoadedRunRemoval {...props} />
    </PartSuspense>
  </PartBoundary>
);

/** The verification of what a run wrote: its button, and the verdict once asked. */
export const SyncRunVerify: FC<SyncRunVerifyProps> = (props) => (
  <PartBoundary>
    <PartSuspense fallback={null}>
      <LoadedRunVerify {...props} />
    </PartSuspense>
  </PartBoundary>
);

/** The runs that never ended, with what each created. */
export const SyncUnfinishedRuns: FC = () => (
  <PartBoundary>
    <PartSuspense fallback={null}>
      <LoadedUnfinishedRuns />
    </PartSuspense>
  </PartBoundary>
);

/** The sessions of the Real-Time tab that wrote, with what each wrote and its removal. */
export const RealtimeSessionRuns: FC = () => (
  <PartBoundary>
    <PartSuspense fallback={null}>
      <LoadedSessionRuns />
    </PartSuspense>
  </PartBoundary>
);
