import * as z from 'zod';
import type { RunPauseAnswer, RunPauseAsked } from '@sandforge/shared';
import { opaqueIdSchema } from '../validatePayload.js';
import { buildResponse, type HandlerDeps, type InboundRequest } from './HandlerTypes.js';

/** What asks to pause a run, or to let it go on. */
export type RunPauseAction = 'pause' | 'resume';

/**
 * `forge:pause`, `forge:resume`, `autopilot:pause` and `autopilot:resume`:
 * the run, by the id Live Operations lists it under or by the request that
 * started it.
 */
export const runPausePayloadSchema = z
  .object({ operationId: opaqueIdSchema.optional(), requestId: opaqueIdSchema.optional() })
  .optional();

/** Why no run was paused, nor let go on. */
export const NO_RUN_TO_PAUSE =
  'No run with this id is under way: it has ended, or it was not started here.';

/**
 * Answer a pause or a resume, to every panel: a run is held from its page or
 * from Live Operations, in the same panel or in another, and its page shows
 * it paused, or running again, whoever asked. A run paused from a page closed
 * since had no Resume anywhere: Live Operations listed it paused, and could
 * only stop it.
 *
 * @param deps - The broker, the ids and the log.
 * @param msg - What was asked.
 * @param channel - The channel it is answered on.
 * @param asked - The run it named, if it named one.
 * @param held - The run as it is now; undefined when it is not under way.
 */
export function answerRunPause(
  deps: Pick<HandlerDeps, 'broker' | 'nextId' | 'log'>,
  msg: InboundRequest,
  channel:
    | 'forge:pause:response'
    | 'forge:resume:response'
    | 'autopilot:pause:response'
    | 'autopilot:resume:response',
  asked: RunPauseAsked | undefined,
  held: { operationId: string; requestId?: string; paused: boolean } | undefined,
): void {
  const answer: RunPauseAnswer = held
    ? { success: true, ...held }
    : {
        success: false,
        operationId: asked?.operationId ?? '',
        ...(asked?.requestId !== undefined ? { requestId: asked.requestId } : {}),
        paused: false,
        error: NO_RUN_TO_PAUSE,
      };
  deps.broker.postToWebview(buildResponse(deps, msg, channel, answer));
  deps.log(`[TX] ${channel} paused=${answer.paused}${held ? '' : ' (no run)'}`);
}
