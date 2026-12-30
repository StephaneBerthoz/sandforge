import { useState } from 'react';
import type { SyncErrorResponse, SyncExecutionResult } from '@sandforge/shared';
import { useMessageListener } from '../../hooks/useMessageBus';

/**
 * What a sync an error ended had done by then, once it had written: its counts
 * object by object, and what it created, which its removal takes back. Its
 * error alone said neither how much was in the target nor the way back, which
 * the History had. Without the error itself: the page says it above.
 *
 * @param requestId - The request that started the run; null before one.
 * @returns What its error carried; undefined before it, for a run that wrote
 *   nothing, and once another request goes.
 */
export function useStoppedSyncRun(requestId: string | null): SyncExecutionResult | undefined {
  const [stopped, setStopped] = useState<{ requestId: string; run: SyncExecutionResult } | null>(
    null,
  );
  useMessageListener<SyncErrorResponse>('sync:error', (message) => {
    if (requestId === null || message.correlationId !== requestId) return;
    const result = message.payload?.result;
    if (result === undefined || !Array.isArray(result.objectResults)) return;
    const run = { ...result };
    delete run.error;
    setStopped({ requestId, run });
  });
  return stopped !== null && stopped.requestId === requestId ? stopped.run : undefined;
}
