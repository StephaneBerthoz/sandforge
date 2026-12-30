import { create } from 'zustand';
import type {
  AIScenarioDraftResponse,
  BaseMessage,
  ScenarioPack,
  ScenarioPackDraft,
} from '@sandforge/shared';
import { sendBridgeMessage } from '../../../bridge/sendBridgeMessage';
import { subscribeToMessages } from '../../../hooks/useMessageBus';
import { requestError, sayHandlerError } from '../../../hooks/useMessageResponse';
import { getPersistedItem, setPersistedItem } from '../../../utils/webviewStorage';

/*
 * A scenario being drafted, kept outside its page: a draft is up to nine calls
 * to the provider, and the page held it alone. Left for the AI settings its
 * own refusal sends to, for another module, or with the webview loaded again,
 * the description, the topics written and "Go on with the draft" were gone,
 * and the answer of a call under way came to nobody.
 */

/**
 * How long a draft may take: a plan, then a call for each topic, up to nine
 * calls to the provider, each up to its 8,192 tokens of reply.
 */
export const DRAFT_TIMEOUT_MS = 15 * 60 * 1000;

/**
 * How long a stop waits for the topics written before it. The extension
 * answers one as its call ends; one it does not answer waits on nothing any
 * more: its answer came while the webview was loaded again.
 */
export const STOP_ANSWER_MS = 10_000;

/** What a draft answered: the pack, or how far it went and why it stopped. */
export type ScenarioDraftAnswer = AIScenarioDraftResponse['payload'];

/** What the form of a draft holds. */
export interface ScenarioDraftForm {
  text: string;
  language: string;
  /** The org whose Case picklists and agents the draft is told, or empty. */
  orgId: string;
  agentName: string;
}

interface KeptDraft {
  form: ScenarioDraftForm;
  /** What was written before the draft stopped or failed. */
  partial: ScenarioPackDraft | null;
  /** The pack, drafted whole while its page was left: its review has not opened yet. */
  pack: ScenarioPack | null;
  /** The request under way, and when it is given up. */
  request: { id: string; until: number } | null;
}

/** The scenario being drafted, and what its last request answered. */
export interface ScenarioDraftKept extends KeptDraft {
  answer: ScenarioDraftAnswer | null;
  /** The request could not be sent or answered at all. */
  error: string | null;
}

/** The request that asks for a draft. */
const ASKED = 'ai:scenario-draft';

/** The key the webview keeps it under when it is loaded again. */
const KEPT_AS = 'scenarioDraft';

const NOTHING_KEPT: KeptDraft = {
  form: { text: '', language: 'en_US', orgId: '', agentName: '' },
  partial: null,
  pack: null,
  request: null,
};

/** What the webview kept before it was loaded again; nothing, when it does not read. */
function readKept(): KeptDraft {
  try {
    const kept = JSON.parse(getPersistedItem(KEPT_AS) ?? '{}') as Partial<KeptDraft>;
    return { ...NOTHING_KEPT, ...kept, form: { ...NOTHING_KEPT.form, ...kept.form } };
  } catch {
    return NOTHING_KEPT;
  }
}

/** The scenario being drafted, whichever page is shown. */
export const useScenarioDraftKept = create<ScenarioDraftKept>(() => ({
  ...readKept(),
  answer: null,
  error: null,
}));

function keep(change: Partial<ScenarioDraftKept>): void {
  useScenarioDraftKept.setState(change);
  const { form, partial, pack, request } = useScenarioDraftKept.getState();
  setPersistedItem(KEPT_AS, JSON.stringify({ form, partial, pack, request }));
}

/** Change what the form of the draft holds. */
export function changeDraftForm(change: Partial<ScenarioDraftForm>): void {
  keep({ form: { ...useScenarioDraftKept.getState().form, ...change } });
}

/** Stops waiting for the request under way. */
let stopWaiting: (() => void) | undefined;

/**
 * Take the answer of the request under way, its page drawn or not. An answer
 * that carries no topic leaves those written before: with the key gone, or
 * the network, it is the draft it was asked to go on with that stays.
 */
function takeAnswer(answer: ScenarioDraftAnswer): void {
  const { partial } = useScenarioDraftKept.getState();
  keep({
    request: null,
    answer,
    partial: answer.success ? null : (answer.draft ?? partial),
    pack: answer.success ? (answer.pack ?? null) : null,
  });
}

/** Wait for the answer of `request`, whichever page is shown. */
function waitFor(request: { id: string; until: number }): void {
  stopWaiting?.();
  const settle = (take: () => void): void => {
    if (useScenarioDraftKept.getState().request?.id !== request.id) return;
    stopWaiting?.();
    take();
  };
  const refuse = (error: string): void => settle(() => keep({ request: null, error }));
  const ours = (message: BaseMessage): boolean => message.correlationId === request.id;

  const timer = setTimeout(
    () =>
      refuse(requestError('bridge.timedOut', { request: ASKED, seconds: DRAFT_TIMEOUT_MS / 1000 })),
    request.until - Date.now(),
  );
  const subscriptions = [
    subscribeToMessages<AIScenarioDraftResponse>('ai:scenario-draft:response', (message) => {
      if (ours(message)) settle(() => takeAnswer(message.payload));
    }),
    subscribeToMessages<BaseMessage & { payload?: { message?: unknown; code?: unknown } }>(
      'ai:error',
      (message) => {
        if (ours(message)) sayHandlerError(ASKED, 'ai:error', message.payload, refuse);
      },
    ),
    subscribeToMessages<BaseMessage>('bridge:error', (message) => {
      if (ours(message)) refuse(requestError('bridge.rejected', { request: ASKED }));
    }),
  ];
  stopWaiting = () => {
    clearTimeout(timer);
    for (const unsubscribe of subscriptions) unsubscribe();
    stopWaiting = undefined;
  };
}

/** Ask for a draft; its answer is taken whichever page is shown then. */
export function askForDraft(payload: Record<string, unknown>): void {
  const id = sendBridgeMessage<Record<string, unknown>>(ASKED, payload);
  const request = { id, until: Date.now() + DRAFT_TIMEOUT_MS };
  keep({ request, answer: null, error: null });
  waitFor(request);
}

/**
 * Stop the call under way: the extension aborts it and answers with the
 * topics written before, which are kept for the draft to go on with.
 */
export function stopDraft(): void {
  const { request } = useScenarioDraftKept.getState();
  if (!request) return;
  sendBridgeMessage<{ requestId: string }>('ai:tool:cancel', { requestId: request.id });
  setTimeout(() => {
    if (useScenarioDraftKept.getState().request?.id !== request.id) return;
    stopWaiting?.();
    takeAnswer({ success: false, code: 'CANCELLED' });
  }, STOP_ANSWER_MS);
}

/**
 * The page of the draft is left: what it said of the last request goes, the
 * key it asked for above all, which the settings it leads to may have now.
 * The description and the topics written stay.
 */
export function draftPageLeft(): void {
  keep({ answer: null, error: null });
}

/** The pack drafted whole is in its review: the next draft starts from its description alone. */
export function draftReviewed(): void {
  keep({ partial: null, pack: null, answer: null });
}

// The webview was loaded again while a draft was under way: its answer is still to come.
const { request: underWay } = useScenarioDraftKept.getState();
if (underWay) waitFor(underWay);
