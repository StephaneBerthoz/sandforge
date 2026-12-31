import { saysRunFileStop } from '@sandforge/shared';
import { runFileStopWords } from '../../utils/runFileStop';
import { formatNumber, roundedUpMegabytes } from '../../utils/formatters';
import { storageCountedWords } from '../../utils/storageCounted';
import { withColon, semicolon } from '../../i18n/typography';

/** A `frozen:*:error` payload: the host's English, its code, and what it names beside them. */
export interface FrozenErrorPayload {
  message?: string;
  code?: string;
  /** The rules file the extraction looked for, with `RULES_MISSING`. */
  rulesPath?: unknown;
  /** The folder refused for the repository that holds it, with `SAS_PATH_REFUSED`. */
  path?: unknown;
  /** That repository. */
  repo?: unknown;
  /** Of a sas refused so, the loads it keeps whose records are still in an org. */
  loadsLeft?: unknown;
  /** Set when what that sas keeps could not be read. */
  loadsUnread?: unknown;
  /** The entry guard that refused a load, with `GUARD_REFUSED`. */
  guard?: unknown;
  /** The org that guard refused. */
  orgId?: unknown;
  /** The records a selection measured, with `BUDGET_EXCEEDED`. */
  total?: unknown;
  /** The budget they went past. */
  budgetMax?: unknown;
  /** The heaviest objects, each with its count, named as the host names them. */
  heaviest?: unknown;
  /** What the configuration has to declare for a load, as the host says each, with `LOAD_CONFIG`. */
  gaps?: unknown;
  /**
   * What else a preview found a load would be refused for, with `LOAD_CONFIG`:
   * each refusal's code and English, and what it names beside them.
   */
  refusedBeside?: unknown;
  /** The records a removal left of the last load, with `LOAD_REMOVED`. */
  left?: unknown;
  /** The records a load stopped had written, with `LOAD_CANCELLED`. */
  written?: unknown;
  /** The calls of that load no answer came for: the org may hold their rows. */
  mayHaveBeenWritten?: unknown;
  /** The sas a verification read, with `SAS_CHANGED`. */
  sasDir?: unknown;
  /** The sas the last load wrote to. */
  loadSas?: unknown;
  /** Whether `sasDir` names another sas than the load's. */
  sasMoved?: unknown;
  /** Whether the load's sas still holds its counting contract. */
  contractThere?: unknown;
  /** Production Guard's decision, with `GUARD_REFUSED` and the guard `guard-refused`. */
  decision?: unknown;
  /** Why it refused, in the user's words. */
  reason?: unknown;
  /** The record types a load could not tell apart, with `LOAD_CONFIG`. */
  recordTypesUntold?: unknown;
  /** The identity key no record can be looked up by, with `LOAD_CONFIG`. */
  uncomparableKey?: unknown;
  /** What a load's gate found of the emails, with `EMAILS_NOT_ACCEPTED` and `FROZEN_EMAILS_EXCEEDED`. */
  emails?: unknown;
  /** What a load's question found the target runs as it writes, with `AUTOMATION_NOT_ACCEPTED`. */
  automation?: unknown;
  /** What a load's gate counted of the API requests, with `API_BUDGET_EXCEEDED`. */
  apiRequests?: unknown;
  /** What a load's gate measured of the data storage, with `FROZEN_STORAGE_EXCEEDED`. */
  storage?: unknown;
  /** The minutes an extraction was given, with `EXTRACT_TIMEOUT`. */
  minutes?: unknown;
  /** The org the selection kept was made in, with `SELECTION_OF_ANOTHER_SOURCE`. */
  selectionOrgId?: unknown;
  /** The root object it was made of, when that is what differs. */
  selectionObject?: unknown;
  /** The root object the configuration names now. */
  rootObject?: unknown;
  /** The root records the selection kept, with `SELECTION_ROOTS_GONE`. */
  roots?: unknown;
  /** The objects whose files are missing or short, with `DATASET_INCOMPLETE`: `Case 0/12`. */
  objects?: unknown;
  /** The tier of the org an entry guard refused, with `GUARD_REFUSED`. */
  tier?: unknown;
  /** What a replay's refusal names — its checkpoint, the other org, the figures —, with `REPLAY_*`. */
  params?: unknown;
}

/**
 * What a run of the Frozen load is to the person: a load of the project's
 * dataset, or a replay of a checkpoint into another org, which goes through
 * the same load and is said in its own words — no "dataset" leaves a replay.
 */
export type FrozenRun = 'load' | 'replay';

/** Whether a value is a list of words the host sent. */
function isWords(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((word) => typeof word === 'string');
}

/**
 * The rows of the calls no answer came for, by object, `Account: 2, Contact:
 * 200`: what the org may hold of a load stopped that is known to have written
 * nothing. Undefined when each call was answered.
 */
function unansweredCalls(payload: FrozenErrorPayload): string | undefined {
  if (!Array.isArray(payload.mayHaveBeenWritten)) return undefined;
  const calls = payload.mayHaveBeenWritten.flatMap((call: unknown): string[] => {
    const { objectApiName, rows } = (call ?? {}) as Record<string, unknown>;
    return typeof objectApiName === 'string' && typeof rows === 'number'
      ? [`${withColon(objectApiName)} ${formatNumber(rows)}`]
      : [];
  });
  return calls.length > 0 ? calls.join(', ') : undefined;
}

/** A selection made in another org, or of another root object, than the step reads. */
function anotherSourceWords(
  payload: FrozenErrorPayload,
  t: (key: string, options?: Record<string, unknown>) => string,
  aliasOf: (orgId: string) => string,
): string | undefined {
  if (typeof payload.selectionOrgId === 'string') {
    const org = aliasOf(payload.selectionOrgId);
    return `${t('frozen.refusal.selectionOfAnotherOrg.explanation', { org })} ${t(
      'frozen.refusal.selectionOfAnotherOrg.action',
      { org },
    )}`;
  }
  if (typeof payload.selectionObject !== 'string' || typeof payload.rootObject !== 'string') {
    return undefined;
  }
  return `${t('frozen.refusal.selectionOfAnotherObject.explanation', {
    selected: payload.selectionObject,
    rootObject: payload.rootObject,
  })} ${t('frozen.refusal.selectionOfAnotherObject.action')}`;
}

/**
 * A Frozen error the page words itself, in the interface language, or
 * `undefined` to show the host's message: what stops a first run — no
 * configuration saved (`CONFIG_MISSING`), no rules file where the extraction
 * reads it (`RULES_MISSING`), a load refused because its target is the org the
 * dataset was extracted from (`GUARD_REFUSED`, guard `source-is-target`) — one
 * refused for the checkpoint it was to take first (`CHECKPOINT_REFUSED`), and
 * every other refusal SandForge itself makes, each named by its code.
 *
 * The host words them in English for its log and the command line. Shown as
 * they were, a first-time user read "frozen:config:save: coverage axes, …"
 * before saving, "it is the source of truth (object.field → generator)" with
 * no rules file, and "manifest source.orgId" on the first load the Load tab
 * offered, in every locale. Each now says what to click.
 *
 * So are a load the user stopped (`LOAD_CANCELLED`), a verification of a sas
 * moved or emptied since the load (`SAS_CHANGED`), Production Guard's answer
 * to a load, and a removal a card read before another one met
 * (`ALREADY_REMOVED`, `NOTHING_TO_REMOVE`), as did the word on a call
 * settled since (`CALL_SETTLED`): each showed the host's English in
 * every locale.
 *
 * What is left to the host's words is said by its sentence, when it is one of
 * SandForge's (`refusalSaid`): a reload that would leave records, a call an
 * earlier load left open. The rest is not SandForge's to say: a step that
 * failed (`LOAD_ERROR`, `EXTRACT_ERROR`, …) carries what the org or the disk
 * answered.
 *
 * A replay of a checkpoint (`run` `replay`) is said in its own words, every
 * refusal of its own (`REPLAY_*`) by what it names and the box that lifts
 * it; a refusal it has no words for keeps the host's, which say "replay".
 *
 * @param t - Translates a key in the interface language.
 * @param aliasOf - The name the panel gives an org, by its registered id.
 * @param run - What the run is to the person: a load, unless a replay.
 */
export function frozenErrorWords(
  payload: FrozenErrorPayload | undefined,
  t: (key: string, options?: Record<string, unknown>) => string,
  aliasOf: (orgId: string) => string,
  run: FrozenRun = 'load',
): string | undefined {
  if (payload?.code === 'RUN_FILE_UNWRITTEN') return journalRefusedWords(payload.message, t, run);
  if (run === 'replay') return replayErrorWords(payload, t, aliasOf);
  switch (payload?.code) {
    case 'CONFIG_MISSING':
      return `${t('frozen.refusal.configMissing.explanation')} ${t('frozen.refusal.configMissing.action')}`;
    case 'RULES_MISSING':
      return typeof payload.rulesPath === 'string'
        ? `${t('frozen.refusal.rulesMissing.explanation', { path: payload.rulesPath })} ${t(
            'frozen.refusal.rulesMissing.action',
          )}`
        : undefined;
    case 'CHECKPOINT_REFUSED':
      // The load's error names no reason of the take: its log does.
      return `${t('frozen.refusal.checkpointRefused.explanation')} ${t(
        'frozen.refusal.checkpointRefused.action',
      )}`;
    case 'GUARD_REFUSED':
      return guardWords(payload, t, aliasOf);
    case 'SELECTION_MISSING':
      return `${t('frozen.refusal.selectionMissing.explanation')} ${t('frozen.refusal.selectionMissing.action')}`;
    case 'SELECTION_EMPTY':
      return `${t('frozen.refusal.selectionEmpty.explanation')} ${t('frozen.refusal.selectionEmpty.action')}`;
    case 'SELECTION_OF_ANOTHER_SOURCE':
      return anotherSourceWords(payload, t, aliasOf);
    case 'SELECTION_ROOTS_GONE':
      return typeof payload.roots === 'number'
        ? `${t('frozen.refusal.selectionRootsGone.explanation', { roots: payload.roots })} ${t(
            'frozen.refusal.selectionRootsGone.action',
          )}`
        : undefined;
    case 'DATASET_INCOMPLETE':
      return typeof payload.objects === 'string'
        ? `${t('frozen.refusal.datasetIncomplete.explanation', { objects: payload.objects })} ${t(
            'frozen.refusal.datasetIncomplete.action',
          )}`
        : undefined;
    case 'CONTROL_FAILED':
      return `${t('frozen.refusal.controlFailed.explanation')} ${t('frozen.refusal.controlFailed.action')}`;
    case 'SALT_MISSING':
      return `${t('frozen.refusal.saltMissing.explanation')} ${t('frozen.refusal.saltMissing.action')}`;
    case 'SAS_PATH_REFUSED':
      // Named by the steps that add to the sas or write the dataset.
      return [
        typeof payload.path === 'string' && typeof payload.repo === 'string'
          ? t('frozen.refusal.sasPathRefused.named', { path: payload.path, repo: payload.repo })
          : t('frozen.refusal.sasPathRefused.explanation'),
        // What an earlier version loaded from it stays there: a load from the
        // folder named next would not replace it.
        ...(typeof payload.loadsLeft === 'number' && payload.loadsLeft > 0
          ? [t('frozen.refusal.sasPathRefused.keptLoads', { count: payload.loadsLeft })]
          : payload.loadsUnread === true
            ? [t('frozen.refusal.sasPathRefused.keptUnread')]
            : []),
        t('frozen.refusal.sasPathRefused.action'),
      ].join(' ');
    case 'BUDGET_EXCEEDED':
      return budgetWords(payload, t);
    case 'NO_LOAD':
      return `${t('frozen.refusal.noLoad.explanation')} ${t('frozen.refusal.noLoad.action')}`;
    case 'NOT_RECORDED':
      return `${t('frozen.refusal.notRecorded.explanation')} ${t('frozen.refusal.notRecorded.action')}`;
    case 'LOAD_CHANGED':
      return `${t('frozen.refusal.loadChanged.explanation')} ${t('frozen.refusal.loadChanged.action')}`;
    case 'LOAD_JOB_ENDED':
      return `${t('frozen.refusal.loadJobEnded.explanation')} ${t('frozen.refusal.loadJobEnded.action')}`;
    case 'JOB_UNDERWAY':
      return `${t('frozen.refusal.jobUnderway.explanation')} ${t('frozen.refusal.jobUnderway.action')}`;
    case 'TARGET_REFRESHED':
      return `${t('frozen.refusal.targetRefreshed.explanation')} ${t('frozen.refusal.targetRefreshed.action')}`;
    case 'LOAD_STOPPED':
      return `${t('frozen.refusal.loadStopped.explanation')} ${t('frozen.refusal.loadStopped.action')}`;
    case 'LOAD_REMOVED':
      return typeof payload.left === 'number' && payload.left > 0
        ? `${t('frozen.refusal.loadRemoved.partExplanation', { left: payload.left })} ${t(
            'frozen.refusal.loadRemoved.partAction',
          )}`
        : `${t('frozen.refusal.loadRemoved.explanation')} ${t('frozen.refusal.loadRemoved.action')}`;
    case 'LOAD_CONFIG':
      return isWords(payload.gaps)
        ? `${t('frozen.refusal.loadConfig.explanation')} ${t('frozen.refusal.loadConfig.action', {
            gaps: payload.gaps.join(semicolon()),
          })}`
        : (recordTypesWords(payload.recordTypesUntold, t) ??
            uncomparableKeyWords(payload.uncomparableKey, t));
    case 'TIMEOUT':
      return `${t('frozen.refusal.timeout.explanation')} ${t('frozen.refusal.timeout.action')}`;
    // Out of time, an extraction would be again: it reads the same roots.
    case 'EXTRACT_TIMEOUT':
      return typeof payload.minutes === 'number'
        ? `${t('frozen.refusal.extractTimeout.explanation', { minutes: payload.minutes })} ${t(
            'frozen.refusal.extractTimeout.action',
          )}`
        : undefined;
    case 'LOAD_CANCELLED':
      return loadCancelledWords(payload, t);
    case 'SAS_CHANGED':
      return sasChangedWords(payload, t);
    // Met by a card read before another panel or the command line removed
    // the load, or found nothing left to take: the card is read again.
    case 'ALREADY_REMOVED':
      return `${t('frozen.refusal.alreadyRemoved.explanation')} ${t('frozen.refusal.alreadyRemoved.action')}`;
    case 'NOTHING_TO_REMOVE':
      return `${t('frozen.refusal.nothingToRemove.explanation')} ${t('frozen.refusal.nothingToRemove.action')}`;
    // The word on a call another window, or the command line, settled first.
    case 'CALL_SETTLED':
      return `${t('frozen.refusal.callSettled.explanation')} ${t('frozen.refusal.callSettled.action')}`;
    // That word, given while a removal of the load runs.
    case 'REMOVAL_RUNNING':
      return `${t('frozen.refusal.removalRunning.explanation')} ${t('frozen.refusal.removalRunning.action')}`;
    case 'EMAILS_NOT_ACCEPTED':
    case 'FROZEN_EMAILS_EXCEEDED':
      return emailsWords(payload, t, aliasOf);
    case 'AUTOMATION_NOT_ACCEPTED':
      return automationWords(payload, t, aliasOf);
    case 'API_BUDGET_EXCEEDED':
      return apiBudgetWords(payload, t, aliasOf);
    case 'FROZEN_STORAGE_EXCEEDED':
      return storageWords(payload, t, aliasOf);
    default:
      return undefined;
  }
}

/**
 * A load, or a replay, its own journal stopped: the call that was not sent and
 * why, which the first line of the host's message holds, then what to do.
 */
function journalRefusedWords(
  message: string | undefined,
  t: (key: string, options?: Record<string, unknown>) => string,
  run: FrozenRun,
): string | undefined {
  const [said] = (message ?? '').split('\n');
  if (!said || !saysRunFileStop(said)) return undefined;
  return `${runFileStopWords(t, said)} ${t(
    run === 'replay' ? 'common.runFileStop.wayOut' : 'frozen.refusal.loadJournalRefused.action',
  )}`;
}

/**
 * What a load's gate on the data storage took off what the target says it
 * has left, as the gates of the other modules say it: what runs from this
 * machine wrote to it that it has not counted yet. Said with the figures
 * alone, "0.5 MB, and UAT has 5 MB left of 5 MB" read as a refusal made in
 * error. Nothing when the gate took nothing off.
 */
function storageTakenOffWords(
  storage: unknown,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  return storageCountedWords(storage, t, roundedUpMegabytes);
}

/**
 * A load its gate refused for the data storage its records take past what
 * the target has left, nothing written, with the figures it measured and the
 * ways out of a dataset loaded whole: a pilot, a smaller dataset. A pilot,
 * held to its root folder (`storage.pilot`), has no pilot for a way out.
 */
function storageWords(
  payload: FrozenErrorPayload,
  t: (key: string, options?: Record<string, unknown>) => string,
  aliasOf: (orgId: string) => string,
): string | undefined {
  if (typeof payload.orgId !== 'string') return undefined;
  const storage = payload.storage as Record<string, unknown> | undefined;
  if (
    typeof storage !== 'object' ||
    storage === null ||
    typeof storage.estimateMB !== 'number' ||
    typeof storage.remainingMB !== 'number' ||
    typeof storage.maxMB !== 'number'
  ) {
    return undefined;
  }
  const org = aliasOf(payload.orgId);
  const figures = {
    org,
    estimate: roundedUpMegabytes(storage.estimateMB),
    remaining: formatNumber(storage.remainingMB),
    max: formatNumber(storage.maxMB),
  };
  const takenOff = storageTakenOffWords(storage, t);
  if (storage.pilot === true) {
    return (
      `${t('frozen.refusal.storageExceeded.explanationPilot', figures)}${takenOff} ` +
      t('frozen.refusal.storageExceeded.actionPilot', { org })
    );
  }
  const explanation =
    typeof storage.freedMB === 'number'
      ? t('frozen.refusal.storageExceeded.explanationReload', {
          ...figures,
          freed: roundedUpMegabytes(storage.freedMB),
        })
      : t('frozen.refusal.storageExceeded.explanation', figures);
  return `${explanation}${takenOff} ${t('frozen.refusal.storageExceeded.action', { org })}`;
}

/**
 * A load its gate refused for the API requests it takes past what the target
 * has left today, nothing written, with the figures it counted. The host's
 * sentence says "write fewer records", which a dataset loaded whole cannot.
 */
function apiBudgetWords(
  payload: FrozenErrorPayload,
  t: (key: string, options?: Record<string, unknown>) => string,
  aliasOf: (orgId: string) => string,
): string | undefined {
  if (typeof payload.orgId !== 'string') return undefined;
  const api = payload.apiRequests as Record<string, unknown> | undefined;
  if (
    typeof api !== 'object' ||
    api === null ||
    typeof api.estimate !== 'number' ||
    typeof api.remaining !== 'number' ||
    typeof api.max !== 'number'
  ) {
    return undefined;
  }
  return `${t('frozen.refusal.apiBudgetExceeded.explanation', {
    org: aliasOf(payload.orgId),
    estimate: api.estimate,
    remaining: api.remaining,
    max: api.max,
  })} ${t('frozen.refusal.apiBudgetExceeded.action')}`;
}

/** How each kind of automation is named, with its name. */
const AUTOMATION_KIND_KEYS: Readonly<Record<string, string>> = {
  flow: 'orgAutomation.flow',
  trigger: 'orgAutomation.trigger',
  process: 'orgAutomation.process',
  workflowRule: 'orgAutomation.workflowRule',
};

/**
 * A load refused for what the target runs as it writes, nothing written:
 * the box not ticked. The host's sentence names `--accept-automation`, which
 * no page has. A refusal of a load whose question names nothing — a removal's
 * of the same code — keeps the host's words.
 */
function automationWords(
  payload: FrozenErrorPayload,
  t: (key: string, options?: Record<string, unknown>) => string,
  aliasOf: (orgId: string) => string,
): string | undefined {
  if (typeof payload.orgId !== 'string') return undefined;
  const automation = payload.automation as { firing?: unknown; unread?: unknown } | undefined;
  if (typeof automation !== 'object' || automation === null) return undefined;
  const org = aliasOf(payload.orgId);
  const firing = Array.isArray(automation.firing)
    ? (automation.firing as Array<Record<string, unknown>>).filter(
        (entry) =>
          typeof entry.objectApiName === 'string' &&
          typeof entry.name === 'string' &&
          typeof entry.kind === 'string' &&
          AUTOMATION_KIND_KEYS[entry.kind] !== undefined,
      )
    : [];
  const named = firing
    .map(
      (entry) =>
        `${String(entry.objectApiName)} — ${t(AUTOMATION_KIND_KEYS[String(entry.kind)], {
          name: entry.name,
        })}`,
    )
    .join(semicolon());
  const explanation =
    named !== ''
      ? t('frozen.refusal.automationNotAccepted.explanation', { org, named })
      : t('frozen.refusal.automationNotAccepted.explanationUnread', { org });
  return `${explanation} ${t('frozen.refusal.automationNotAccepted.action', { org })}`;
}

/**
 * A load its gate on the emails refused, nothing written: the org delivers
 * them without the box ticked, or they go past what it has left today. The
 * host's sentence names `--accept-emails`, which no page has.
 */
function emailsWords(
  payload: FrozenErrorPayload,
  t: (key: string, options?: Record<string, unknown>) => string,
  aliasOf: (orgId: string) => string,
): string | undefined {
  if (typeof payload.orgId !== 'string') return undefined;
  const org = aliasOf(payload.orgId);
  if (payload.code === 'EMAILS_NOT_ACCEPTED') {
    return `${t('frozen.refusal.emailsNotAccepted.explanation', { org })} ${t(
      'frozen.refusal.emailsNotAccepted.action',
      { org },
    )}`;
  }
  const counted = (payload.emails as { counted?: unknown } | undefined)?.counted;
  const over = Array.isArray(counted)
    ? (counted as Array<Record<string, unknown>>).find((count) => count.verdict === 'exceeds')
    : undefined;
  if (!over || typeof over.emails !== 'number') return undefined;
  return `${t('frozen.refusal.emailsExceeded.explanation', {
    org,
    limit: t(
      over.limit === 'SingleEmail' ? 'common.emailLimit.single' : 'common.emailLimit.workflow',
    ),
    emails: over.emails,
    remaining: typeof over.remaining === 'number' ? over.remaining : 0,
    max: typeof over.max === 'number' ? over.max : 0,
  })} ${t('frozen.refusal.emailsExceeded.action')}`;
}

/** A load the user stopped, with what it had written by then; undefined when the host did not say. */
function loadCancelledWords(
  payload: FrozenErrorPayload,
  t: (key: string, options?: Record<string, unknown>) => string,
): string | undefined {
  if (typeof payload.written !== 'number') return undefined;
  if (payload.written > 0) {
    return `${t('frozen.refusal.loadCancelled.wroteExplanation', { records: payload.written })} ${t(
      'frozen.refusal.loadCancelled.wroteAction',
    )}`;
  }
  const calls = unansweredCalls(payload);
  return calls !== undefined
    ? `${t('frozen.refusal.loadCancelled.unansweredExplanation', { calls })} ${t(
        'frozen.refusal.loadCancelled.unansweredAction',
      )}`
    : `${t('frozen.refusal.loadCancelled.explanation')} ${t('frozen.refusal.loadCancelled.action')}`;
}

/** A verification refused for a sas other than the last load's, by the folders the host names. */
function sasChangedWords(
  payload: FrozenErrorPayload,
  t: (key: string, options?: Record<string, unknown>) => string,
): string | undefined {
  const { sasDir, loadSas } = payload;
  if (typeof sasDir !== 'string' || typeof loadSas !== 'string') return undefined;
  if (payload.sasMoved !== true) {
    return `${t('frozen.refusal.sasChanged.emptiedExplanation', { sas: sasDir })} ${t(
      'frozen.refusal.sasChanged.emptiedAction',
    )}`;
  }
  return payload.contractThere === true
    ? `${t('frozen.refusal.sasChanged.otherExplanation', { sas: sasDir, loadSas })} ${t(
        'frozen.refusal.sasChanged.otherAction',
      )}`
    : `${t('frozen.refusal.sasChanged.movedExplanation', { sas: sasDir, loadSas })} ${t(
        'frozen.refusal.sasChanged.movedAction',
        { loadSas },
      )}`;
}

/** Two record types a load could not tell apart, named as the host names them; undefined without them. */
function recordTypesWords(
  untold: unknown,
  t: (key: string, options?: Record<string, unknown>) => string,
): string | undefined {
  if (typeof untold !== 'object' || untold === null) return undefined;
  const { reason, objectApiName, name, recordTypes } = untold as Record<string, unknown>;
  if (typeof objectApiName !== 'string' || typeof name !== 'string' || !isWords(recordTypes)) {
    return undefined;
  }
  const named = { object: objectApiName, name, recordTypes: recordTypes.join(', ') };
  if (reason === 'label') {
    return `${t('frozen.refusal.recordTypeLabel.explanation', named)} ${t(
      'frozen.refusal.recordTypeLabel.action',
    )}`;
  }
  if (reason === 'namespace') {
    return `${t('frozen.refusal.recordTypeNamespace.explanation', named)} ${t(
      'frozen.refusal.recordTypeNamespace.action',
    )}`;
  }
  return undefined;
}

/** An identity key of a type no record can be looked up by, as the host names it; undefined without it. */
function uncomparableKeyWords(
  key: unknown,
  t: (key: string, options?: Record<string, unknown>) => string,
): string | undefined {
  if (typeof key !== 'object' || key === null) return undefined;
  const { objectApiName, field, type } = key as Record<string, unknown>;
  if (typeof objectApiName !== 'string' || typeof field !== 'string' || typeof type !== 'string') {
    return undefined;
  }
  return `${t('frozen.refusal.uncomparableKey.explanation', { object: objectApiName, field, type })} ${t(
    'frozen.refusal.uncomparableKey.action',
    { object: objectApiName },
  )}`;
}

/** What refused a load at its entry, by the guard the host names; undefined when it names too little. */
function guardWords(
  payload: FrozenErrorPayload,
  t: (key: string, options?: Record<string, unknown>) => string,
  aliasOf: (orgId: string) => string,
): string | undefined {
  if (payload.guard === 'empty-dataset') {
    return `${t('frozen.refusal.emptyDataset.explanation')} ${t('frozen.refusal.emptyDataset.action')}`;
  }
  // Production Guard's, said as every module's page says it: declined at its
  // question, or refused for a reason the guard gives in the user's words.
  // Given no decision — refused once batches went through — the host's words
  // stay, which name what the load wrote.
  if (payload.guard === 'guard-refused') {
    if (payload.decision === 'declined') return t('common.refusal.guardDeclined');
    return payload.decision === 'refused' && typeof payload.reason === 'string'
      ? t('common.refusal.guardBlocked', { reason: payload.reason })
      : undefined;
  }
  if (typeof payload.orgId !== 'string') return undefined;
  const org = aliasOf(payload.orgId);
  switch (payload.guard) {
    case 'source-is-target':
      return `${t('frozen.refusal.sourceIsTarget.explanation', { org })} ${t(
        'frozen.refusal.sourceIsTarget.action',
      )}`;
    case 'non-sandbox':
      // A sandbox marked Staging is a sandbox: what refuses it is the mark.
      return payload.tier === 'staging'
        ? `${t('frozen.refusal.staging.explanation', { org })} ${t('frozen.refusal.staging.action')}`
        : `${t('frozen.refusal.nonSandbox.explanation', { org })} ${t(
            'frozen.refusal.nonSandbox.action',
          )}`;
    case 'protected-environment':
      return `${t('frozen.refusal.protectedEnvironment.explanation', { org })} ${t(
        'frozen.refusal.protectedEnvironment.action',
      )}`;
    case 'unmocked-callouts':
      return `${t('frozen.refusal.unmockedCallouts.explanation', { org })} ${t(
        'frozen.refusal.unmockedCallouts.action',
      )}`;
    default:
      return undefined;
  }
}

/** A selection past its budget, with the figures the host measured; undefined without them. */
function budgetWords(
  payload: FrozenErrorPayload,
  t: (key: string, options?: Record<string, unknown>) => string,
): string | undefined {
  if (typeof payload.total !== 'number' || typeof payload.budgetMax !== 'number') return undefined;
  const heaviest =
    isWords(payload.heaviest) && payload.heaviest.length > 0
      ? `${t('frozen.refusal.budgetExceeded.heaviest', { objects: payload.heaviest.join(', ') })} `
      : '';
  return (
    `${t('frozen.refusal.budgetExceeded.explanation', {
      total: payload.total,
      budget: payload.budgetMax,
    })} ${heaviest}` + t('frozen.refusal.budgetExceeded.action')
  );
}

/** A name a refusal gives, when it gives one. */
function nameIn(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/**
 * A replay's refusal in the page's words, or undefined to show the host's:
 * those of the replay's own guard (`REPLAY_*`), by the box that lifts each;
 * and those of the load it goes through, said of a replay — its gates, a
 * removal read before another, a verification with nothing to verify.
 */
function replayErrorWords(
  payload: FrozenErrorPayload | undefined,
  t: (key: string, options?: Record<string, unknown>) => string,
  aliasOf: (orgId: string) => string,
): string | undefined {
  const params =
    typeof payload?.params === 'object' && payload.params !== null
      ? (payload.params as Record<string, unknown>)
      : {};
  const org = typeof payload?.orgId === 'string' ? aliasOf(payload.orgId) : undefined;
  switch (payload?.code) {
    case 'REPLAY_SAME_ORG':
      return nameIn(params.target) !== undefined
        ? t('frozen.replay.refusal.sameOrg', { target: nameIn(params.target) })
        : undefined;
    case 'REPLAY_REAL_DATA':
      return params.why === 'staging'
        ? t('frozen.replay.refusal.realDataStaging')
        : typeof params.mb === 'number'
          ? t('frozen.replay.refusal.realDataStorage', { mb: formatNumber(params.mb) })
          : undefined;
    case 'REPLAY_COPY_UNKNOWN':
      return t('frozen.replay.refusal.copyUnknown');
    case 'REPLAY_TOO_MANY':
      return typeof params.records === 'number' && typeof params.max === 'number'
        ? t('frozen.replay.refusal.tooMany', { records: params.records, max: params.max })
        : undefined;
    case 'REWIND_PREDATES_ERASURE': {
      const target = nameIn(params.target);
      const fields = nameIn(params.fields);
      const objects = nameIn(params.objects);
      const objectsThere = nameIn(params.objectsThere);
      if (target === undefined || (fields ?? objects ?? objectsThere) === undefined) {
        return undefined;
      }
      return [
        ...(fields !== undefined
          ? [t('frozen.replay.refusal.maskedSince', { fields, target })]
          : []),
        ...(objects !== undefined
          ? [t('frozen.replay.refusal.erasedSince', { objects, target })]
          : []),
        ...(objectsThere !== undefined
          ? [t('frozen.replay.refusal.erasedInTarget', { objects: objectsThere, target })]
          : []),
        ...(params.maskedAfterList === 1 || params.erasedAfterList === 1
          ? [t('common.refusal.afterList')]
          : []),
        t('frozen.replay.refusal.acceptSince'),
      ].join(' ');
    }
    case 'REPLAY_NOTHING':
      return t('frozen.replay.refusal.nothing');
    case 'REPLAY_CHECKPOINT_UNUSABLE':
      return t('frozen.replay.refusal.unusable');
    case 'CHECKPOINT_NOT_FOUND':
      return t('frozen.replay.refusal.notFound');
    case 'MAX_RECORDS':
      return t('frozen.replay.refusal.maxRecords');
    case 'NO_LOAD':
      return t('frozen.replay.refusal.noLoad');
    case 'LOAD_CHANGED':
      return t('frozen.replay.refusal.loadChanged');
    case 'LOAD_JOB_ENDED':
      return t('frozen.replay.refusal.loadJobEnded');
    case 'JOB_UNDERWAY':
      return t('frozen.replay.refusal.jobUnderway');
    case 'TARGET_REFRESHED':
      return t('frozen.replay.refusal.targetRefreshed');
    case 'LOAD_STOPPED':
      return t('frozen.replay.refusal.loadStopped');
    case 'LOAD_REMOVED':
      return typeof payload.left === 'number' && payload.left > 0
        ? t('frozen.replay.refusal.loadRemovedPart', { left: payload.left })
        : t('frozen.replay.refusal.loadRemoved');
    case 'ALREADY_REMOVED':
      return t('frozen.replay.refusal.alreadyRemoved');
    case 'NOTHING_TO_REMOVE':
      return t('frozen.replay.refusal.nothingToRemove');
    case 'CALL_SETTLED':
      return t('frozen.replay.refusal.callSettled');
    case 'REMOVAL_RUNNING':
      return t('frozen.replay.refusal.removalRunning');
    case 'LOAD_CANCELLED': {
      if (typeof payload.written !== 'number') return undefined;
      if (payload.written > 0) {
        return t('frozen.replay.refusal.cancelledWrote', { records: payload.written });
      }
      const calls = unansweredCalls(payload);
      return calls !== undefined
        ? t('frozen.replay.refusal.cancelledUnanswered', { calls })
        : t('frozen.replay.refusal.cancelled');
    }
    case 'CHECKPOINT_REFUSED':
      return t('frozen.replay.refusal.checkpointRefused');
    case 'LOAD_CONFIG':
      return isWords(payload.gaps)
        ? t('frozen.replay.refusal.loadConfig', { gaps: payload.gaps.join(semicolon()) })
        : undefined;
    case 'TIMEOUT':
      return `${t('frozen.refusal.timeout.explanation')} ${t('frozen.refusal.timeout.action')}`;
    case 'GUARD_REFUSED':
      if (payload.guard === 'guard-refused') {
        if (payload.decision === 'declined') return t('common.refusal.guardDeclined');
        return payload.decision === 'refused' && typeof payload.reason === 'string'
          ? t('common.refusal.guardBlocked', { reason: payload.reason })
          : undefined;
      }
      if (payload.guard !== 'non-sandbox' || org === undefined) return undefined;
      return payload.tier === 'staging'
        ? t('frozen.replay.refusal.staging', { org })
        : t('frozen.replay.refusal.nonSandbox', { org });
    case 'FROZEN_STORAGE_EXCEEDED': {
      const storage = payload.storage as Record<string, unknown> | undefined;
      if (
        org === undefined ||
        typeof storage !== 'object' ||
        storage === null ||
        typeof storage.estimateMB !== 'number' ||
        typeof storage.remainingMB !== 'number' ||
        typeof storage.maxMB !== 'number'
      ) {
        return undefined;
      }
      return (
        t('frozen.replay.refusal.storage', {
          org,
          estimate: roundedUpMegabytes(storage.estimateMB),
          remaining: formatNumber(storage.remainingMB),
          max: formatNumber(storage.maxMB),
        }) + storageTakenOffWords(storage, t)
      );
    }
    case 'API_BUDGET_EXCEEDED': {
      const api = payload.apiRequests as Record<string, unknown> | undefined;
      if (
        org === undefined ||
        typeof api !== 'object' ||
        api === null ||
        typeof api.estimate !== 'number' ||
        typeof api.remaining !== 'number' ||
        typeof api.max !== 'number'
      ) {
        return undefined;
      }
      return t('frozen.replay.refusal.apiBudget', {
        org,
        estimate: api.estimate,
        remaining: api.remaining,
        max: api.max,
      });
    }
    case 'EMAILS_NOT_ACCEPTED':
      return org === undefined ? undefined : t('frozen.replay.refusal.emailsNotAccepted', { org });
    case 'FROZEN_EMAILS_EXCEEDED': {
      const counted = (payload.emails as { counted?: unknown } | undefined)?.counted;
      const over = Array.isArray(counted)
        ? (counted as Array<Record<string, unknown>>).find((count) => count.verdict === 'exceeds')
        : undefined;
      if (org === undefined || !over || typeof over.emails !== 'number') return undefined;
      return t('frozen.replay.refusal.emailsExceeded', {
        org,
        limit: t(
          over.limit === 'SingleEmail' ? 'common.emailLimit.single' : 'common.emailLimit.workflow',
        ),
        emails: over.emails,
        remaining: typeof over.remaining === 'number' ? over.remaining : 0,
        max: typeof over.max === 'number' ? over.max : 0,
      });
    }
    case 'AUTOMATION_NOT_ACCEPTED': {
      const automation = payload.automation as { firing?: unknown } | undefined;
      if (org === undefined || typeof automation !== 'object' || automation === null) {
        return undefined;
      }
      const firing = Array.isArray(automation.firing)
        ? (automation.firing as Array<Record<string, unknown>>).filter(
            (entry) =>
              typeof entry.objectApiName === 'string' &&
              typeof entry.name === 'string' &&
              typeof entry.kind === 'string' &&
              AUTOMATION_KIND_KEYS[entry.kind] !== undefined,
          )
        : [];
      const runs = firing
        .map(
          (entry) =>
            `${String(entry.objectApiName)} — ${t(AUTOMATION_KIND_KEYS[String(entry.kind)], {
              name: entry.name,
            })}`,
        )
        .join(semicolon());
      return runs !== ''
        ? t('frozen.replay.refusal.automation', { org, named: runs })
        : t('frozen.replay.refusal.automationUnread', { org });
    }
    default:
      return undefined;
  }
}
