import { create } from 'zustand';
import { isAnonymizationModeSetting, runModeOf } from '@sandforge/shared';
import type {
  AnonymizationModeSetting,
  BaseMessage,
  RunAnonymizationMode,
} from '@sandforge/shared';

import { sendBridgeMessage } from '../bridge/sendBridgeMessage';

/**
 * The `sandforge.anonymization.mode` setting as the panel was last told it:
 * what a Forge clone, an Autopilot run or a DataOps masking started here
 * anonymizes by default.
 *
 * Unknown until the extension says it, with every settings answer: a page
 * served without the extension — a test's — has no setting to ask about,
 * and goes `standard` without a question.
 */
interface AnonymizationModeState {
  setting: AnonymizationModeSetting | undefined;
  /** Take the setting an extension message carries, when it carries one. */
  adoptSetting(value: unknown): void;
}

export const useAnonymizationModeStore = create<AnonymizationModeState>((set) => ({
  setting: undefined,
  adoptSetting(value) {
    if (isAnonymizationModeSetting(value)) set({ setting: value });
  },
}));

/** The mode the panel's runs go in by default, before any question: `everything` only when set so. */
export function defaultRunMode(
  setting: AnonymizationModeSetting | undefined,
): RunAnonymizationMode {
  return setting === undefined ? 'standard' : runModeOf(setting);
}

/** The question already asked and not answered yet: a second run waits on its answer. */
let pending: Promise<RunAnonymizationMode> | undefined;

/** What the extension answers to `anonymization:mode:ask`. */
type AskAnswer = BaseMessage & { payload?: { mode?: unknown; setting?: unknown } };

/**
 * The mode a run started from the panel goes in. While the setting is `ask`,
 * the extension asks the question once — "Anonymize everything by
 * default?" — keeps the answer, and says the mode; closed unanswered, the
 * run goes `standard` and the next one asks again. Otherwise, the setting.
 */
export function askRunMode(): Promise<RunAnonymizationMode> {
  const { setting } = useAnonymizationModeStore.getState();
  if (setting !== 'ask') return Promise.resolve(defaultRunMode(setting));
  if (pending) return pending;
  const asked = new Promise<RunAnonymizationMode>((resolve) => {
    const id = sendBridgeMessage<Record<string, never>>('anonymization:mode:ask', {});
    const listener = (event: MessageEvent): void => {
      const data = event.data as AskAnswer | undefined;
      if (data?.type !== 'anonymization:mode:ask:response' || data.correlationId !== id) return;
      window.removeEventListener('message', listener);
      useAnonymizationModeStore.getState().adoptSetting(data.payload?.setting);
      resolve(data.payload?.mode === 'everything' ? 'everything' : 'standard');
    };
    window.addEventListener('message', listener);
  });
  pending = asked;
  void asked.finally(() => {
    if (pending === asked) pending = undefined;
  });
  return asked;
}

/**
 * Start a run in the mode it goes in: at once when the setting says it, after
 * the question while the setting is `ask` (`askRunMode`).
 *
 * @param start - What starts the run, given its mode and whether that mode
 *   is the answer the question just got: the run in progress follows it.
 * @returns Whether the run started at once, with no question.
 */
export function startInMode(
  start: (mode: RunAnonymizationMode, answered: boolean) => void,
): boolean {
  const { setting } = useAnonymizationModeStore.getState();
  if (setting !== 'ask') {
    start(defaultRunMode(setting), false);
    return true;
  }
  void askRunMode().then((mode) => start(mode, true));
  return false;
}
