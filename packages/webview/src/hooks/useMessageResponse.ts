import { useState, useCallback, useRef, useEffect } from 'react';
// The i18next singleton rather than `../i18n`: that module initialises it for
// React once at boot, and every hook-level test that mocks react-i18next would
// otherwise have to provide its initialiser.
import i18n from 'i18next';

import {
  TRANSFORM_RULE_BAD_PATTERN,
  TRANSFORM_RULE_NO_FIELD,
  type BaseMessage,
  type RestoreBroken,
  type SchemaIssue,
} from '@sandforge/shared';
import { saidByPage } from '../utils/channelWords';
import { endedSessionWords } from '../utils/connectionWords';
import { formatNumber } from '../utils/formatters';
import { noticesWords } from '../utils/hostNotices';
import { notInEnglish } from '../utils/interfaceLanguage';
import { listWords } from '../utils/listWords';
import { maskingRefusalWords } from '../utils/maskingRefusal';
import { saveRefusedWords } from '../utils/saveRefused';
import { maskingStoppedWords } from '../utils/maskingStopped';
import { restoreHeldText } from '../utils/callsRunning';
import { muteRefusalWords } from '../utils/muteRefusal';
import { withoutItsStatement } from '../utils/quotedStatement';
import { panelRefusalWords } from '../utils/runCheckpoint';
import { runWritingSentence } from '../utils/runWritingWords';
import { storageCountedWords } from '../utils/storageCounted';
import { refusalSaid } from './useRefusalText';

/**
 * Options for the useMessageResponse hook.
 */
export interface UseMessageResponseOptions {
  /** The original request type, named in the error messages (e.g. `'org:list'`). */
  requestType: string;
  /** The message type to listen for (e.g. `'org:list:response'`). */
  responseType: string;
  /** Timeout in milliseconds before the request is considered failed. */
  timeoutMs: number;
  /**
   * Optional error channel to listen for (e.g. `'monitor:error'`). When a
   * handler rejects a request it replies on this channel instead of the
   * success channel; without a listener the user only saw the 30 s timeout.
   */
  errorType?: string;
  /**
   * Whether a message of the response type carrying no correlationId is taken
   * as the answer (default `false`). Every handler reply is correlated
   * (`buildResponse` takes a typed origin), so an uncorrelated message of a
   * response type is a host broadcast with no request behind it — and taken
   * as the answer, one landing between a request and its reply closed the
   * request and the real reply was then dropped: `ai:status:response` is
   * pushed to the panels whenever the AI wiring changes. Set it to `true` only
   * where a caller wants such a push to stand in for its answer.
   */
  acceptUncorrelated?: boolean;
  /**
   * Whether the request starts a run the extension goes on with once the page
   * stops waiting (default `false`): the timeout then says the run may still
   * be writing, and that Live Operations shows it, instead of "Try again" —
   * a second run would write its records twice.
   */
  runOutlivesWait?: boolean;
}

/**
 * The code of a wait that ended before a run it waited on did: the run may
 * still be writing, and a page offers neither to retry nor to start it again.
 */
export const RUN_OUTLIVED_WAIT = 'RUN_OUTLIVED_WAIT';

/**
 * The error code of a request nothing answered in its time: a page that
 * knows why its request runs long says what makes it shorter, where the
 * generic words said to try again, which runs out of time the same way.
 */
export const REQUEST_TIMED_OUT = 'REQUEST_TIMED_OUT';

/** Duration in milliseconds before the `timedOut` flag is set. */
const FEEDBACK_TIMEOUT_MS = 10_000;

/**
 * A request's failure, in the interface language. These are the fallback of
 * every query and mutation in the panel, and read as developer text in English
 * whatever the language: "Bridge query 'reports:list' timed out after 30000ms".
 * The type of the request is a name of the code's own: it goes to the console,
 * where an issue can quote it, never in the sentence.
 * Before i18next is initialised — a hook mounted alone in a test — the key is
 * returned, as `t` does for a missing one.
 */
export function requestError(
  key: 'bridge.timedOut' | 'bridge.runOutlivedWait' | 'bridge.failed' | 'bridge.rejected',
  { request, ...figures }: { request: string; seconds?: number; hours?: number },
): string {
  // eslint-disable-next-line no-console
  console.warn('SandForge %s: %s', request, key);
  return i18n.isInitialized ? i18n.t(key, figures) : key;
}

/**
 * The error channels on which a run's `RUN_CANCELLED` says one thing only:
 * its Stop came while it took the checkpoint it was to take first. A Sync
 * run, a seed and a CSV import stopped later end with a result saying so;
 * a Forge run's error carries the code for any cancel.
 */
const STOPPED_DURING_THE_TAKE: ReadonlySet<string> = new Set([
  'sync:error',
  'seed:error',
  'seed:csv:error',
]);

/**
 * Megabytes as the host says them — rounded up, two decimals under 10 MB —
 * written in the interface language.
 */
function megabytes(value: number): string {
  const factor = value < 10 ? 100 : 10;
  const rounded = value <= 0 ? 0 : Math.ceil(value * factor - 1e-9) / factor;
  return new Intl.NumberFormat(i18n.resolvedLanguage ?? i18n.language ?? 'en').format(rounded);
}

/**
 * What a storage gate took off what the org says it has left, as a refusal's
 * figures carry it, in sentences after the refusal's own: a seed of 3 MB
 * refused with 5 MB said left minutes after a run took 2 read as a mistake.
 */
function storageCounted(payload: Record<string, unknown>): string {
  return storageCountedWords(payload, (key, options) => i18n.t(key, options), megabytes);
}

/** What every write path writes before the reason Production Guard gave. */
const GUARD_BLOCKED_PREFIX = 'Operation blocked by Production Guard: ';

/**
 * A refusal of Production Guard's in the interface language, by the code the
 * host sends beside its message, or `undefined` for any other error.
 *
 * Every write path words these in English — "Operation blocked by Production
 * Guard: …", "Operation cancelled by user (production confirmation
 * declined)." — and Compare, Frozen, DataOps, Sync, Seed and Autopilot showed
 * them as they came, in every language. The reason the guard gave stays as it
 * gave it, after the translated sentence. Before i18next is initialised the
 * host's own words are kept. A masking template DataOps no longer finds is
 * said here too, an Autopilot request its module was not loaded for, and a
 * run that could not mute the target's automation (`muteRefusalWords`).
 */
function guardRefusal(
  code: string | null,
  message: string | undefined,
  payload: Record<string, unknown> = {},
): string | undefined {
  if (!i18n.isInitialized) return undefined;
  // A connection the user can act on, worded by the host in English with a
  // CLI command once: an expired session, an org that failed several times
  // in a row and is left alone for a moment, an import that found no org in
  // the CLI. The error catalogue words them, what happened and what to do.
  const worded = panelRefusalWords(code, payload, (key, options) => i18n.t(key, options));
  if (worded !== undefined) return worded;
  // A removal, a resume or a retry that waits for a run still writing: which
  // one, since when and how to stop it, that the host names in English.
  const writing = runWritingSentence(payload.writing, (key, options) => i18n.t(key, options));
  if (writing !== undefined) return writing;
  // A seed its records' data storage stopped before the first write, with the
  // figures the host measured: the host's sentence is English.
  if (code === 'SEED_STORAGE_EXCEEDED') {
    const { estimateMB, remainingMB, maxMB, org } = payload;
    return typeof estimateMB === 'number' &&
      typeof remainingMB === 'number' &&
      typeof maxMB === 'number' &&
      typeof org === 'string'
      ? i18n.t('common.refusal.seedStorageExceeded', {
          estimate: megabytes(estimateMB),
          remaining: formatNumber(remainingMB),
          max: formatNumber(maxMB),
          org,
        }) + storageCounted(payload)
      : undefined;
  }
  // A CSV import its rows' data storage stopped before the first write, with
  // how many of them the storage left holds: the ways out are the file's.
  // Of rows none of which fits, the way out is the room: no part of a split
  // file would go in.
  if (code === 'CSV_STORAGE_EXCEEDED') {
    const { rows, fitting, estimateMB, remainingMB, maxMB, org } = payload;
    return typeof rows === 'number' &&
      typeof fitting === 'number' &&
      typeof estimateMB === 'number' &&
      typeof remainingMB === 'number' &&
      typeof maxMB === 'number' &&
      typeof org === 'string'
      ? i18n.t(
          rows > 1 && fitting === 0
            ? 'common.refusal.csvStorageNoRoom'
            : 'common.refusal.csvStorageExceeded',
          {
            count: rows,
            rows: formatNumber(rows),
            fitting: formatNumber(fitting),
            estimate: megabytes(estimateMB),
            remaining: formatNumber(remainingMB),
            max: formatNumber(maxMB),
            org,
          },
        ) + storageCounted(payload)
      : undefined;
  }
  // A seed its records' emails stopped before the first write, past what the
  // org has left today, with the figures and the ways out the host found.
  if (code === 'SEED_EMAILS_EXCEEDED') {
    const { org, limit, emails, remaining, max, objects, senders } = payload;
    const names = (value: unknown): string[] | undefined =>
      Array.isArray(value) && value.every((v) => typeof v === 'string') ? value : undefined;
    const objectNames = names(objects);
    const senderNames = names(senders);
    if (
      typeof org !== 'string' ||
      (limit !== 'SingleEmail' && limit !== 'DailyWorkflowEmails') ||
      typeof emails !== 'number' ||
      typeof remaining !== 'number' ||
      typeof max !== 'number' ||
      !objectNames ||
      !senderNames
    ) {
      return undefined;
    }
    const list = (items: readonly string[]): string => listWords(items, (key) => i18n.t(key));
    // A scenario's counts are its pack's, set under Edit as JSON: told to set
    // an object to 0, its page had no field for it.
    const key =
      payload.scenario === true
        ? 'common.refusal.seedEmailsExceededScenario'
        : 'common.refusal.seedEmailsExceeded';
    return i18n.t(key, {
      org,
      limit: i18n.t(
        limit === 'SingleEmail' ? 'common.emailLimit.single' : 'common.emailLimit.workflow',
      ),
      emails,
      remaining,
      max,
      objects: list(objectNames),
      senders: list(senderNames.map((name) => i18n.t('common.quoted', { name }))),
    });
  }
  // A seed the user declined at its write question, asked for storage the org
  // would not say or for the API requests it would leave the org short of.
  if (code === 'SEED_WRITE_DECLINED') return i18n.t('common.refusal.seedWriteDeclined');
  if (code === 'GUARD_BLOCKED') {
    const said = message ?? '';
    const reason = said.startsWith(GUARD_BLOCKED_PREFIX)
      ? said.slice(GUARD_BLOCKED_PREFIX.length)
      : said;
    return i18n.t('common.refusal.guardBlocked', { reason });
  }
  if (code === 'GUARD_DECLINED') return i18n.t('common.refusal.guardDeclined');
  // A Sync, a backup or a restore whose request came a second time.
  if (code === 'SENT_TWICE') return i18n.t('common.refusal.sentTwice');
  // An export its disk refused, by why it did: the disk's words are English.
  if (code === 'SAVE_REFUSED') {
    const { why, path } = payload;
    return saveRefusedWords(
      { message: message ?? '', why, ...(typeof path === 'string' ? { path } : {}) },
      (key, vars) => i18n.t(key, vars),
    );
  }
  // Not the guard's, but worded in English the same way and shown as it came.
  if (code === 'TEMPLATE_NOT_FOUND') return i18n.t('common.refusal.templateNotFound');
  // The panel reads the rules again on any end of a run, and lists them.
  if (code === 'MASKING_RULES_CHANGED') return i18n.t('common.refusal.maskingRulesChanged');
  // A masking run that would leave values in clear, refused before it wrote:
  // the fields and the objects the host named, and what to do about them.
  const masking = maskingRefusalWords(code, payload, (key, options) => i18n.t(key, options));
  if (masking !== undefined) return masking;
  // One an error stopped part way: what it did, what is left and Resume.
  const stopped = maskingStoppedWords(payload, (key, options) => i18n.t(key, options));
  if (stopped !== undefined) return stopped;
  // A restore that waits for a call of a Sync run, or of a masking, the org may still be running.
  const held = restoreHeldText(code, message ?? '', (key, options) => i18n.t(key, options));
  if (held !== undefined) return held;
  // Autopilot asked before its module reached the host: the host's line is English.
  if (code === 'AUTOPILOT_NOT_READY') return i18n.t('common.refusal.autopilotNotReady');
  // An Autopilot run its write gate stopped before the first write: with the
  // figures it was refused on, when the host sent them.
  if (code === 'AUTOPILOT_STORAGE_EXCEEDED') {
    const { estimateMB, remainingMB, maxMB, org } = payload;
    return typeof estimateMB === 'number' &&
      typeof remainingMB === 'number' &&
      typeof maxMB === 'number' &&
      typeof org === 'string'
      ? i18n.t('common.refusal.autopilotStorageExceededFigures', {
          estimate: megabytes(estimateMB),
          remaining: megabytes(remainingMB),
          max: megabytes(maxMB),
          org,
        }) + storageCounted(payload)
      : i18n.t('common.refusal.autopilotStorageExceeded');
  }
  // A fit of an Autopilot plan the host could not make: the plan under
  // review stays as it was, and the host's reason is kept as it said it.
  if (code === 'AUTOPILOT_FIT_STORAGE_UNREAD' || code === 'AUTOPILOT_FIT_READ_REFUSED') {
    const reason = typeof payload.reason === 'string' ? payload.reason : (message ?? '');
    return i18n.t(
      code === 'AUTOPILOT_FIT_READ_REFUSED'
        ? 'common.refusal.autopilotFitReadRefused'
        : 'common.refusal.autopilotFitStorageUnread',
      { reason },
    );
  }
  if (code === 'AUTOPILOT_FIT_STALE') return i18n.t('common.refusal.autopilotFitStale');
  if (code === 'AUTOPILOT_NO_PLAN') return i18n.t('common.refusal.autopilotNoPlan');
  if (code === 'AUTOPILOT_WRITE_DECLINED') return i18n.t('common.refusal.autopilotWriteDeclined');
  // A second run asked for while one writes to the same target.
  if (code === 'AUTOPILOT_RUNNING') return i18n.t('common.refusal.autopilotRunning');
  // Backups of an org a backup or a restore is running on are not deleted.
  if (code === 'BACKUP_BUSY') return i18n.t('common.refusal.backupBusy');
  // Nor one a masking that stopped reads to go on, until its question accepts it.
  if (code === 'BACKUP_AWAITED') return i18n.t('common.refusal.backupAwaited');
  if (code === 'AUTOPILOT_CONFIRMATION_UNAVAILABLE') {
    return i18n.t('common.refusal.autopilotConfirmationUnavailable');
  }
  // A Sync run, simulation or save refused for a transform rule that names
  // no field, each such rule named by the host with its object.
  if (code === TRANSFORM_RULE_NO_FIELD) return transformNoFieldWords(payload.rules);
  // The same for a Regex replace rule whose pattern is no regular expression.
  // What is wrong with the pattern stays as JavaScript said it.
  if (code === TRANSFORM_RULE_BAD_PATTERN) return transformBadPatternWords(payload.rules);
  // A run asked to mute the target's automation that could not be: nothing
  // written, what a failure had assigned taken back, and the host said in
  // English why, and what the org would not take back.
  return muteRefusalWords(code, message, (key, options) => i18n.t(key, options));
}

/**
 * A Sync refusal for transform rules that name no field, each rule in the
 * interface language on its object, or `undefined` when the host named none.
 * The rules' names are kept in `common`, which every panel loads, as this
 * hook answers for every page: the Sync page's own names them the same.
 */
function transformNoFieldWords(rules: unknown): string | undefined {
  if (!Array.isArray(rules) || rules.length === 0) return undefined;
  const named: string[] = [];
  for (const rule of rules as unknown[]) {
    if (typeof rule !== 'object' || rule === null) return undefined;
    const { objectApiName, type } = rule as { objectApiName?: unknown; type?: unknown };
    if (typeof objectApiName !== 'string' || typeof type !== 'string') return undefined;
    const key = `common.transformTypes.${type}`;
    named.push(
      i18n.t('common.refusal.transformRuleOn', {
        rule: i18n.exists(key) ? i18n.t(key) : type,
        object: objectApiName,
      }),
    );
  }
  return i18n.t('common.refusal.transformNoField', {
    count: named.length,
    rules: listWords(named, (key) => i18n.t(key)),
  });
}

/**
 * A Sync refusal for Regex replace rules whose pattern is no regular
 * expression, each named on its object and field with its pattern, or
 * `undefined` when the host named none. Kept in `common`, as
 * {@link transformNoFieldWords} is.
 */
function transformBadPatternWords(rules: unknown): string | undefined {
  if (!Array.isArray(rules) || rules.length === 0) return undefined;
  const named: string[] = [];
  for (const rule of rules as unknown[]) {
    if (typeof rule !== 'object' || rule === null) return undefined;
    const { objectApiName, field, pattern, reason } = rule as Record<string, unknown>;
    if (
      typeof objectApiName !== 'string' ||
      typeof pattern !== 'string' ||
      typeof reason !== 'string'
    ) {
      return undefined;
    }
    named.push(
      i18n.t('common.refusal.transformPatternOn', {
        rule: i18n.t('common.transformTypes.regex_replace'),
        object: typeof field === 'string' ? `${objectApiName}.${field}` : objectApiName,
        pattern,
        reason,
      }),
    );
  }
  return i18n.t('common.refusal.transformBadPattern', {
    count: named.length,
    rules: listWords(named, (key) => i18n.t(key)),
  });
}

/**
 * What a handler's error says, in the interface language, and its code: by the
 * page it is sent to first, whose own refusals load with it. What an org said
 * is said without the statement it quotes.
 *
 * @param requestType - The request it answers, named when it says nothing.
 * @param errorType - The channel it came on.
 * @param payload - What it carries.
 */
export function handlerErrorWords(
  requestType: string,
  errorType: string,
  payload: { message?: unknown; code?: unknown; restoreBroken?: RestoreBroken } | undefined,
): { code: string | null; words: string } {
  // A restore that broke part way: what broke it, then what it told before.
  const { restoreBroken, ...error } = payload ?? {};
  if (restoreBroken) {
    const broke = handlerErrorWords(requestType, errorType, {
      ...error,
      message: restoreBroken.said,
    });
    const told = noticesWords(restoreBroken.notices, (key, options) => i18n.t(key, options));
    if (told.length === 0) return broke;
    const ended = /[.。!?]$/u.test(broke.words) ? broke.words : `${broke.words}.`;
    return { ...broke, words: [ended, ...told].join(' ') };
  }
  const code = typeof payload?.code === 'string' ? payload.code : null;
  const said = typeof payload?.message === 'string' ? payload.message : undefined;
  const carried = (payload ?? {}) as Record<string, unknown>;
  const words =
    saidByPage(errorType, code, carried) ??
    (code === 'RUN_CANCELLED' && STOPPED_DURING_THE_TAKE.has(errorType)
      ? i18n.t('errors.checkpointRefused.stopped')
      : guardRefusal(code, said, carried)) ??
    // What the page knows without the session's end, it says without it too.
    endedSessionWords(
      carried,
      (key, options) => i18n.t(key, options),
      (alone) => saidByPage(errorType, code, { ...carried, message: alone }),
    ) ??
    (said === undefined ? undefined : withoutItsStatement(said)) ??
    requestError('bridge.failed', { request: requestType });
  return { code, words };
}

/** What the extension says of a request, or of the scenario in it, that breaks a rule of its schema. */
const REFUSED_AS_IT_CAME: ReadonlySet<string> = new Set(['INVALID_PAYLOAD', 'SCENARIO_INVALID']);

/** Where a request the extension refused as it came breaks a rule, and which: absent of any other error. */
function payloadIssuesOf(
  code: string | null,
  payload: { issues?: unknown } | undefined,
): SchemaIssue[] | undefined {
  const issues = code !== null && REFUSED_AS_IT_CAME.has(code) ? payload?.issues : undefined;
  if (!Array.isArray(issues) || issues.length === 0) return undefined;
  return (issues as unknown[]).every(
    (issue) =>
      typeof (issue as SchemaIssue | null)?.path === 'string' &&
      typeof (issue as SchemaIssue).message === 'string',
  )
    ? (issues as SchemaIssue[])
    : undefined;
}

/**
 * What the extension refused of a request it did not start, in the interface
 * language. The words of its rules come with the first refusal: they are of
 * every module, and no page needs them to paint.
 */
async function refusedWords(issues: readonly SchemaIssue[]): Promise<string> {
  const { loadSchemaIssues } = await import('../utils/schemaIssuesLoader');
  const { refusedPayloadWords } = await loadSchemaIssues();
  return refusedPayloadWords(i18n.t, issues);
}

/**
 * Say a handler's error in the interface language: at once, or as soon as the
 * words of a refusal no page knows by its code have come.
 *
 * @param requestType - The request it answers.
 * @param errorType - The channel it came on.
 * @param payload - What it carries.
 * @param say - Told the words, and the code of the error.
 */
export function sayHandlerError(
  requestType: string,
  errorType: string,
  payload: { message?: unknown; code?: unknown; issues?: unknown } | undefined,
  say: (words: string, code: string | null) => void,
): void {
  const { code, words } = handlerErrorWords(requestType, errorType, payload);
  const said = payload?.message;
  const asItCame = (): void => say(words, code);
  const issues = i18n.isInitialized ? payloadIssuesOf(code, payload) : undefined;
  if (issues) void refusedWords(issues).then((worded) => say(worded, code), asItCame);
  else if (typeof said === 'string' && words === withoutItsStatement(said) && notInEnglish())
    void refusalSaid(words).then((worded) => say(worded, code), asItCame);
  else asItCame();
}

/**
 * Return value of the useMessageResponse hook.
 */
export interface MessageResponseHandler<T> {
  /** Start listening for a response to the given message ID. Returns a cleanup function. */
  listen: (messageId: string) => () => void;
  /** Response data, or null if not yet received. */
  data: T | null;
  /** Whether a response is currently being awaited. */
  loading: boolean;
  /** Error message if the request timed out. */
  error: string | null;
  /**
   * The code the handler's error carried (`payload.code`), or null: no error,
   * one with no code, a timeout or a rejection at the bridge. Lets a page key
   * off the kind of refusal rather than its English. The wait for a run that
   * goes on once it ends (`runOutlivesWait`) ends under
   * {@link RUN_OUTLIVED_WAIT}: the run is not known to have failed.
   */
  errorCode: string | null;
  /** What the handler's error carried, for a page that words it itself; null as `errorCode` is. */
  errorPayload: Record<string, unknown> | null;
  /** Whether the response has been waiting longer than 10 seconds without a reply. */
  timedOut: boolean;
  /** Manually set the loading state. */
  setLoading: (loading: boolean) => void;
  /** Manually set the error state. */
  setError: (error: string | null) => void;
  /** Reset all state (data, loading, error, timedOut) back to idle. */
  reset: () => void;
}

/**
 * Shared hook that encapsulates the listen-for-response pattern used by
 * both `useBridgeQuery` and `useBridgeMutation`.
 *
 * Manages:
 * - `mountedRef` tracking to prevent state updates after unmount
 * - `activeRequestId` tracking to ignore stale responses
 * - `setTimeout` for configurable timeout
 * - `window.addEventListener('message', ...)` with response-type matching
 * - Cleanup of timer and event listener
 *
 * @param options - Configuration for request type, response type, timeout and label.
 */
export function useMessageResponse<T>(
  options: UseMessageResponseOptions,
): MessageResponseHandler<T> {
  const {
    requestType,
    responseType,
    timeoutMs,
    errorType,
    acceptUncorrelated = false,
    runOutlivesWait = false,
  } = options;

  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [errorPayload, setErrorPayload] = useState<Record<string, unknown> | null>(null);
  const [timedOut, setTimedOut] = useState(false);

  const mountedRef = useRef(true);
  const activeRequestId = useRef<string | null>(null);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (feedbackTimerRef.current !== null) {
        clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  const listen = useCallback(
    (messageId: string): (() => void) => {
      activeRequestId.current = messageId;
      setTimedOut(false);
      setErrorCode(null);
      setErrorPayload(null);

      // Start feedback timer — sets timedOut after 10s if still waiting
      if (feedbackTimerRef.current !== null) {
        clearTimeout(feedbackTimerRef.current);
      }
      feedbackTimerRef.current = setTimeout(() => {
        if (mountedRef.current && activeRequestId.current === messageId) {
          setTimedOut(true);
        }
      }, FEEDBACK_TIMEOUT_MS);

      const timer = setTimeout(() => {
        if (mountedRef.current && activeRequestId.current === messageId) {
          setLoading(false);
          // A run waited on that may still write is not a failed one: the page
          // keeps it in view rather than offer to start it again.
          setErrorCode(runOutlivesWait ? RUN_OUTLIVED_WAIT : REQUEST_TIMED_OUT);
          setError(
            runOutlivesWait
              ? requestError('bridge.runOutlivedWait', {
                  request: requestType,
                  hours: Math.round(timeoutMs / 3_600_000),
                })
              : requestError('bridge.timedOut', {
                  request: requestType,
                  seconds: Math.round(timeoutMs / 1000),
                }),
          );
          activeRequestId.current = null;
        }
      }, timeoutMs);

      function listener(event: MessageEvent): void {
        // SECURITY: Validate origin — only accept messages from the VSCode
        // webview host. In VSCode webviews the origin is 'vscode-webview://...'
        // or may be empty in some environments (e.g., tests).
        if (event.origin && !event.origin.startsWith('vscode-webview://')) {
          return;
        }
        const eventData = event.data as BaseMessage | undefined;
        if (!eventData || eventData.type !== responseType) {
          return;
        }

        // A response carrying a correlationId must carry ours. One carrying
        // none is a broadcast, not our answer, and is only accepted when the
        // caller asked for the pushes: handler responses are always correlated
        // (`buildResponse` takes a typed origin), while some messages of a
        // response type are pushed with no request behind them —
        // `ai:status:response` whenever the AI wiring changes.
        if (eventData.correlationId ? eventData.correlationId !== messageId : !acceptUncorrelated) {
          return;
        }

        if (!mountedRef.current || activeRequestId.current !== messageId) {
          return;
        }

        clearTimeout(timer);
        if (feedbackTimerRef.current !== null) {
          clearTimeout(feedbackTimerRef.current);
          feedbackTimerRef.current = null;
        }
        activeRequestId.current = null;

        const responsePayload = (eventData as BaseMessage & { payload: T }).payload;
        setData(responsePayload);
        setLoading(false);
        // Clears any provisional error claimed off the uncorrelated error
        // channel (see below): this request's own answer is the last word.
        setError(null);
        setErrorCode(null);
        setErrorPayload(null);
        setTimedOut(false);
      }

      window.addEventListener('message', listener);

      // Error channel: handlers reply on `<domain>:error` when the request
      // fails server-side. Same origin and correlation rules as the success
      // channel; without this the user only saw the generic timeout.
      let removeErrorListener: (() => void) | undefined;
      if (errorType) {
        const errorListener = (event: MessageEvent): void => {
          if (event.origin && !event.origin.startsWith('vscode-webview://')) {
            return;
          }
          const eventData = event.data as
            | (BaseMessage & { payload?: { message?: unknown; code?: unknown } })
            | undefined;
          if (!eventData || eventData.type !== errorType) {
            return;
          }
          // An error names the request it answers, or it is not ours. Handler
          // errors are correlated at the source — `sendHandlerError` takes a
          // typed origin — so one without a correlationId cannot be attributed,
          // and claiming it is how a long sync showed another request's failure.
          if (eventData.correlationId !== messageId) {
            return;
          }
          if (!mountedRef.current || activeRequestId.current !== messageId) {
            return;
          }

          clearTimeout(timer);
          if (feedbackTimerRef.current !== null) {
            clearTimeout(feedbackTimerRef.current);
            feedbackTimerRef.current = null;
          }
          activeRequestId.current = null;

          sayHandlerError(requestType, errorType, eventData.payload, (said, code) => {
            // A request sent while the words came is the one now waited on.
            if (!mountedRef.current || activeRequestId.current !== null) return;
            setErrorCode(code);
            setErrorPayload(eventData.payload ?? null);
            setError(said);
            setLoading(false);
            setTimedOut(false);
          });
        };
        window.addEventListener('message', errorListener);
        removeErrorListener = () => window.removeEventListener('message', errorListener);
      }

      // Envelope-level rejection: the broker dropped the message before any
      // handler saw it, so no `<domain>:error` will ever arrive and the request
      // would otherwise sit out its full timeout and show the raw timeout
      // string. Matched on correlationId ONLY — bridge:error is a broadcast,
      // and any rule that claims it by timing gives every concurrent hook the
      // wrong verdict.
      const bridgeErrorListener = (event: MessageEvent): void => {
        if (event.origin && !event.origin.startsWith('vscode-webview://')) {
          return;
        }
        const eventData = event.data as
          | (BaseMessage & { payload?: { reason?: unknown } })
          | undefined;
        if (!eventData || eventData.type !== 'bridge:error') {
          return;
        }
        if (eventData.correlationId !== messageId) {
          return;
        }
        if (!mountedRef.current || activeRequestId.current !== messageId) {
          return;
        }

        clearTimeout(timer);
        if (feedbackTimerRef.current !== null) {
          clearTimeout(feedbackTimerRef.current);
          feedbackTimerRef.current = null;
        }
        activeRequestId.current = null;

        setError(requestError('bridge.rejected', { request: requestType }));
        setLoading(false);
        setTimedOut(false);
      };
      window.addEventListener('message', bridgeErrorListener);

      return () => {
        clearTimeout(timer);
        if (feedbackTimerRef.current !== null) {
          clearTimeout(feedbackTimerRef.current);
          feedbackTimerRef.current = null;
        }
        window.removeEventListener('message', listener);
        window.removeEventListener('message', bridgeErrorListener);
        removeErrorListener?.();
      };
    },
    [requestType, responseType, timeoutMs, errorType, acceptUncorrelated, runOutlivesWait],
  );

  const reset = useCallback(() => {
    activeRequestId.current = null;
    if (feedbackTimerRef.current !== null) {
      clearTimeout(feedbackTimerRef.current);
      feedbackTimerRef.current = null;
    }
    setData(null);
    setLoading(false);
    setError(null);
    setErrorCode(null);
    setErrorPayload(null);
    setTimedOut(false);
  }, []);

  return {
    listen,
    data,
    loading,
    error,
    errorCode,
    errorPayload,
    timedOut,
    setLoading,
    setError,
    reset,
  };
}
