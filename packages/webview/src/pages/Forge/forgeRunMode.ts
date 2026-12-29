import { forgeTemplateChoseAmongAll } from '@sandforge/shared';
import type { ForgeConfig, ForgeTemplate, RunAnonymizationMode } from '@sandforge/shared';

import { startInMode } from '../../stores/useAnonymizationModeStore';

/** What a run's config says of its anonymization. */
export type ForgeRunAnonymizationChoice = Pick<ForgeConfig, 'anonymizePII' | 'anonymizationMode'>;

/**
 * A run's anonymization, from the form's switch and the mode it goes in. In
 * the mode `everything`, the config says so whatever the switch: Review's
 * switch turned on later anonymizes what the mode covers, which discovery
 * names from it. The switch itself is the form's: on by default in the mode,
 * and the user's to turn off. A mode the question just set turns it on for
 * the run: the run in progress follows the answer.
 *
 * @param anonymize - The form's switch.
 * @param mode - The mode the run goes in.
 * @param answered - Whether the mode is the answer to the question asked now.
 */
export function forgeRunAnonymization(
  anonymize: boolean,
  mode: RunAnonymizationMode,
  answered = false,
): ForgeRunAnonymizationChoice {
  if (mode !== 'everything') return { anonymizePII: anonymize };
  return { anonymizePII: answered || anonymize, anonymizationMode: 'everything' };
}

/**
 * The mode whose fields a template chose its preset and its lists among:
 * `everything` of a run in it that says which it left as they were, and of no
 * other. One saved in it before 1.96.0 does not say, and its run may have been
 * held to the choices of a standard one.
 */
export function templateModeOf(
  template: Pick<ForgeTemplate, 'config' | 'anonymization'>,
): RunAnonymizationMode {
  return forgeTemplateChoseAmongAll(template) ? 'everything' : 'standard';
}

/**
 * Start a Forge run in the mode it goes in (`startInMode`): at once when the
 * setting says it, after the question while the setting is `ask`.
 *
 * @param anonymize - The form's switch.
 * @param start - What starts the run, given its anonymization.
 * @returns Whether the run started at once, with no question.
 */
export function startInRunMode(
  anonymize: boolean,
  start: (choice: ForgeRunAnonymizationChoice) => void,
): boolean {
  return startInMode((mode, answered) => start(forgeRunAnonymization(anonymize, mode, answered)));
}
