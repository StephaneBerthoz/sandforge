import type { FC } from 'react';
import { withEnglish } from '../../i18n/englishNamespaces';
import { PartBoundary } from '../../components/ui/PartBoundary';
import type { TakeCheckpointProps } from './TakeCheckpoint';
import type { RewindPreviewProps } from './RewindPreview';
import type { RewindRunProps } from './RewindRun';
import type { StopComparingFieldsProps } from './StopComparingFields';
import type { ExportCheckpointProps, ImportCheckpointProps } from './CheckpointTransfer';
import type { ReplayCheckpointProps } from './ReplayCheckpoint';
import { PartSuspense } from '../../components/ui/PartSuspense';
import { lazyPart } from '../../utils/loadOnce';

/*
 * The parts of the Checkpoints page its first paint does not draw, each a
 * chunk of its own fetched the first time it is shown: the page paints the
 * org's checkpoints, or its empty state, and what a take asks and shows comes
 * once Take a checkpoint is pressed, what a rewind would do once Rewind… is,
 * the rewind and what it did once it is confirmed, the fields a checkpoint
 * compares once they are to change, the key of an export or the facts of a
 * file to import once Export… or Import… has its answer, and a replay in
 * another org once Replay into an org… is pressed. Their words are loaded
 * with each: the page's own namespace is the page's, and what the org runs as
 * a removal writes, what a removal deleted, and what a run checks before it
 * writes come with the preview, the run and the replay that say them, as the
 * Forge and Sync removals do. The replay brings the words of the Frozen load
 * it runs too. Drawn by the page itself, the replay and those words took the
 * page to 1,000 kB before it painted, its budget to the byte.
 */

// A replay in another org: its plan, its run, its verification and its
// removal, said as a Frozen load says them, and the replays of the checkpoint.
const LoadedReplayCheckpoint = lazyPart(() =>
  withEnglish(
    () => import('./ReplayCheckpoint'),
    [
      'asCode',
      'checkpointNotes',
      'common-rowNote',
      'frozen',
      'frozen-load',
      'orgAutomation',
      'productionEndpoints',
      'removalReasons',
      'runRemoval',
      'runResults',
      'runResults-written',
    ],
  )().then((module) => ({
    default: module.ReplayCheckpoint,
  })),
);

const LoadedTakeCheckpoint = lazyPart(() =>
  // With the step it is at, in the words Live Operations has for it.
  withEnglish(() => import('./TakeCheckpoint'), ['checkpointNotes', 'monitor-liveOps'])().then(
    (module) => ({
      default: module.TakeCheckpoint,
    }),
  ),
);

const LoadedRewindPreview = lazyPart(() =>
  withEnglish(() => import('./RewindPreview'), ['orgAutomation', 'runRemoval'])().then(
    (module) => ({
      default: module.RewindPreview,
    }),
  ),
);

const LoadedRewindRun = lazyPart(() =>
  // With the step it is at, as the take has it, and what it noted.
  withEnglish(
    () => import('./RewindRun'),
    [
      'actNotes',
      'common-rowNote',
      'monitor-liveOps',
      'orgAutomation',
      'removalReasons',
      'runRemoval',
    ],
  )().then((module) => ({
    default: module.RewindRun,
  })),
);

const LoadedStopComparingFields = lazyPart(() =>
  withEnglish(() => import('./StopComparingFields'), [])().then((module) => ({
    default: module.StopComparingFields,
  })),
);

const LoadedExportCheckpoint = lazyPart(() =>
  withEnglish(() => import('./CheckpointTransfer'), [])().then((module) => ({
    default: module.ExportCheckpoint,
  })),
);

const LoadedImportCheckpoint = lazyPart(() =>
  withEnglish(() => import('./CheckpointTransfer'), [])().then((module) => ({
    default: module.ImportCheckpoint,
  })),
);

/** Take a checkpoint of an org: what it keeps and costs, then the take and what it kept. */
export const TakeCheckpoint: FC<TakeCheckpointProps> = (props) => (
  <PartBoundary>
    <PartSuspense fallback={null}>
      <LoadedTakeCheckpoint {...props} />
    </PartSuspense>
  </PartBoundary>
);

/** What a rewind of an org to a checkpoint would do, read from the org and written nowhere. */
export const RewindPreview: FC<RewindPreviewProps> = (props) => (
  <PartBoundary>
    <PartSuspense fallback={null}>
      <LoadedRewindPreview {...props} />
    </PartSuspense>
  </PartBoundary>
);

/** A rewind, or the undo of one, as it runs, with Stop, and what it did. */
export const RewindRun: FC<RewindRunProps> = (props) => (
  <PartBoundary>
    <PartSuspense fallback={null}>
      <LoadedRewindRun {...props} />
    </PartSuspense>
  </PartBoundary>
);

/** The fields a checkpoint stops comparing, chosen among those it holds. */
export const StopComparingFields: FC<StopComparingFieldsProps> = (props) => (
  <PartBoundary>
    <PartSuspense fallback={null}>
      <LoadedStopComparingFields {...props} />
    </PartSuspense>
  </PartBoundary>
);

/** A checkpoint exported to a file, and the key it is encrypted under, shown once. */
export const ExportCheckpoint: FC<ExportCheckpointProps> = (props) => (
  <PartBoundary>
    <PartSuspense fallback={null}>
      <LoadedExportCheckpoint {...props} />
    </PartSuspense>
  </PartBoundary>
);

/** A checkpoint's records replayed in another org, its simulation first, and taken back. */
export const ReplayCheckpoint: FC<ReplayCheckpointProps> = (props) => (
  <PartBoundary>
    <PartSuspense fallback={null}>
      <LoadedReplayCheckpoint {...props} />
    </PartSuspense>
  </PartBoundary>
);

/** A checkpoint file another machine exported, as its header says it, and its import with the key. */
export const ImportCheckpoint: FC<ImportCheckpointProps> = (props) => (
  <PartBoundary>
    <PartSuspense fallback={null}>
      <LoadedImportCheckpoint {...props} />
    </PartSuspense>
  </PartBoundary>
);
