import React from 'react';
import type { SyncWrittenWithoutFields } from '@sandforge/shared';
import { withEnglish } from '../../../i18n/englishNamespaces';
import { lazyPart } from '../../../utils/loadOnce';
import { PartBoundary } from '../../../components/ui/PartBoundary';
import { PartSuspense } from '../../../components/ui/PartSuspense';

/*
 * The records a run wrote without an address the target org takes for none,
 * loaded once an object has one: the page's first screen, held to the files it
 * may fetch, draws none of it. Its words come with the detail around it.
 */
const WrittenWithoutFields = lazyPart(() =>
  withEnglish(() => import('../../shared/WrittenWithoutFields'), [])().then((module) => ({
    default: module.WrittenWithoutFields,
  })),
);

/** The records of an object written so; nothing, and nothing fetched, when none was. */
export const WithoutFieldsPart: React.FC<{ written: SyncWrittenWithoutFields | undefined }> = ({
  written,
}) =>
  written === undefined ? null : (
    <PartBoundary>
      <PartSuspense fallback={null}>
        <div className="text-xs text-text-secondary" data-testid="node-written-without-fields">
          <WrittenWithoutFields written={written} testId="node-written-without-fields" />
        </div>
      </PartSuspense>
    </PartBoundary>
  );
