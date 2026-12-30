import { useState } from 'react';
import type { BaseMessage } from '@sandforge/shared';
import { useMessageListener } from '../../hooks/useMessageBus';

/** The run an error names, once it had created records: read defensively. */
export function runIdOf(
  payload: Readonly<Record<string, unknown>> | undefined,
): string | undefined {
  const runId = payload?.['runId'];
  return typeof runId === 'string' && runId !== '' ? runId : undefined;
}

/**
 * The run an error ended once it had created records, as that error names it:
 * what it created, and its deletion, are read by that id. Its error stood
 * alone, and what was in the org was said in Seed's History only.
 *
 * @param errorType - The channel the run's request answers errors on.
 * @param requestId - The request that started the run; null before one.
 * @returns The run's id; undefined before an error, for a run that created
 *   nothing, and once another request goes.
 */
export function useStoppedSeedRun(errorType: string, requestId: string | null): string | undefined {
  const [stopped, setStopped] = useState<{ requestId: string; runId: string } | null>(null);
  useMessageListener<BaseMessage & { payload?: { runId?: unknown } }>(errorType, (message) => {
    if (requestId === null || message.correlationId !== requestId) return;
    const runId = runIdOf(message.payload);
    if (runId !== undefined) setStopped({ requestId, runId });
  });
  return stopped !== null && stopped.requestId === requestId ? stopped.runId : undefined;
}
