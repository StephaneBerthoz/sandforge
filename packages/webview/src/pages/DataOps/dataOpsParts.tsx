import type { FC } from 'react';
import { withEnglish } from '../../i18n/englishNamespaces';
import { PartBoundary } from '../../components/ui/PartBoundary';
import type { CompliancePanelProps } from './CompliancePanel';
import type { CleanupPanelProps } from './CleanupPanel';
import type { AnonymizePanelProps } from './AnonymizePanel';
import type { BackupPanelProps } from './BackupPanel';
import type { EmptyPanelProps } from './empty/EmptyPanel';
import type { MaskingVerifyProps } from './MaskingVerify';
import type { RefusedReasonsProps } from './RefusedReasons';
import { PartSuspense } from '../../components/ui/PartSuspense';
import { lazyPart } from '../../utils/loadOnce';

/*
 * The tabs of the DataOps page its first paint does not draw, each a chunk of
 * its own fetched the first time it is opened: Masking, the tab the page opens
 * on, is fetched once the page has painted, and Backups, Personal data,
 * Cleanup and Emptying once their tab is chosen. Each names the English it
 * says past the page's first screen, pieces of the page's own namespace among
 * them (i18n/englishPieces.ts). The page parsed 900 kB before it
 * painted while it held Personal data, Cleanup and Emptying, its budget to the
 * byte; 1,009 kB while it held Masking, past its budget of 1 MB once the
 * masking in slices came: the tab's 160 kB, zod's 97 of them, for the template
 * schema built beside the constants its editor reads; and 959.6 kB, of the 960
 * it may now, while it held Backups.
 */

// Why records of an object stayed is said in the words every removal has for it.
const LoadedCompliancePanel = lazyPart(() =>
  withEnglish(
    () => import('./CompliancePanel'),
    ['common-rowNote', 'dataops-acts', 'dataops-people', 'removalReasons', 'runResults'],
  )().then((module) => ({
    default: module.CompliancePanel,
  })),
);

const LoadedBackupPanel = lazyPart(() =>
  // What it says of a backup taken as a user without View All Data.
  withEnglish(() => import('./BackupPanel'), ['dataops-acts', 'readAs', 'runResults'])().then(
    (module) => ({
      default: module.BackupPanel,
    }),
  ),
);

const LoadedCleanupPanel = lazyPart(() =>
  withEnglish(
    () => import('./CleanupPanel'),
    [
      'common-rowNote',
      'dataops-acts',
      'dataops-cleanup',
      'dataops-people',
      'removalReasons',
      'runResults',
    ],
  )().then((module) => ({
    default: module.CleanupPanel,
  })),
);

// Emptying objects or the whole org: its own chunk and its own words, fetched
// once the Emptying tab is opened, as what the page paints first leaves out.
const LoadedEmptyPanel = lazyPart(() =>
  withEnglish(
    () => import('./empty/EmptyPanel'),
    [
      'checkpointNotes',
      'common-rowNote',
      'dataops-acts',
      'dataopsEmpty',
      'maskingsAhead',
      'monitor-liveOps',
      'removalReasons',
      'runResults',
    ],
  )().then((module) => ({
    default: module.EmptyPanel,
  })),
);

const LoadedAnonymizePanel = lazyPart(() =>
  withEnglish(
    () => import('./AnonymizePanel'),
    [
      // A masking's line and resource of sandforge.yaml, copied under its run.
      'adminCopy',
      'asCode',
      'dataops-acts',
      'dataops-masking',
      'dataops-people',
      // What it says of the copies of an event it leaves to Salesforce.
      'eventCopies',
      // What it says of the values the org did not take, and of its verification.
      'maskedValues',
      'maskingVerify',
      // The step it is at, in the words Live Operations has for it.
      'monitor-liveOps',
      'runResults',
    ],
  )().then((module) => ({
    default: module.AnonymizePanel,
  })),
);

// Why the org refused records of a restore: what the first paint draws none of.
const LoadedRefusedReasons = lazyPart(() =>
  withEnglish(() => import('./RefusedReasons'), [])().then((module) => ({
    default: module.RefusedReasons,
  })),
);

/** Why the org refused the records of a restore, under its result. */
export const RestoreRefusedReasons: FC<RefusedReasonsProps> = (props) => (
  <PartBoundary>
    <PartSuspense fallback={null}>
      <LoadedRefusedReasons {...props} />
    </PartSuspense>
  </PartBoundary>
);

// The verification of a masking, on a tab the page does not open on.
const LoadedMaskingVerify = lazyPart(() =>
  withEnglish(
    () => import('./MaskingVerify'),
    ['dataops-acts', 'dataops-people', 'maskingVerify', 'runResults'],
  )().then((module) => ({
    default: module.MaskingVerify,
  })),
);

/** Verify the masking whose values a backup, or a set of slices, of the Backups tab kept. */
export const BackupVerify: FC<MaskingVerifyProps> = (props) => (
  <PartBoundary>
    <PartSuspense fallback={null}>
      <LoadedMaskingVerify {...props} />
    </PartSuspense>
  </PartBoundary>
);

/** The Masking tab: templates, their preview, and a masking run, whole or in slices. */
export const AnonymizePanel: FC<AnonymizePanelProps> = (props) => (
  <PartBoundary>
    <PartSuspense fallback={null}>
      <LoadedAnonymizePanel {...props} />
    </PartSuspense>
  </PartBoundary>
);

/** The Backups tab: what the runs and a backup asked for kept, restored or deleted from there. */
export const BackupPanel: FC<BackupPanelProps> = (props) => (
  <PartBoundary>
    <PartSuspense fallback={null}>
      <LoadedBackupPanel {...props} />
    </PartSuspense>
  </PartBoundary>
);

/** The Personal data tab: subject requests and what the org holds of a person. */
export const CompliancePanel: FC<CompliancePanelProps> = (props) => (
  <PartBoundary>
    <PartSuspense fallback={null}>
      <LoadedCompliancePanel {...props} />
    </PartSuspense>
  </PartBoundary>
);

/** The Cleanup tab: stale records found, then removed under a plan, and how filled each field is. */
export const CleanupPanel: FC<CleanupPanelProps> = (props) => (
  <PartBoundary>
    <PartSuspense fallback={null}>
      <LoadedCleanupPanel {...props} />
    </PartSuspense>
  </PartBoundary>
);

/** The Emptying tab: every record of objects picked, or of the whole org. */
export const EmptyPanel: FC<EmptyPanelProps> = (props) => (
  <PartBoundary>
    <PartSuspense fallback={null}>
      <LoadedEmptyPanel {...props} />
    </PartSuspense>
  </PartBoundary>
);
