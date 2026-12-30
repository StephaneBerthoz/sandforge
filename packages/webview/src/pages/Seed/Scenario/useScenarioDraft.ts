import { useCallback, useEffect } from 'react';
import type {
  ScenarioCasePicklists,
  ScenarioDraftAgent,
  ScenarioPack,
  ScenarioPackDraft,
} from '@sandforge/shared';
import { useHoldsPage } from '../../../bridge/backToOwnPage';
import { useBridgeMutation } from '../../../hooks/useBridgeMutation';
import {
  askForDraft,
  draftPageLeft,
  stopDraft,
  useScenarioDraftKept,
  type ScenarioDraftAnswer,
} from './scenarioDraftKept';

/** State and actions of a scenario's draft. */
export interface ScenarioDraftState {
  /** Ask for the text as it would be sent, its addresses and numbers masked; no model is called. */
  preview: (text: string) => void;
  /** The text as it was, or would be, sent. */
  sentText: string | null;
  /** Draft a pack from the text, or go on with the draft that stopped. */
  draft: (input: {
    text: string;
    language: string;
    casePicklists?: ScenarioCasePicklists;
    agent?: ScenarioDraftAgent;
    resume?: boolean;
  }) => void;
  busy: boolean;
  /**
   * Stop the call in flight: the extension aborts it and answers with the
   * topics written before, which are kept for the draft to go on with.
   */
  stop: () => void;
  /** The pack, once every call answered and it holds together. */
  pack: ScenarioPack | null;
  /** What was written before the draft stopped or failed: no pack, and never compiled. */
  partial: ScenarioPackDraft | null;
  /** Set when the last draft was stopped by the user. */
  stopped: boolean;
  /** Why the last draft failed, in the provider's words or naming the fields a reply broke. */
  failure: { error: string; issues: string[] } | null;
  /** The extension has no AI provider set up. */
  notConfigured: boolean;
  /** The request could not be sent or answered at all. */
  error: string | null;
}

/**
 * A scenario pack drafted by the AI provider from the user's own text: first
 * the text as it leaves — its addresses and numbers rewritten to reach
 * nobody —, then a plan and a call per topic, which Stop interrupts. What was
 * written before a stop or a failure is kept, never as a pack: the draft goes
 * on from it, and nothing is compiled or written to an org from it. The draft
 * goes on while its page is left, and is found again there.
 */
export function useScenarioDraft(): ScenarioDraftState {
  const masking = useBridgeMutation<ScenarioDraftAnswer>('ai:scenario-draft');
  const { answer, error, pack, partial, request } = useScenarioDraftKept();
  const busy = request !== null;
  // The page that waits for a draft keeps its panel: its Stop is there.
  useHoldsPage(busy);
  useEffect(() => draftPageLeft, []);

  const preview = useCallback(
    (text: string) => masking.mutate({ text, language: 'en_US', maskOnly: true }),
    [masking],
  );

  const draft = useCallback<ScenarioDraftState['draft']>(
    (input) =>
      askForDraft({
        text: input.text,
        language: input.language,
        ...(input.casePicklists ? { casePicklists: input.casePicklists } : {}),
        ...(input.agent ? { agent: input.agent } : {}),
        ...(input.resume && partial ? { draft: partial } : {}),
      }),
    [partial],
  );

  const failed =
    answer && !answer.success && answer.code !== 'CANCELLED' && answer.code !== 'AI_NOT_CONFIGURED';

  return {
    preview,
    sentText: answer?.sentText ?? masking.data?.sentText ?? null,
    draft,
    busy,
    stop: stopDraft,
    pack,
    partial,
    stopped: answer?.code === 'CANCELLED',
    failure: failed ? { error: answer.error ?? '', issues: answer.issues ?? [] } : null,
    notConfigured: answer?.code === 'AI_NOT_CONFIGURED',
    error: error ?? masking.error,
  };
}
