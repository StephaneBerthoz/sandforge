import { useCallback, useEffect, useRef } from 'react';
import type {
  BackupDeleteResult,
  BaseMessage,
  OperationCompleted,
  OperationFailed,
} from '@sandforge/shared';
import type { BridgeMutationState } from '../../hooks/useBridgeMutation';
import { useLatestRef } from '../../hooks/useLatestRef';
import { useMessageListener } from '../../hooks/useMessageBus';
import { usePanelReturn } from '../../hooks/usePanelReturn';

/** An act the page asked for, as `useBridgeMutation` holds it. */
type OwnAct = Pick<BridgeMutationState<unknown>, 'requestId' | 'data' | 'error' | 'errorCode'>;

/** What the page has read, and how it asks for it again. */
export interface DataOpsReads {
  /** Ask for what this machine keeps: the backups, and where a masking stopped. The org is asked nothing. */
  list: () => void;
  /** Ask for what the org counts; does nothing while no tab shows it. */
  counts: () => void;
  /** What it said last, to tell what changed; undefined until it is read. */
  listed: string | undefined;
  /** The page's own acts that change either. */
  own: readonly OwnAct[];
}

/**
 * Whether the page has, or is to have, the answer of the request `id`, which
 * has it read again. Not once the wait for it ended first, which gives an
 * error with no code: the end of its run is all the page is told then.
 */
function answers(own: readonly OwnAct[], id: string | undefined): boolean {
  return own.some((act) => act.requestId === id && (act.error === null || act.errorCode !== null));
}

/**
 * Read again what the page read once and a later act made false: the backups
 * listed, and the counts of the card that says what a restore can give back.
 *
 * All of it as soon as an act is known to have ended, however it ended: one
 * of the page; or one of another page or of a schedule, told to every page,
 * once the panel is shown if it was not. On the way back to the panel, the
 * list, and the counts only when the list changed: another window tells
 * nothing of what it did, and counting costs the org requests.
 *
 * @param reads - What to ask for, what was answered last, and the page's acts.
 */
export function useReadAgain(reads: DataOpsReads): void {
  const latest = useLatestRef(reads);
  /** Whether a run ended while the panel was hidden. */
  const due = useRef(false);
  /** What the list said before the return to the panel, until it says otherwise. */
  const before = useRef<string | undefined>(undefined);

  const readAgain = useCallback(() => {
    due.current = false;
    // The counts asked for now are of what the list is about to say.
    before.current = undefined;
    latest.current.list();
    latest.current.counts();
  }, [latest]);

  const endings = reads.own.map((act) => act.data ?? act.error);
  const seen = useRef<readonly unknown[]>([]);
  useEffect(() => {
    const ended = endings.some((ending, i) => !!ending && ending !== seen.current[i]);
    seen.current = endings;
    if (ended) readAgain();
  });

  const hidden = usePanelReturn(() => {
    if (due.current) {
      readAgain();
      return;
    }
    before.current = latest.current.listed;
    latest.current.list();
  });
  const { listed } = reads;
  useEffect(() => {
    if (before.current === undefined || before.current === listed) return;
    before.current = undefined;
    // Undefined, another org was picked: its counts are being asked for.
    if (listed !== undefined) latest.current.counts();
  }, [listed, latest]);

  const runEnded = (message: OperationCompleted | OperationFailed): void => {
    if (answers(reads.own, message.payload.operationId)) return;
    if (hidden.current) due.current = true;
    else readAgain();
  };
  useMessageListener<OperationCompleted>('operation:completed', runEnded);
  useMessageListener<OperationFailed>('operation:failed', runEnded);
  // Erased from Personal data, or deleted from what an erasure or a verified
  // masking offers: the backups kept before say so, or are gone.
  useMessageListener<BaseMessage>('dataops:dsr:erase:response', readAgain);
  useMessageListener<BackupDeleteResult>('backup:delete:result', (message) => {
    if (!answers(reads.own, message.correlationId)) readAgain();
  });
}
