import React from 'react';
import { withEnglish } from '../../../i18n/englishNamespaces';
import { lazyPart } from '../../../utils/loadOnce';
import { PartBoundary } from '../../../components/ui/PartBoundary';
import { PartSuspense } from '../../../components/ui/PartSuspense';
import type { ForgePicklistsResultProps } from '../../Forge/ForgePicklistsResult';

/*
 * The picklist values the target does not take, loaded once a record holds
 * one: the page's first screen, held to the files it may fetch, draws none of
 * it. Its words are the page's.
 */
const LoadedPicklists = lazyPart(() =>
  withEnglish(() => import('../../Forge/ForgePicklistsResult'), [])().then((module) => ({
    default: module.ForgePicklistsResult,
  })),
);

/** The picklist values a run did not write as read; nothing, and nothing fetched, when it wrote them all. */
export const PicklistsPart: React.FC<{ changes?: ForgePicklistsResultProps['changes'] }> = ({
  changes = [],
}) =>
  changes.length === 0 ? null : (
    <PartBoundary>
      <PartSuspense fallback={null}>
        <LoadedPicklists changes={changes} />
      </PartSuspense>
    </PartBoundary>
  );
