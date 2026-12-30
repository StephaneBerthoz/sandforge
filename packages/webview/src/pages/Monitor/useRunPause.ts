import { useCallback, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import type { LiveOperationSnapshot, RunPauseAnswer } from '@sandforge/shared';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { useNotificationStore } from '../../stores/useNotificationStore';

/** The pause and the resume of the runs of one module, on its own channels. */
interface ModulePause {
  pause: (operationId: string) => void;
  resume: (operationId: string) => void;
}

/**
 * A pause and a resume, their answer read as a cancel's is: a refusal is
 * said, and the list is read again either way, so the row shows the status
 * the run is now in.
 */
function useModulePause(
  pausing: ReturnType<typeof useBridgeMutation<RunPauseAnswer>>,
  resuming: ReturnType<typeof useBridgeMutation<RunPauseAnswer>>,
  onAnswered: () => void,
  saidByHost: boolean,
): ModulePause {
  const { t } = useTranslation();
  const addNotification = useNotificationStore((s) => s.addNotification);
  const reply = pausing.data ?? resuming.data;
  const failed = pausing.error ?? resuming.error;
  useEffect(() => {
    if (!reply && !failed) return;
    if (!saidByHost && (failed || !reply?.success)) {
      addNotification({
        level: 'warning',
        category: 'monitor',
        title: t('common.runPauseRefused'),
        message: t('common.runPauseRefusedDetail'),
      });
    }
    onAnswered();
  }, [reply, failed, saidByHost, addNotification, onAnswered, t]);
  const { mutate: askPause, reset: forgetPause } = pausing;
  const { mutate: askResume, reset: forgetResume } = resuming;
  // Each clears the other's answer, so the one read is the last asked.
  const pause = useCallback(
    (operationId: string) => {
      forgetResume();
      askPause({ operationId });
    },
    [forgetResume, askPause],
  );
  const resume = useCallback(
    (operationId: string) => {
      forgetPause();
      askResume({ operationId });
    },
    [forgetPause, askResume],
  );
  return { pause, resume };
}

/**
 * Pause and resume, from Live Operations, of the runs it lists as pausable: a
 * Sync, a Forge or an Autopilot run, each on the channels its own page uses.
 * A clone or an Autopilot run paused from its page, that page then closed,
 * was listed paused here with no way but to stop it.
 *
 * @param operations - The runs listed, each with its module.
 * @param onAnswered - Reads the list again, once a pause or a resume is answered.
 */
export function useRunPause(
  operations: readonly LiveOperationSnapshot[],
  onAnswered: () => void,
): ModulePause {
  const sync = useModulePause(
    useBridgeMutation<RunPauseAnswer>('sync:pause'),
    useBridgeMutation<RunPauseAnswer>('sync:resume'),
    onAnswered,
    false,
  );
  const forge = useModulePause(
    useBridgeMutation<RunPauseAnswer>('forge:pause', { errorType: 'forge:execute:error' }),
    useBridgeMutation<RunPauseAnswer>('forge:resume', { errorType: 'forge:execute:error' }),
    onAnswered,
    false,
  );
  // The extension tells every panel what came of a pause of Autopilot.
  const autopilot = useModulePause(
    useBridgeMutation<RunPauseAnswer>('autopilot:pause'),
    useBridgeMutation<RunPauseAnswer>('autopilot:resume'),
    onAnswered,
    true,
  );
  const of = (operationId: string): ModulePause => {
    const listed = operations.find((operation) => operation.operationId === operationId);
    if (listed?.module === 'forge') return forge;
    return listed?.module === 'autopilot' ? autopilot : sync;
  };
  return {
    pause: (operationId) => of(operationId).pause(operationId),
    resume: (operationId) => of(operationId).resume(operationId),
  };
}
