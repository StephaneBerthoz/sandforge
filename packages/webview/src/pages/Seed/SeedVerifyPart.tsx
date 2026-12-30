import React from 'react';
import { withEnglish } from '../../i18n/englishNamespaces';
import { PartBoundary } from '../../components/ui/PartBoundary';
import { PartSuspense } from '../../components/ui/PartSuspense';
import { lazyPart } from '../../utils/loadOnce';
import type { SeedRunVerifyProps } from './SeedRunVerify';

/*
 * The verification of what a run wrote, loaded once its results show or a
 * seed is opened onto its removal, with its English and Forge's words for
 * what its records come to (`forgeRun`), which it shows as Forge shows them:
 * most seeds never open it.
 */
const SeedRunVerify = lazyPart(() =>
  withEnglish(
    () => import('./SeedRunVerify'),
    [
      'dataops',
      'dataops-acts',
      'dataops-people',
      'forge',
      'forgeRun',
      'maskingVerify',
      'seedVerify',
    ],
  )().then((module) => ({ default: module.SeedRunVerify })),
);

/**
 * What a run wrote, read back from the org once it has settled: offered at
 * the head of the next steps of every seed's results and under a seed opened
 * in History. The wizard alone offered it, and a template's or a scenario's
 * results had it only once found again in History.
 */
export const SeedVerifyPart: React.FC<SeedRunVerifyProps> = (props) => (
  <PartBoundary data-testid="seed-verify-failed">
    <PartSuspense fallback={<div aria-busy="true" />}>
      <SeedRunVerify {...props} />
    </PartSuspense>
  </PartBoundary>
);
