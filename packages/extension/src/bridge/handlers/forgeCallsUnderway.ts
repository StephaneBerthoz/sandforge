/**
 * The calls a stopped clone left that its target may still be running, as the
 * panel meets them: a resume waits for them, the page told for what and for
 * how long; a removal and a retry are refused until they are over. What those
 * calls are, and when each ends, is `callsUnderway`.
 */

import { orgDisplayName, type ForgeCallsAwaited, type ForgeCallUnderway } from '@sandforge/shared';
import {
  callsOfTheAnswer,
  lookUntilTheyEnd,
  removalWaitsForCalls,
  waitForCallsWords,
} from '../../modules/forge/callsUnderway.js';
import type { InFlightReconciliation } from '../../modules/forge/ForgeInFlight.js';
import { buildResponse, type HandlerDeps, type InboundRequest } from './HandlerTypes.js';

/**
 * Look for the calls a run had under way when it stopped, and again until none
 * may still be running, a few minutes at most; `signal`, the run's Abort, ends
 * the wait. The page that sent `msg` is told what is waited for and, once it
 * was told of a wait, that it is over: nothing left to wait for.
 */
export async function callsWaitedFor(
  look: () => Promise<InFlightReconciliation>,
  {
    signal,
    deps,
    msg,
  }: { signal: AbortSignal; deps: Pick<HandlerDeps, 'nextId' | 'broker'>; msg: InboundRequest },
): Promise<InFlightReconciliation> {
  const say = (awaited: ForgeCallsAwaited): void => {
    deps.broker.postToWebview(buildResponse(deps, msg, 'forge:calls-awaited', awaited));
  };
  let told = false;
  try {
    return await lookUntilTheyEnd(look, {
      signal,
      onWait: ({ objects, leftMs }) => {
        told = true;
        say({ objects, leftMs });
      },
    });
  } finally {
    if (told) say({ objects: [], leftMs: 0 });
  }
}

/**
 * Why the panel does not remove, or retry, a run yet, with the calls it waits
 * for, which the page says in its own language; undefined once its target
 * runs no call of it.
 */
export function heldByItsCalls(
  asked: 'removal' | 'retry',
  reconciled: Pick<InFlightReconciliation, 'callsUnderway'> | undefined,
  targetOrgId: string,
  orgManager: Pick<HandlerDeps['orgManager'], 'getOrg'>,
): { said: string; calls: ForgeCallUnderway[] } | undefined {
  const underway = reconciled?.callsUnderway ?? [];
  if (underway.length === 0) return undefined;
  const org = orgDisplayName(orgManager.getOrg(targetOrgId), targetOrgId);
  const calls = callsOfTheAnswer(reconciled);
  const said =
    asked === 'retry'
      ? waitForCallsWords(underway, org, 'Retry the run')
      : removalWaitsForCalls(calls, org);
  return { said, calls };
}
