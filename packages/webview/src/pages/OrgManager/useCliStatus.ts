import { useCallback, useEffect, useRef, useState } from 'react';
import type { BaseMessage, SfCliState } from '@sandforge/shared';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { useMessageListener } from '../../hooks/useMessageBus';

/** What the host answers to `org:cli-status`: what `sf` did, and how many orgs it holds. */
interface CliStatusPayload {
  available: boolean;
  cli?: SfCliState;
  orgCount: number;
}

/**
 * The host gives `sf --version` 30 s: a page that waited as long gave up
 * first, and a slow CLI was never said.
 */
const CLI_STATUS_TIMEOUT_MS = 45_000;

/** The state of a CLI the host says no more of than whether it answers. */
const BY_AVAILABLE: Readonly<Record<string, SfCliState | undefined>> = {
  true: 'found',
  false: 'missing',
};

/** The Salesforce CLI as the Organizations page knows it. */
export interface CliStatus {
  /** What the last check said; undefined until the first one answers. */
  state: SfCliState | undefined;
  orgCount: number;
  /** A check is under way. */
  checking: boolean;
  /** Whether the CLI was checked again since the page opened. */
  checkedAgain: boolean;
  /** Whether it was by the person, who says so that the CLI should be there by now. */
  askedAgain: boolean;
  /** Check again, as the person asks. */
  check: () => void;
}

/**
 * Whether the Salesforce CLI answers: asked as the page opens, by Check
 * again, and once each time the person comes back to the page while it does
 * not. They left to install it, came back, and read that it was still
 * missing: nothing had asked again.
 *
 * @param refused - Whether a connection was just stopped because the CLI did not answer.
 * @param onAnswer - Told of each check's answer, newer than that refusal.
 */
export function useCliStatus(refused: boolean, onAnswer: () => void): CliStatus {
  const { data, loading, refetch } = useBridgeQuery<CliStatusPayload>('org:cli-status', undefined, {
    timeoutMs: CLI_STATUS_TIMEOUT_MS,
  });
  const [checkedAgain, setCheckedAgain] = useState(false);
  const [askedAgain, setAskedAgain] = useState(false);
  const check = useCallback(() => {
    setCheckedAgain(true);
    refetch();
  }, [refetch]);
  const checkAsAsked = useCallback(() => {
    setAskedAgain(true);
    check();
  }, [check]);

  const answered = useRef(onAnswer);
  answered.current = onAnswer;
  useEffect(() => {
    if (data) answered.current();
  }, [data]);

  const due = (refused || data?.available === false) && !loading;
  // The panel's tab shown again, and the window coming back to the front with
  // the page in it: VS Code keeps the page alive through both.
  useMessageListener<BaseMessage & { payload: { visible: boolean } }>('panel:visibility', (msg) => {
    if (due && msg.payload.visible) check();
  });
  useEffect(() => {
    if (!due) return undefined;
    window.addEventListener('focus', check);
    return () => window.removeEventListener('focus', check);
  }, [due, check]);

  return {
    state: data?.cli ?? (data ? BY_AVAILABLE[String(data.available)] : undefined),
    orgCount: data?.orgCount ?? 0,
    checking: loading,
    checkedAgain,
    askedAgain,
    check: checkAsAsked,
  };
}
