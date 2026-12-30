import React from 'react';
import { withEnglish } from '../../i18n/englishNamespaces';
import { lazyPart } from '../../utils/loadOnce';
import { PartBoundary } from './PartBoundary';
import { PartSuspense } from './PartSuspense';
import type { ValuesLeftLinesProps } from './ValuesLeftLines';

/*
 * What a run left of the values it wrote over, loaded with its English once a
 * result says some: the first screen of Sync draws none of it.
 */
const LoadedValuesLeft = lazyPart(() =>
  withEnglish(() => import('./ValuesLeftLines'), ['valuesLeft'])().then((module) => ({
    default: module.ValuesLeftLines,
  })),
);

/** What the history and the feed of the records written over still hold; nothing for a run that left none. */
export const ValuesLeftPart: React.FC<ValuesLeftLinesProps> = (props) =>
  props.left && props.left.length > 0 ? (
    <PartBoundary>
      <PartSuspense fallback={null}>
        <LoadedValuesLeft {...props} />
      </PartSuspense>
    </PartBoundary>
  ) : null;
