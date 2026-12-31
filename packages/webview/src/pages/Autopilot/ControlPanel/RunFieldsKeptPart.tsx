import React from 'react';
import { withEnglish } from '../../../i18n/englishNamespaces';
import { lazyPart } from '../../../utils/loadOnce';
import { PartBoundary } from '../../../components/ui/PartBoundary';
import { PartSuspense } from '../../../components/ui/PartSuspense';
import type { RunFieldsKeptProps } from './RunFieldsKept';

/*
 * Loaded once a run has such a field to name: the page's first screen, held to
 * the files it may fetch, draws none of it. It brings the words of a run's
 * results.
 */
const LoadedRunFieldsKept = lazyPart(() =>
  withEnglish(() => import('./RunFieldsKept'), ['runResults-written'])().then((module) => ({
    default: module.RunFieldsKept,
  })),
);

/**
 * The keys a run left as read, the texts it cut and the encrypted fields it
 * left out; nothing, and nothing fetched, without any.
 */
export const RunFieldsKeptPart: React.FC<RunFieldsKeptProps> = (props) =>
  props.heldInKeys === undefined &&
  props.textsCut === undefined &&
  (props.encryptedLeftOut?.length ?? 0) === 0 ? null : (
    <PartBoundary>
      <PartSuspense fallback={null}>
        <LoadedRunFieldsKept {...props} />
      </PartSuspense>
    </PartBoundary>
  );
