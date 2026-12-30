import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { sendNotification, type HandlerDeps } from './HandlerTypes.js';

type Level = Parameters<typeof sendNotification>[1];

/** What Autopilot tells every open panel, by the code each words it by: how it reads in the log. */
const NOTICES = {
  AUTOPILOT_SCAN_FAILED: ['error', 'Schema scan failed'],
  AUTOPILOT_NO_SCAN: ['error', 'No schema scan result available. Run scan-schema first.'],
  AUTOPILOT_PLAN_FAILED: ['error', 'Plan generation failed'],
  AUTOPILOT_NO_PLAN: ['error', 'No execution plan available. Run generate-plan first.'],
  AUTOPILOT_RUN_FAILED: ['error', 'Execution failed'],
  AUTOPILOT_NOT_RUNNING: ['warning', 'No autopilot execution in progress.'],
  AUTOPILOT_PAUSED: ['info', 'Execution paused.'],
  AUTOPILOT_PAUSE_FAILED: ['error', 'Pause failed'],
  AUTOPILOT_RESUMED: ['info', 'Execution resumed.'],
  AUTOPILOT_RESUME_FAILED: ['error', 'Resume failed'],
  AUTOPILOT_OBJECT_SKIPPED: ['info', 'Skipped node'],
  AUTOPILOT_SKIP_FAILED: ['error', 'Skip failed'],
  AUTOPILOT_NO_REPORT_DATA: ['error', 'No compliance data available. Run generate-plan first.'],
  AUTOPILOT_REPORT_FAILED: ['error', 'Report generation failed'],
} as const satisfies Record<string, readonly [Level, string]>;

/** The code of a notification of Autopilot. */
export type AutopilotNotice = keyof typeof NOTICES;

/** Every code of a notification of Autopilot. */
export const AUTOPILOT_NOTICES = Object.keys(NOTICES) as AutopilotNotice[];

/**
 * Tell every open panel what Autopilot did or could not do.
 *
 * @param about - What failed, or the object left out.
 */
export function sendAutopilotNotice(
  deps: Pick<HandlerDeps, 'broker' | 'nextId' | 'log'>,
  code: AutopilotNotice,
  about: { error?: unknown; object?: string } = {},
): void {
  const [level, words] = NOTICES[code];
  if (about.object !== undefined) {
    sendNotification(deps, level, 'Autopilot', `${words}: ${about.object}`, {
      code,
      params: { object: about.object },
    });
    return;
  }
  if (!('error' in about)) {
    sendNotification(deps, level, 'Autopilot', words, { code });
    return;
  }
  const why = extractErrorMessage(about.error);
  sendNotification(deps, level, 'Autopilot', `${words}: ${why}`, { code, said: [why] });
}
