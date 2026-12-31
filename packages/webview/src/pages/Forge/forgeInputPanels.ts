import { withEnglish } from '../../i18n/englishNamespaces';
import { lazyPart } from '../../utils/loadOnce';

/*
 * The parts of Forge's input step a run does not start from, each a chunk of
 * its own fetched once the step has painted, or once its tab opens: the past
 * runs, with the removal of a run's records, the Template and AI tabs, and the
 * Apex test class of a record. The step opens on its Record ID tab, and Forge
 * was the one page past 900 kB of script to parse before it painted.
 *
 * Each brings with its chunk the English it renders beyond the page's. The
 * words of the past runs' removal and of the AI draft came with the page,
 * 45 kB of the 994 kB Forge parsed before it painted, for panels drawn after
 * it; src/PanelRouter.english.test.ts reads each list against the keys the
 * panel spells. The Template tab renders none beyond the page's.
 *
 * Each is drawn from what the form holds and asks the extension nothing it
 * does not ask for itself once drawn: the past runs and the templates are read
 * by the form, the AI draft by its hook.
 */

/** The past runs, refilled into the form or removed from the target. */
export const ForgeHistoryPanel = lazyPart(() =>
  withEnglish(
    () => import('./ForgeHistoryPanel'),
    ['automationMute', 'common-rowNote', 'orgAutomation', 'removalReasons', 'runRemoval'],
  )().then((module) => ({ default: module.ForgeHistoryPanel })),
);

/** The Template tab: the saved and built-in templates. */
export const ForgeTemplatePanel = lazyPart(() =>
  import('./ForgeTemplatePanel').then((module) => ({ default: module.ForgeTemplatePanel })),
);

/**
 * The question asked before a saved template goes: its rich text, 15 kB, was
 * parsed before the step painted, for a question asked once a delete is.
 * Drawn the first time it is asked, and kept from then on: taken off the page
 * as it closes, it would not play its way out, and gave the keyboard back to
 * nothing.
 */
export const TemplateDeleteQuestion = lazyPart(() =>
  withEnglish(() => import('../../components/ui/DangerConfirm'), [])().then((module) => ({
    default: module.DangerConfirm,
  })),
);

/** The AI tab: a run drafted from a sentence. */
export const ForgeAIPanel = lazyPart(() =>
  withEnglish(() => import('./ForgeAIPanel'), ['ai'])().then((module) => ({
    default: module.ForgeAIPanel,
  })),
);

/** Save as an Apex test class, fetched the first time the other ways to start are shown. */
export const ForgeRecordAsApex = lazyPart(() =>
  withEnglish(() => import('./ForgeRecordAsApex'), ['adminCopy', 'asCode', 'forgeAsApex'])().then(
    (module) => ({
      default: module.ForgeRecordAsApex,
    }),
  ),
);
