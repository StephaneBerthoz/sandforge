import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  COMPLIANCE_MAX_OBJECTS,
  isSubjectEmail,
  isSubjectName,
  isSubjectPhone,
  SUBJECT_PHONE_MATCH_DIGITS,
  SUBJECT_PHONE_MIN_DIGITS,
  SUBJECT_SEARCH_LIMIT,
} from '@sandforge/shared';
import type {
  BaseMessage,
  CopiesHolding,
  DataOpsAutomationObject,
  FileSaveResponse,
  MaskingHistoryObject,
  MaskingHistoryRun,
  MutedAutomation,
  RemovalOutcome,
  RemovalPlanObject,
  SubjectEraseMode,
  SubjectIdentifiers,
  SubjectSearchObject,
  SubjectSearchResult,
  SubjectTexts,
} from '@sandforge/shared';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { useLatestRef } from '../../hooks/useLatestRef';
import { useMessageListener } from '../../hooks/useMessageBus';
import { useWorkFocus } from '../../hooks/useOutcomeFocus';
import { Button } from '../../components/ui/Button';
import { DangerConfirm } from '../../components/ui/DangerConfirm';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import { Input } from '../../components/ui/Input';
import { MutedAutomationResult } from '../../components/ui/MutedAutomationResult';
import { formatNumber } from '../../utils/formatters';
import { saveRefusedWords } from '../../utils/saveRefused';
import { RemovalOutcomeView, RemovalPlanView, plannedRecords } from './RemovalPlanView';
import { objectReasonWords } from './dataOpsRefusal';
import { SubjectTextsNotice, SubjectTextsResult, withTheirTexts } from './SubjectTexts';
import { LocalCopiesBefore } from './LocalCopiesBefore';
import { FieldHistoryNotice, FieldHistoryResult } from './FieldHistory';
import { historyAskedFor, NOTHING_DELETED, type FieldHistoryChoice } from './fieldHistoryChoice';
import {
  accordPayloadOf,
  DataOpsAutomation,
  NO_ACCORD,
  type DataOpsAutomationAccord,
} from './DataOpsAutomation';
import { useActReport, type ActReport } from './useKeptPanels';

/**
 * How long an export or an erasure may wait on the host: the Save dialog and
 * Production Guard's confirmation both wait on a person.
 */
const WAIT_ON_A_PERSON_MS = 600_000;

/** Props for {@link SubjectRequestSection}. */
export interface SubjectRequestSectionProps {
  orgId: string;
  /** Its name as the page shows it: the word typed to confirm an erasure. */
  orgName: string;
  /** The objects a search looks in: those the inventory read that hold something to look for. */
  objects: string[];
  /** Told when the request log has something new. */
  onLogged: () => void;
  /** Told as an erasure starts and ends: the page keeps the panel meanwhile. */
  onActChange?: ActReport;
}

/** What `dataops:dsr:export` answers. */
interface ExportAnswer {
  requestId: string;
  records: number;
  saved: FileSaveResponse['payload'];
}

/** What `dataops:dsr:erase` answers. */
interface EraseAnswer {
  requestId: string;
  mode: SubjectEraseMode;
  dryRun: boolean;
  plan: RemovalPlanObject[];
  /**
   * A dry run's: the records the erasure writes itself, per object, not those
   * the org deletes along with them — what the confirmation reads what fires
   * on.
   */
  written?: DataOpsAutomationObject[];
  outcome?: RemovalOutcome;
  /** What the texts of these records, and of those that hang from them, say of the person. */
  texts?: SubjectTexts;
  /** What the erasure's mute assigned, kept quiet and took back, when its box was ticked. */
  mutedAutomation?: MutedAutomation;
  /** Its review: what field history keeps of the fields it overwrites, and what other records say of the person. */
  history?: MaskingHistoryObject[];
  /** What it did with them, when it deleted them, or what it left. */
  historyRun?: MaskingHistoryRun;
}

/** What an erasure's mute did, as its failure carries it beside its message. */
function mutedOf(payload: unknown): MutedAutomation | undefined {
  if (typeof payload !== 'object' || payload === null || !('mutedAutomation' in payload)) {
    return undefined;
  }
  const muted = payload.mutedAutomation;
  return typeof muted === 'object' && muted !== null && 'state' in muted
    ? (muted as MutedAutomation)
    : undefined;
}

/** A record's key in the selection: its object and its Id. */
function recordKey(objectApiName: string, id: string): string {
  return `${objectApiName}:${id}`;
}

/**
 * The records to erase, per object, from the selection: what an erasure
 * request names. Objects with nothing selected are left out.
 */
export function selectedRecords(
  objects: readonly SubjectSearchObject[],
  selection: ReadonlySet<string>,
): Array<{ objectApiName: string; ids: string[] }> {
  return objects.flatMap((object) => {
    if (object.status !== 'searched') return [];
    const ids = object.records
      .map((r) => r.id)
      .filter((id) => selection.has(recordKey(object.objectApiName, id)));
    return ids.length > 0 ? [{ objectApiName: object.objectApiName, ids }] : [];
  });
}

/**
 * What an erasure names: the records ticked, and those a review said keep some
 * of them in the org, once taken, each object once.
 */
export function withHolders(
  targets: ReadonlyArray<{ objectApiName: string; ids: string[] }>,
  holders: ReadonlyArray<{ objectApiName: string; ids: string[] }>,
): Array<{ objectApiName: string; ids: string[] }> {
  const named = new Map(targets.map(({ objectApiName, ids }) => [objectApiName, new Set(ids)]));
  for (const { objectApiName, ids } of holders) {
    const known = named.get(objectApiName) ?? new Set<string>();
    ids.forEach((id) => known.add(id));
    named.set(objectApiName, known);
  }
  return [...named].map(([objectApiName, ids]) => ({ objectApiName, ids: [...ids] }));
}

/**
 * Those of `holders` one erasure can still take beside `targets`, each object
 * whole or not at all: past its bounds the extension refuses the request.
 */
export function holdersFitting<T extends { objectApiName: string; ids: string[] }>(
  targets: ReadonlyArray<{ objectApiName: string; ids: string[] }>,
  holders: readonly T[],
): T[] {
  let all = withHolders(targets, []);
  return holders.filter((holder) => {
    const more = withHolders(all, [holder]);
    const fits =
      more.length <= COMPLIANCE_MAX_OBJECTS &&
      more.every(({ ids }) => ids.length <= SUBJECT_SEARCH_LIMIT);
    if (fits) all = more;
    return fits;
  });
}

/**
 * What a copy of the org must hold to be named after an erasure: the records
 * it was sent of the objects it erased from, those the org deleted along with
 * them or whose texts it took the person out of, and what the person was
 * searched by, which a copy can hold on a record of another Id.
 */
export function erasedHolding(
  answer: Pick<EraseAnswer, 'plan' | 'outcome' | 'texts'>,
  records: ReadonlyArray<{ objectApiName: string; ids: string[] }>,
  searchedBy: SubjectIdentifiers,
): CopiesHolding {
  const erased = (answer.outcome?.objects ?? [])
    .filter((object) => object.done > 0)
    .map((object) => object.objectApiName);
  const ids = records.flatMap((one) => (erased.includes(one.objectApiName) ? one.ids : []));
  const along = answer.plan
    .filter((object) => erased.includes(object.objectApiName))
    .flatMap((object) => (object.related ?? []).map((related) => related.objectApiName));
  if (answer.texts?.wrote?.done) {
    along.push(...answer.texts.writes.map(({ objectApiName }) => objectApiName));
  }
  return {
    objects: erased,
    ...(ids.length > 0 ? { ids } : {}),
    ...(along.length > 0 ? { along: [...new Set(along)] } : {}),
    ...searchedBy,
  };
}

/**
 * A data subject request: find one person's records by their email address,
 * name or phone number, export them to a file, and erase them — overwritten
 * with the DataOps anonymizer, or deleted — after a review of what the
 * erasure will do and a typed confirmation.
 *
 * What is typed here stays on this page: the extension searches with it and
 * keeps none of it. The request log keeps counts only.
 */
export const SubjectRequestSection: React.FC<SubjectRequestSectionProps> = ({
  orgId,
  orgName,
  objects,
  onLogged,
  onActChange,
}) => {
  const { t } = useTranslation();
  const headingId = useId();
  const modeName = useId();
  const emailId = useId();
  const nameId = useId();
  const phoneId = useId();
  const number = (n: number): string => formatNumber(n);

  const search = useBridgeMutation<SubjectSearchResult>('dataops:dsr:search', {
    responseType: 'dataops:dsr:search:response',
    errorType: 'dataops:error',
    // A count and a read per object, one object after the other.
    timeoutMs: 300_000,
  });
  const exportRecords = useBridgeMutation<ExportAnswer>('dataops:dsr:export', {
    responseType: 'dataops:dsr:export:response',
    errorType: 'dataops:error',
    timeoutMs: WAIT_ON_A_PERSON_MS,
  });
  const review = useBridgeMutation<EraseAnswer>('dataops:dsr:erase', {
    responseType: 'dataops:dsr:erase:response',
    errorType: 'dataops:error',
    timeoutMs: 300_000,
  });
  const erase = useBridgeMutation<EraseAnswer>('dataops:dsr:erase', {
    responseType: 'dataops:dsr:erase:response',
    errorType: 'dataops:error',
    timeoutMs: WAIT_ON_A_PERSON_MS,
  });
  useActReport(erase.loading, onActChange);
  const erasingLine = useWorkFocus<HTMLParagraphElement>(erase.loading ? 'erasing' : null);
  const reviewButton = useRef<HTMLButtonElement>(null);

  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [selection, setSelection] = useState<Set<string>>(new Set());
  /** The records a review said keep some of those ticked, taken with them. */
  const [holders, setHolders] = useState<ReturnType<typeof selectedRecords>>([]);
  const [mode, setMode] = useState<SubjectEraseMode>('anonymize');
  const [confirmOpen, setConfirmOpen] = useState(false);
  /** What the confirmation's read of the org's automation lets through and mutes. */
  const [accord, setAccord] = useState<DataOpsAutomationAccord>(NO_ACCORD);
  /** Why the confirmation waits on that read, if it does. */
  const [automationHeld, setAutomationHeld] = useState<string | undefined>(undefined);
  /** What the erasure deletes of what keeps the values it overwrites: asked at each confirmation. */
  const [purgeHistory, setPurgeHistory] = useState<FieldHistoryChoice>(NOTHING_DELETED);
  /** Of a delete, whether the person is taken out of the texts of the records that stay: asked at each confirmation. */
  const [replaceTexts, setReplaceTexts] = useState(false);
  /** What the mute of an erasure that failed, or was cancelled, did, as its failure says it. */
  const [stoppedMute, setStoppedMute] = useState<
    { requestId: string; muted: MutedAutomation } | undefined
  >(undefined);

  /** What the last search was sent, and what the last erasure was: the fields and the ticks can change since. */
  const [searchedBy, setSearchedBy] = useState<SubjectIdentifiers>({});
  const [erasing, setErasing] = useState<ReturnType<typeof selectedRecords>>([]);

  const result = search.data;
  const found = useMemo(() => result?.objects ?? [], [result]);

  // Each answer is taken up once: the effects below run on the answer alone.
  const startRequest = useLatestRef((answer: SubjectSearchResult) => {
    // A new search answers for a new selection: every record it found.
    const all = new Set<string>();
    for (const object of answer.objects) {
      if (object.status !== 'searched') continue;
      for (const record of object.records) all.add(recordKey(object.objectApiName, record.id));
    }
    setSelection(all);
    setHolders([]);
    review.reset();
    erase.reset();
    exportRecords.reset();
    onLogged();
  });
  useEffect(() => {
    if (result) startRequest.current(result);
  }, [result, startRequest]);

  const logged = useLatestRef(onLogged);
  const exported = exportRecords.data;
  useEffect(() => {
    if (exported?.saved.status === 'saved') logged.current();
  }, [exported, logged]);
  const erased = erase.data;
  useEffect(() => {
    if (erased) logged.current();
  }, [erased, logged]);
  // An erasure that muted and then stopped — declined at the guard, failed,
  // or cancelled half way — says what its mute did beside its failure: the
  // banner said what had been written, and nothing of the set assigned to
  // the user it wrote as, nor whether it was taken back.
  useMessageListener('dataops:error', (msg: BaseMessage & { payload?: unknown }) => {
    if (erase.requestId === null || msg.correlationId !== erase.requestId) return;
    const muted = mutedOf(msg.payload);
    if (muted) setStoppedMute({ requestId: erase.requestId, muted });
  });
  const activitiesErased = (erase.data?.outcome?.objects ?? [])
    .filter((o) => o.done > 0 && (o.objectApiName === 'Task' || o.objectApiName === 'Event'))
    .map((o) => o.objectApiName);
  const mutedByErasure =
    erase.data?.mutedAutomation ??
    (erase.error !== null && stoppedMute?.requestId === erase.requestId
      ? stoppedMute.muted
      : undefined);

  const trimmed = { email: email.trim(), name: name.trim(), phone: phone.trim() };
  const invalid = {
    email: trimmed.email !== '' && !isSubjectEmail(trimmed.email),
    name: trimmed.name !== '' && !isSubjectName(trimmed.name),
    phone: trimmed.phone !== '' && !isSubjectPhone(trimmed.phone),
  };
  const anyGiven = trimmed.email !== '' || trimmed.name !== '' || trimmed.phone !== '';
  const canSearch =
    objects.length > 0 && anyGiven && !invalid.email && !invalid.name && !invalid.phone;

  const runSearch = (): void => {
    if (!canSearch) return;
    const identifiers: SubjectIdentifiers = {
      ...(trimmed.email ? { email: trimmed.email } : {}),
      ...(trimmed.name ? { name: trimmed.name } : {}),
      ...(trimmed.phone ? { phone: trimmed.phone } : {}),
    };
    setSearchedBy(identifiers);
    search.mutate({
      orgId,
      objects,
      ...identifiers,
      // A second search of the same person adds to the request it belongs to.
      ...(result ? { requestId: result.requestId } : {}),
    });
  };

  const newRequest = (): void => {
    search.reset();
    review.reset();
    erase.reset();
    exportRecords.reset();
    setSelection(new Set());
    setHolders([]);
    setSearchedBy({});
    setEmail('');
    setName('');
    setPhone('');
  };

  const ticked = selectedRecords(found, selection);
  const selectedCount = ticked.reduce((sum, target) => sum + target.ids.length, 0);
  const targets = withHolders(ticked, holders);
  const foundCount = found.reduce(
    (sum, object) => sum + (object.status === 'searched' ? object.records.length : 0),
    0,
  );
  const plan = review.data?.dryRun ? review.data.plan : null;
  const toErase = plan ? plannedRecords(plan) : 0;
  /**
   * The records the erasure writes over or deletes itself, per object: what
   * the org's automation is read on. The extension's dry run says them, as
   * its run reads them; what the org deletes along with them runs none of
   * its delete automation as it goes, and is counted in the plan alone.
   */
  const plannedWritten = review.data?.dryRun ? review.data.written : undefined;
  /** What field history keeps of the fields an erasure in place overwrites, and what other records say of the person. */
  const plannedHistory = review.data?.dryRun ? review.data.history : undefined;
  const plannedTexts = review.data?.dryRun ? review.data.texts : undefined;
  const written = useMemo(
    () =>
      withTheirTexts(
        plannedWritten ??
          (plan ?? []).flatMap((object) =>
            object.refused || object.records === 0
              ? []
              : [{ objectApiName: object.objectApiName, records: object.records }],
          ),
        plannedTexts,
        replaceTexts,
      ),
    [plan, plannedWritten, plannedTexts, replaceTexts],
  );

  const toggle = (key: string): void => {
    setSelection((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    // A plan answers for the records it was asked about, and what kept them.
    setHolders([]);
    review.reset();
  };

  const changeMode = (next: SubjectEraseMode): void => {
    setMode(next);
    setHolders([]);
    review.reset();
  };

  const askReview = (records: ReturnType<typeof selectedRecords>): void => {
    if (!result || records.length === 0) return;
    erase.reset();
    review.mutate({ orgId, requestId: result.requestId, mode, records, dryRun: true });
  };

  const requestReview = (): void => {
    setHolders([]);
    askReview(ticked);
  };

  /** Take what keeps some of the records with them, and review the whole again. */
  const takeHolders = (more: ReturnType<typeof selectedRecords>): void => {
    const all = withHolders(holders, more);
    setHolders(all);
    // The button that takes them goes with the plan: Review, which reads again, has its keyboard.
    reviewButton.current?.focus({ preventScroll: true });
    askReview(withHolders(ticked, all));
  };

  const confirmErase = (): void => {
    setConfirmOpen(false);
    const given = accord;
    setAccord(NO_ACCORD);
    // Only where every line it would leave can be deleted: the box is offered then.
    const purge = historyAskedFor(purgeHistory, plannedHistory);
    setPurgeHistory(NOTHING_DELETED);
    const texts = mode === 'delete' && replaceTexts ? { replaceTexts: true } : {};
    setReplaceTexts(false);
    if (!result || targets.length === 0) return;
    setErasing(targets);
    // Confirmed once what the org runs as the records are written was
    // listed: what fires is accepted, the emails as their box says.
    erase.mutate({
      orgId,
      requestId: result.requestId,
      mode,
      records: targets,
      dryRun: false,
      ...purge,
      ...texts,
      ...accordPayloadOf(given),
    });
    review.reset();
    setHolders([]);
  };

  const exportStatus = exportRecords.data?.saved;

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-3 rounded-lg border border-(--sf-border) p-3"
      data-testid="dsr-section"
    >
      <h2 id={headingId} className="text-sm font-semibold text-text-primary">
        {t('dataops.dsr.title')}
      </h2>
      <p className="text-xs text-text-secondary">{t('dataops.dsr.intro')}</p>

      {objects.length === 0 ? (
        <p className="text-xs text-text-secondary" data-testid="dsr-needs-inventory">
          {t('dataops.dsr.needsInventory')}
        </p>
      ) : (
        <p className="text-xs text-text-secondary" data-testid="dsr-objects">
          {t('dataops.dsr.searchesIn', { objects: objects.join(', ') })}
        </p>
      )}

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <Input
          id={emailId}
          type="email"
          label={t('dataops.dsr.email')}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoComplete="off"
          error={invalid.email ? t('dataops.dsr.emailInvalid') : undefined}
          data-testid="dsr-email"
        />
        <Input
          id={nameId}
          label={t('dataops.dsr.name')}
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoComplete="off"
          error={invalid.name ? t('dataops.dsr.nameInvalid') : undefined}
          data-testid="dsr-name"
        />
        <Input
          id={phoneId}
          type="tel"
          label={t('dataops.dsr.phone')}
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          autoComplete="off"
          error={
            invalid.phone
              ? t('dataops.dsr.phoneInvalid', { min: SUBJECT_PHONE_MIN_DIGITS })
              : undefined
          }
          data-testid="dsr-phone"
        />
      </div>
      <p className="text-xs text-text-secondary">
        {t('dataops.dsr.howItSearches', {
          digits: SUBJECT_PHONE_MATCH_DIGITS,
          limit: number(SUBJECT_SEARCH_LIMIT),
        })}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          size="sm"
          onClick={runSearch}
          loading={search.loading}
          disabled={!canSearch}
          data-testid="dsr-search-btn"
        >
          {t('dataops.dsr.search')}
        </Button>
        {result && (
          <Button
            variant="secondary"
            size="sm"
            onClick={newRequest}
            data-testid="dsr-new-request-btn"
          >
            {t('dataops.dsr.newRequest')}
          </Button>
        )}
      </div>

      {search.error && (
        <ErrorBanner
          message={search.error}
          code={search.errorCode}
          data-testid="dsr-search-error"
        />
      )}

      {result && (
        <div className="flex flex-col gap-3" data-testid="dsr-results">
          <p className="text-xs text-text-primary" data-testid="dsr-request">
            {t('dataops.dsr.request', { id: result.requestId.slice(0, 8) })}{' '}
            {t('dataops.dsr.found', { count: foundCount, formatted: number(foundCount) })}
          </p>
          {found.map((object) => (
            <SubjectObject
              key={object.objectApiName}
              object={object}
              limit={result.limit}
              selection={selection}
              onToggle={toggle}
            />
          ))}

          {foundCount > 0 && (
            <>
              <div className="flex flex-col gap-1">
                <div>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => exportRecords.mutate({ orgId, requestId: result.requestId })}
                    loading={exportRecords.loading}
                    data-testid="dsr-export-btn"
                  >
                    {t('dataops.dsr.export', { count: foundCount, formatted: number(foundCount) })}
                  </Button>
                </div>
                <p className="text-xs text-text-secondary">{t('dataops.dsr.exportHint')}</p>
                <p aria-live="polite" className="text-xs" data-testid="dsr-export-status">
                  {exportStatus?.status === 'saved' &&
                    t('dataops.dsr.exported', {
                      count: exportRecords.data?.records ?? 0,
                      formatted: number(exportRecords.data?.records ?? 0),
                      path: exportStatus.path,
                    })}
                  {exportStatus?.status === 'cancelled' && t('dataops.dsr.exportCancelled')}
                  {exportStatus?.status === 'error' && saveRefusedWords(exportStatus, t)}
                </p>
                {exportRecords.error && (
                  <ErrorBanner
                    message={exportRecords.error}
                    code={exportRecords.errorCode}
                    data-testid="dsr-export-error"
                  />
                )}
              </div>

              <fieldset className="flex flex-col gap-2" data-testid="dsr-erase">
                <legend className="mb-1 text-xs font-medium text-text-primary">
                  {t('dataops.dsr.eraseLegend')}
                </legend>
                {(['anonymize', 'delete'] as const).map((option) => (
                  <label key={option} className="flex items-start gap-2 text-xs text-text-primary">
                    <input
                      type="radio"
                      name={modeName}
                      value={option}
                      checked={mode === option}
                      onChange={() => changeMode(option)}
                      className="mt-0.5"
                      data-testid={`dsr-mode-${option}`}
                    />
                    <span>
                      {t(
                        option === 'anonymize'
                          ? 'dataops.dsr.modeAnonymize'
                          : 'dataops.dsr.modeDelete',
                      )}
                    </span>
                  </label>
                ))}
                <div>
                  <Button
                    ref={reviewButton}
                    variant="secondary"
                    size="sm"
                    onClick={requestReview}
                    loading={review.loading}
                    disabled={selectedCount === 0}
                    data-testid="dsr-review-btn"
                  >
                    {t('dataops.dsr.review', {
                      count: selectedCount,
                      formatted: number(selectedCount),
                    })}
                  </Button>
                </div>
              </fieldset>
            </>
          )}

          {review.error && (
            <ErrorBanner
              message={review.error}
              code={review.errorCode}
              data-testid="dsr-review-error"
            />
          )}

          {plan && (
            <div className="flex flex-col gap-2" data-testid="dsr-plan">
              <p className="text-xs font-medium text-text-primary">
                {t(mode === 'delete' ? 'dataops.dsr.planDelete' : 'dataops.dsr.planAnonymize')}
              </p>
              <RemovalPlanView
                mode={mode}
                plan={plan}
                onTakeHolders={(more) => takeHolders([...more])}
                holdersFitting={(all) => holdersFitting(targets, all)}
              />
              <SubjectTextsNotice mode={mode} texts={plannedTexts} testId="dsr-texts" />
              <FieldHistoryNotice history={plannedHistory} act="erasure" testId="dsr-history" />
              <div>
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => setConfirmOpen(true)}
                  disabled={toErase === 0}
                  loading={erase.loading}
                  data-testid="dsr-erase-btn"
                >
                  {t('dataops.dsr.erase', { count: toErase, formatted: number(toErase) })}
                </Button>
              </div>
            </div>
          )}

          {/* The plan it was confirmed from is gone: what stands in its place says it runs. */}
          {erase.loading && (
            <p
              ref={erasingLine}
              role="status"
              tabIndex={-1}
              className="text-xs text-text-primary focus:outline-hidden"
              data-testid="dsr-erasing"
            >
              {t('dataops.dsr.erasing')}
            </p>
          )}
          {erase.error && (
            <ErrorBanner
              message={erase.error}
              code={erase.errorCode}
              data-testid="dsr-erase-error"
            />
          )}
          {erase.data?.outcome && (
            <RemovalOutcomeView
              mode={erase.data.mode}
              outcome={erase.data.outcome}
              plan={erase.data.plan}
            />
          )}
          <SubjectTextsResult
            texts={erase.data?.outcome && erase.data.texts}
            testId="dsr-texts-result"
          />
          <FieldHistoryResult run={erase.data?.historyRun} testId="dsr-history-result" />
          {/* The history of an activity is kept apart, and stays once it is erased. */}
          {activitiesErased.length > 0 && (
            <p className="text-xs text-text-primary" role="status" data-testid="dsr-activities">
              {t('dataops.history.activities', { objects: activitiesErased.join(', ') })}
            </p>
          )}
          {/* Free text on the steps of an approval, which no lookup leads to. */}
          {erase.data?.outcome && !erase.data.dryRun && erase.data.outcome.done > 0 && (
            <p className="text-xs text-text-secondary" data-testid="dsr-approvals">
              {t('dataops.history.approvals')}
            </p>
          )}
          {/* What the erasure muted of the org's automation, when its box was
              ticked: what it assigned, kept quiet and took back. */}
          <MutedAutomationResult muted={mutedByErasure} org={orgName} testId="dsr-erase-muted" />
          {/* The copies this machine keeps that hold the records erased — a
              backup, a checkpoint, a snapshot of the command line or of an
              environment —: a restore or a rewind brings the person back.
              Offered to be deleted once anything was erased. */}
          {erase.data?.outcome && !erase.data.dryRun && erase.data.outcome.done > 0 && (
            <LocalCopiesBefore
              orgId={orgId}
              after="erasure"
              holding={erasedHolding(erase.data, erasing, searchedBy)}
              testId="dsr-backups"
            />
          )}

          <DangerConfirm
            open={confirmOpen}
            onClose={() => {
              setConfirmOpen(false);
              setAccord(NO_ACCORD);
              setPurgeHistory(NOTHING_DELETED);
              setReplaceTexts(false);
            }}
            onConfirm={confirmErase}
            title={t('dataops.dsr.confirmTitle', { count: toErase, formatted: number(toErase) })}
            description={t(
              mode === 'delete' ? 'dataops.dsr.confirmDelete' : 'dataops.dsr.confirmAnonymize',
            )}
            // The org's name, as Rewind and Deploy ask: the word erase was
            // 消去 in Japanese, typed only through an input method.
            confirmText={orgName}
            {...(automationHeld !== undefined ? { held: automationHeld } : {})}
          >
            {/* What the texts of the records that stay say of the person,
                with the box that has them taken out before the delete. */}
            {mode === 'delete' && (
              <SubjectTextsNotice
                mode={mode}
                texts={plannedTexts}
                replaces={replaceTexts}
                onReplacesChange={setReplaceTexts}
                testId="dsr-confirm-texts"
              />
            )}
            {/* What field history keeps of what it overwrites, and what other
                records say of the person, with the box that deletes it once
                written. */}
            <FieldHistoryNotice
              history={plannedHistory}
              purge={purgeHistory}
              onPurgeChange={setPurgeHistory}
              act="erasure"
              testId="dsr-confirm-history"
            />
            {/* What the org runs as the person's records are written over or
                deleted: an erasure fired its flows on them unasked. */}
            {confirmOpen && written.length > 0 && (
              <DataOpsAutomation
                orgId={orgId}
                org={orgName}
                act={mode === 'delete' ? 'cleanup' : 'masking'}
                objects={written}
                erasure
                accord={accord}
                onAccordChange={setAccord}
                onHeld={setAutomationHeld}
              />
            )}
          </DangerConfirm>
        </div>
      )}
    </section>
  );
};

/** Props for {@link SubjectObject}. */
interface SubjectObjectProps {
  object: SubjectSearchObject;
  limit: number;
  selection: ReadonlySet<string>;
  onToggle: (key: string) => void;
}

/** One object of a subject search: the records found, each to keep or leave out. */
const SubjectObject: React.FC<SubjectObjectProps> = ({ object, limit, selection, onToggle }) => {
  const { t } = useTranslation();
  const headingId = useId();
  const number = (n: number): string => formatNumber(n);

  if (object.status === 'failed') {
    return (
      <p className="text-xs text-status-error" data-testid={`dsr-object-${object.objectApiName}`}>
        {t('dataops.dsr.objectFailed', {
          object: object.objectApiName,
          message: objectReasonWords(object.message, t),
        })}
      </p>
    );
  }
  if (object.status === 'skipped') {
    return (
      <p className="text-xs text-text-secondary" data-testid={`dsr-object-${object.objectApiName}`}>
        {t('dataops.dsr.objectSkipped', { object: object.label })}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-1" data-testid={`dsr-object-${object.objectApiName}`}>
      <h3 id={headingId} className="text-xs font-semibold text-text-primary">
        {object.label}{' '}
        <span className="font-normal text-text-secondary">
          {t('dataops.dsr.objectFound', {
            count: object.records.length,
            formatted: number(object.records.length),
          })}
        </span>
      </h3>
      <p className="text-xs text-text-secondary">
        {t('dataops.dsr.lookedIn', { fields: object.searched.map((s) => s.label).join(', ') })}
      </p>
      {object.records.length > 0 && (
        <table className="w-full text-xs" aria-labelledby={headingId}>
          <thead>
            <tr className="border-b border-(--sf-border)">
              <th scope="col" className="py-1 pr-3 text-left font-medium text-text-secondary">
                {t('dataops.dsr.selectColumn')}
              </th>
              <th scope="col" className="py-1 pr-3 text-left font-medium text-text-secondary">
                {t('dataops.dsr.recordName')}
              </th>
              <th scope="col" className="py-1 pr-3 text-left font-medium text-text-secondary">
                {t('dataops.dsr.recordId')}
              </th>
              <th scope="col" className="py-1 pr-3 text-left font-medium text-text-secondary">
                {t('dataops.dsr.matchedOn')}
              </th>
            </tr>
          </thead>
          <tbody>
            {object.records.map((record) => {
              const key = recordKey(object.objectApiName, record.id);
              return (
                <tr key={record.id} className="border-b border-(--sf-border) last:border-0">
                  <td className="py-1 pr-3">
                    <input
                      type="checkbox"
                      checked={selection.has(key)}
                      onChange={() => onToggle(key)}
                      // Two records of one person often share a name: the Id
                      // tells their boxes apart.
                      aria-label={t('dataops.dsr.keepRecord', {
                        record: record.name ? `${record.name} (${record.id})` : record.id,
                      })}
                      data-testid={`dsr-select-${record.id}`}
                    />
                  </td>
                  <th scope="row" className="py-1 pr-3 text-left font-normal text-text-primary">
                    {record.name ?? '—'}
                  </th>
                  <td className="py-1 pr-3 font-mono text-text-primary">{record.id}</td>
                  <td className="py-1 pr-3 text-text-primary">{record.matchedBy.join(', ')}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {object.truncated && (
        <p className="text-xs text-status-warning" data-testid="dsr-object-truncated">
          {t('dataops.dsr.truncated', {
            counted: number(object.counted),
            limit: number(limit),
          })}
        </p>
      )}
    </div>
  );
};
