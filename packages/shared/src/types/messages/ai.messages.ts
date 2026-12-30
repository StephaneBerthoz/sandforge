import type { BaseMessage } from './base.messages.js';
import type { ScenarioPack } from '../scenario.types.js';
import type { ScenarioPackDraft } from '../../schemas/ai/modelReplies.js';

/**
 * Token usage counters reported by the AI adapters. `cacheRead`/`cacheCreate`
 * track Anthropic prompt-cache hits/writes; `total` is the billable sum.
 */
export interface AITokenUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreate: number;
  total: number;
}

/** A single message entry inside an AI conversation history. */
export interface AIConversationEntry {
  id: string;
  role: string;
  content: string;
  timestamp: string;
  tokenCount?: number;
}

/** AI messages (WebView → Extension) */
export interface AIChatRequest extends BaseMessage {
  type: 'ai:chat';
  payload: { conversationId: string; message: string };
}

/**
 * Stop waiting for the answer to the question asked in a conversation. The
 * call to the model is aborted, the question is not kept, and the `ai:chat`
 * request it was asked in is answered on `ai:chat:response` with code
 * `CANCELLED` rather than an answer: a question the user stopped is not an
 * error.
 */
export interface AIChatCancelRequest extends BaseMessage {
  type: 'ai:chat:cancel';
  payload: { conversationId: string };
}

/**
 * Stop waiting for a model-backed tool's answer: a Forge root query drafted
 * from a description, an Automation pipeline draft, or a scenario pack draft
 * (which answers with the topics written before it stopped).
 * `requestId` is the id of the request that asked. The call to the model is
 * aborted, nothing of it is applied, and that request is answered on its own
 * response channel with `success: false` and code `CANCELLED` — a draft the
 * user stopped is not an error. A request that is no longer waiting is left
 * as it is.
 */
export interface AIToolCancelRequest extends BaseMessage {
  type: 'ai:tool:cancel';
  payload: { requestId: string };
}

/** Request to create a new AI conversation */
export interface AIConversationCreateRequest extends BaseMessage {
  type: 'ai:conversation:create';
  payload: { title: string };
}

/** Request to load an existing AI conversation by ID */
export interface AIConversationLoadRequest extends BaseMessage {
  type: 'ai:conversation:load';
  payload: { conversationId: string };
}

/** Request to delete an AI conversation */
export interface AIConversationDeleteRequest extends BaseMessage {
  type: 'ai:conversation:delete';
  payload: { conversationId: string };
}

/** Request to list all AI conversations from the persisted index */
export interface AIConversationListRequest extends BaseMessage {
  type: 'ai:conversation:list';
}

/** Request to get the current AI availability and token budget */
export interface AIStatusRequest extends BaseMessage {
  type: 'ai:status';
}

/**
 * Request to persist the AI API key in the secret vault, and turn AI on.
 *
 * `errorResolution` is the answer to whether a failed run may send its error
 * message for a fix suggestion. The first key saved is asked; with no answer,
 * a first key sends none. A key saved over another leaves the setting as it
 * is unless an answer is given.
 */
export interface AISaveKeyRequest extends BaseMessage {
  type: 'ai:save-key';
  payload: { apiKey: string; errorResolution?: boolean };
}

/**
 * Turn AI on or off (`sandforge.ai.enabled`), or the fix suggestions for
 * failed runs (`sandforge.ai.errorResolution`), from the Settings page.
 * Answered on `ai:settings:response`, then with a fresh `ai:status:response`.
 */
export interface AISettingsRequest extends BaseMessage {
  type: 'ai:settings';
  payload: { enabled?: boolean; errorResolution?: boolean };
}

/** Response after writing the AI settings. */
export interface AISettingsResponse extends BaseMessage {
  type: 'ai:settings:response';
  payload: { success: boolean; error?: string };
}

/**
 * Remove the stored key: AI is turned off, and the conversations kept on this
 * machine are deleted with it. Answered on `ai:remove-key:response`, then with
 * a fresh `ai:status:response`.
 */
export interface AIRemoveKeyRequest extends BaseMessage {
  type: 'ai:remove-key';
}

/** Response after removing the key: how many conversations went with it. */
export interface AIRemoveKeyResponse extends BaseMessage {
  type: 'ai:remove-key:response';
  payload: { success: boolean; conversationsDeleted?: number; error?: string };
}

/** Request to delete every AI conversation kept on this machine. */
export interface AIConversationDeleteAllRequest extends BaseMessage {
  type: 'ai:conversation:delete-all';
}

/** Response confirming every AI conversation was deleted, and how many there were. */
export interface AIConversationDeletedAllResponse extends BaseMessage {
  type: 'ai:conversation:deleted-all';
  payload: { count: number };
}

/** Response after saving the AI API key */
export interface AISaveKeyResponse extends BaseMessage {
  type: 'ai:save-key:response';
  payload: { success: boolean; error?: string };
}

/** AI messages (Extension → WebView) */
/**
 * AI chat response with a single assistant message, or, for a question the
 * user stopped (`ai:chat:cancel`), code `CANCELLED` and no message.
 */
export interface AIChatResponse extends BaseMessage {
  type: 'ai:chat:response';
  payload:
    | {
        conversationId: string;
        message: AIConversationEntry;
        /**
         * The conversation's title once the answer is kept: its first
         * question names it. Absent from an older host.
         */
        title?: string;
      }
    | { conversationId: string; code: 'CANCELLED' };
}

/** Response confirming a new AI conversation was created */
export interface AIConversationCreatedResponse extends BaseMessage {
  type: 'ai:conversation:created';
  payload: { conversation: { id: string; title: string; createdAt: string } };
}

/** Response containing a loaded AI conversation with its message history */
export interface AIConversationLoadedResponse extends BaseMessage {
  type: 'ai:conversation:loaded';
  payload: {
    conversation: {
      id: string;
      title: string;
      messages: AIConversationEntry[];
    };
  };
}

/** Response confirming an AI conversation was deleted */
export interface AIConversationDeletedResponse extends BaseMessage {
  type: 'ai:conversation:deleted';
  payload: { conversationId: string };
}

/** Response containing the list of persisted AI conversations */
export interface AIConversationListResponse extends BaseMessage {
  type: 'ai:conversation:list:response';
  payload: {
    conversations: Array<{
      id: string;
      title: string;
      createdAt: string;
      messageCount: number;
      /** When it was last written to; absent from entries kept before it was recorded. */
      updatedAt?: string;
    }>;
  };
}

/** Error response from the AI subsystem */
export interface AIErrorResponse extends BaseMessage {
  type: 'ai:error';
  payload: { message: string };
}

/** Response containing AI availability, provider info and the shared token budget */
export interface AIStatusResponse extends BaseMessage {
  type: 'ai:status:response';
  payload: {
    enabled: boolean;
    provider: string;
    model: string;
    /**
     * The token budget every AI feature shares for the window. Sent while AI
     * is available, so the AI page can fill its gauge as soon as it mounts.
     */
    budget?: AIBudgetStateMessage['payload'];
    /**
     * Whether a key is stored, AI on or off: the Settings page offers to turn
     * AI on, or to remove the key, by it. Absent from the status the host
     * pushes unasked.
     */
    hasKey?: boolean;
    /**
     * Whether a failed run sends its error message for a fix suggestion
     * (`sandforge.ai.errorResolution`). Absent from the status the host pushes
     * unasked.
     */
    errorResolution?: boolean;
  };
}

// ─── AI Feature Messages ────────────────────────────────────────────────────

/**
 * Forge: turn a description into the root query discovery starts from, or
 * check again a query the user edited.
 *
 * Exactly one of `prompt` and `soql` is sent. A prompt goes to the model
 * through NL2SOQL and its draft is checked; a query is only checked, and
 * reaches no model. Either way the answer is a draft for the user to confirm:
 * nothing is discovered or written from here.
 */
export interface AIForgePlanRequest extends BaseMessage {
  type: 'ai:forge-plan';
  payload: { orgId: string; prompt?: string; soql?: string };
}

/**
 * One reason a Forge root query does not hold up against the org it is to be
 * run on, as the check found it.
 *
 * - `no-from`: no object is named after a top-level FROM.
 * - `object-missing`: the object is not one the org lets this user query.
 * - `describe-failed`: the org would not describe the object; `detail` is its message.
 * - `field-missing`: the object has no field of that name.
 * - `relationship-missing`: a path starts with a relationship the object does not have.
 * - `org-refused`: the org's own parser refused the query; `detail` is its message.
 */
export type ForgePlanProblem =
  | { kind: 'no-from' }
  | { kind: 'object-missing'; object: string }
  | { kind: 'describe-failed'; object: string; detail: string }
  | { kind: 'field-missing'; object: string; field: string }
  | { kind: 'relationship-missing'; object: string; relationship: string }
  | { kind: 'org-refused'; detail: string };

/**
 * The draft (or the edited query) and what the check found.
 *
 * `success` is true only when the query was checked and nothing was found
 * wrong: the object exists and can be queried, every field and relationship
 * the query names at its top level exists on it, and the org's parser accepts
 * it. `code` is `AI_NOT_CONFIGURED` when a prompt came in and no provider is
 * set up, and `CANCELLED` when the user stopped the draft (`ai:tool:cancel`)
 * before it came; `error` carries any failure that stopped the check before
 * it could say anything about the query.
 */
export interface AIForgePlanResponse extends BaseMessage {
  type: 'ai:forge-plan:response';
  payload: {
    success: boolean;
    code?: 'AI_NOT_CONFIGURED' | 'CANCELLED';
    soql?: string;
    explanation?: string;
    rootObject?: string;
    rootLabel?: string;
    /** How many distinct fields and relationships were compared against the describe. */
    fieldsChecked?: number;
    problems?: ForgePlanProblem[];
    error?: string;
  };
}

/** The kinds of anomaly a scan looks for. */
export type AnomalyType = 'outlier' | 'pattern' | 'inconsistency' | 'empty' | 'duplicate';

/** How much an anomaly weighs on the records read. */
export type AnomalySeverity = 'low' | 'medium' | 'high';

/** What a scan found, for the page to say in its own language. */
export type AnomalyCode =
  | 'OUTLIERS'
  | 'DATE_BURSTS'
  | 'FUTURE_DATES'
  | 'NEGATIVE_VALUES'
  | 'MOSTLY_EMPTY'
  | 'DUPLICATES';

/** AI anomaly detection */
export interface AIAnomalyScanRequest extends BaseMessage {
  type: 'ai:anomaly-scan';
  payload: { orgId: string; objectName: string; sampleSize?: number };
}

/** Response from AI anomaly scan with detected data anomalies */
export interface AIAnomalyScanResponse extends BaseMessage {
  type: 'ai:anomaly-scan:response';
  payload: {
    success: boolean;
    anomalies?: Array<{
      field: string;
      type: AnomalyType;
      description: string;
      severity: AnomalySeverity;
      /** What {@link description} says, in English, and the figures it says. */
      code?: AnomalyCode;
      params?: Record<string, number>;
    }>;
    /**
     * The records the scan judged: how many it read, and the most it reads.
     * The findings are about this sample, not the whole object. Absent from
     * answers of builds that did not say.
     */
    sample?: { read: number; limit: number };
    error?: string;
    /** `NOT_READY` of a scan asked for before what looks for anomalies was loaded: asked again, it goes. */
    errorCode?: 'NOT_READY';
  };
}

/** AI pipeline generation */
export interface AIGeneratePipelineRequest extends BaseMessage {
  type: 'ai:generate-pipeline';
  payload: { description: string; orgIds?: string[] };
}

/** The page that runs work a pipeline cannot, by its key under `nav`. */
export type PipelineWritePage = 'sync' | 'seed' | 'dataops';

/**
 * What a pipeline draft leaves out, and where its work runs instead, as a
 * code the page words in the reader's language. The host's sentences were
 * English, and the page showed none of them beside a draft it loaded.
 */
export type PipelineDraftSuggestion =
  /** Work that writes to an org, which a pipeline never runs: run it from its page. */
  | { code: 'WRITES_TO_ORG'; page: PipelineWritePage }
  /** A step type the model named that a pipeline cannot run, left out of the draft. */
  | { code: 'STEP_NOT_RUNNABLE'; stepType: string };

/** Response containing an AI-generated pipeline definition */
export interface AIGeneratePipelineResponse extends BaseMessage {
  type: 'ai:generate-pipeline:response';
  payload: {
    success: boolean;
    pipeline?: Record<string, unknown>;
    /**
     * What the draft leaves out: beside a draft it loads, the page says each;
     * for a request that drew no step, they are the answer in place of
     * `error`, which says them in English.
     */
    suggestions?: PipelineDraftSuggestion[];
    error?: string;
    /** `CANCELLED`: stopped by the user (`ai:tool:cancel`) before a draft came. */
    code?: 'CANCELLED';
  };
}

/**
 * The active values of the target org's Case picklists, by field, in the
 * org's order: the words its cases are written with.
 */
export interface ScenarioCasePicklists {
  Status?: string[];
  Origin?: string[];
  Priority?: string[];
  Type?: string[];
}

/** An action of an agent's topic, as a scenario draft names it: its API name, label and description. */
export interface ScenarioDraftAgentAction {
  name: string;
  label?: string;
  description?: string;
}

/** A topic of an agent, as a scenario draft names it, with the actions it can take. */
export interface ScenarioDraftAgentTopic {
  name: string;
  label?: string;
  description?: string;
  actions: ScenarioDraftAgentAction[];
}

/**
 * The agent a scenario's tests are for, as the draft is told of it: its
 * topics and their actions, by API name, label and description — the shape
 * the org's agent catalog reads them in, and nothing else of it.
 */
export interface ScenarioDraftAgent {
  topics: ScenarioDraftAgentTopic[];
}

/**
 * Draft a scenario pack for testing an Agentforce agent from a scenario the
 * user wrote, or go on with a draft that stopped.
 *
 * What goes to the model is `text` with its email addresses and phone
 * numbers rewritten to reach nobody, `language`, `casePicklists` and, when
 * an agent is chosen, the names, labels and descriptions of its topics and
 * actions; never a record of the org. `maskOnly` asks for nothing but the
 * text as it would be sent, and reaches no model.
 *
 * `draft` is a draft answered before, stopped or failed part way: its plan is
 * kept and only the topics it lacks are written.
 *
 * The request is stopped by `ai:tool:cancel` with its id.
 */
export interface AIScenarioDraftRequest extends BaseMessage {
  type: 'ai:scenario-draft';
  payload: {
    text: string;
    /** As Salesforce writes a language: `en_US`, `fr`. */
    language: string;
    casePicklists?: ScenarioCasePicklists;
    agent?: ScenarioDraftAgent;
    draft?: ScenarioPackDraft;
    maskOnly?: boolean;
  };
}

/** The call of a scenario draft that failed: the plan, a topic's, or the pack once all were written. */
export type ScenarioDraftFailedAt =
  | { call: 'plan' }
  | { call: 'topic'; topicKey: string }
  | { call: 'pack' };

/**
 * A scenario draft, or how far it went.
 *
 * `success` is true when every call answered and the pack holds together:
 * `pack` is then the pack, for the user to read and save before anything is
 * written from it. Otherwise `draft` holds what was written before the draft
 * stopped (`code: 'CANCELLED'`) or failed (`error`, in the words of the
 * provider or naming the field a reply broke, at `failedAt`); a draft is no
 * pack and is never compiled. There is no stand-in for what the model did not
 * write.
 *
 * `sentText` is the scenario as it was sent, or would be with `maskOnly`.
 */
export interface AIScenarioDraftResponse extends BaseMessage {
  type: 'ai:scenario-draft:response';
  payload: {
    success: boolean;
    sentText?: string;
    pack?: ScenarioPack;
    draft?: ScenarioPackDraft;
    failedAt?: ScenarioDraftFailedAt;
    /** The fields a refused reply broke, each by its path. */
    issues?: string[];
    code?: 'AI_NOT_CONFIGURED' | 'CANCELLED';
    error?: string;
  };
}

/**
 * Provider status banner.
 *
 * Sent from extension → webview every time the AI adapter's per-provider
 * CircuitBreaker changes state (closed → open after 3 consecutive failures,
 * open → half-open after 5 min, half-open → closed on success).
 *
 * Webview renders the AIProviderStatusBanner from this payload.
 */
export interface AIProviderStatusMessage extends BaseMessage {
  type: 'ai:provider:status';
  payload: {
    provider: 'anthropic' | 'openai' | 'custom';
    state: 'closed' | 'open' | 'half-open';
    /** ISO timestamp when the breaker is expected to transition open → half-open. */
    cooldownEndsAt?: string;
    lastErrorKind?: 'overloaded' | 'rate-limit' | 'auth' | 'transient' | 'unknown';
    /** ISO timestamp of the most recent failure that influenced this state. */
    lastErrorAt?: string;
    /** i18n key for the banner copy (e.g. 'ai.error.overloaded'). */
    userMessageKey?: string;
  };
}

/**
 * Token budget snapshot, sent after every AI call. One counter for the window
 * session, shared by every AI feature; the AI page draws it as a gauge. The 80%
 * warning and the refusal are shown by the host as VS Code notices, because
 * most AI calls are made from pages without the gauge.
 */
export interface AIBudgetStateMessage extends BaseMessage {
  type: 'ai:budget:state';
  payload: {
    sessionId: string;
    used: AITokenUsage;
    budget: number;
    percent: number;
    state: 'ok' | 'warn' | 'exceeded';
  };
}
