import { withEnglish } from '../../i18n/englishNamespaces';
import { lazyPart } from '../../utils/loadOnce';

/*
 * The ways to seed past the Seed page's gallery, each a chunk of its own,
 * fetched the first time it opens: the wizard, a template's confirmation and
 * run, the CSV import (with its parser) and the clone of another org. The
 * Seed page was 1.19 MB of script to parse before it showed its gallery,
 * against 0.86 MB for Help, every one of these flows included.
 *
 * Each comes with the English it renders beyond the gallery's: what a run
 * writes and what the org runs as it writes, its results, its removal. The
 * page loaded all of it, 90 kB of words, before its gallery painted.
 */

/** The Seed wizard ("Generate data"). */
export const SeedGenerateFlow = lazyPart(() =>
  withEnglish(
    () => import('./SeedGenerateFlow'),
    [
      'automationMute',
      'checkpointNotes',
      'common-rowNote',
      'grappe',
      'list',
      'maskingsAhead',
      'orgAutomation',
      'productionEndpoints',
      'removalReasons',
      'runRemoval',
      'runResults',
      'runResults-written',
    ],
  )().then((module) => ({ default: module.SeedGenerateFlow })),
);

/** A template's confirmation, its run and its results. */
export const QuickSeedFlow = lazyPart(() =>
  withEnglish(
    () => import('./QuickSeedFlow'),
    [
      'automationMute',
      'checkpointNotes',
      'common-rowNote',
      'grappe',
      'maskingsAhead',
      'orgAutomation',
      'productionEndpoints',
      'removalReasons',
      'runRemoval',
      'runResults',
      'runResults-written',
    ],
  )().then((module) => ({ default: module.QuickSeedFlow })),
);

/** The CSV import. */
export const CsvUploadWizard = lazyPart(() =>
  withEnglish(
    () => import('./CsvUpload/CsvUploadWizard'),
    [
      'anonymizationMode',
      'automationMute',
      'checkpointNotes',
      'common-rowNote',
      'maskingsAhead',
      'orgAutomation',
      'removalReasons',
      'runRemoval',
      'runResults',
      'runResults-written',
    ],
  )().then((module) => ({ default: module.CsvUploadWizard })),
);

/** The clone of another org's records. */
export const CloneWizard = lazyPart(() =>
  withEnglish(
    () => import('./Clone/CloneWizard'),
    [
      'anonymizationMode',
      'automationMute',
      'checkpointNotes',
      'common-rowNote',
      'maskingsAhead',
      'orgAutomation',
      'pagination',
      'removalReasons',
      'runRemoval',
      'runResults',
      'runResults-written',
    ],
  )().then((module) => ({ default: module.CloneWizard })),
);

/**
 * A scenario pack's review, its seed and its agent's test file: with the
 * pack's schema, which checks an edit, parsed when a scenario opens.
 */
export const ScenarioFlow = lazyPart(() =>
  withEnglish(
    () => import('./Scenario/ScenarioFlow'),
    [
      'automationMute',
      'checkpointNotes',
      'common-rowNote',
      'grappe',
      'home',
      'maskingsAhead',
      'orgAutomation',
      'productionEndpoints',
      'removalReasons',
      'runRemoval',
      'runResults',
      'runResults-written',
    ],
  )().then((module) => ({ default: module.ScenarioFlow })),
);

/** A scenario pack drafted from the user's own text, with AI on. */
export const ScenarioDraft = lazyPart(() =>
  withEnglish(() => import('./Scenario/ScenarioDraft'), [])().then((module) => ({
    default: module.ScenarioDraft,
  })),
);

/**
 * The seeds kept, under the gallery: fetched beside the list it asks the
 * extension for, which it waits for anyway, with the date formatting it
 * alone needs on the page, and the words of a run's results it lists them in.
 */
export const SeedRunHistory = lazyPart(() =>
  withEnglish(() => import('./SeedRunHistory'), ['runResults'])().then((module) => ({
    default: module.SeedRunHistory,
  })),
);
