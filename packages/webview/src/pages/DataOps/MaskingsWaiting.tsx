import React, { Fragment, useEffect, useId, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type {
  DataOpsAnonymizeCoverageResponse,
  DataOpsMaskingsWaitingResponse,
  ListedAnonymizationTemplate,
  MaskingNotResumed,
  MaskingResumeObject,
  MaskingUnanswered,
  MaskingWaiting,
} from '@sandforge/shared';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { useHeldFailure } from '../../hooks/useHeldFailure';
import { keyboardGoesOn, useOutcomeFocus } from '../../hooks/useOutcomeFocus';
import { usePanelReturn } from '../../hooks/usePanelReturn';
import { Button } from '../../components/ui/Button';
import { DangerConfirm } from '../../components/ui/DangerConfirm';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import { formatNumber, formatStoredDate, uiLocale } from '../../utils/formatters';
import { ruleTypeLabel } from './ruleTypeLabel';
import { DataOpsAutomation, NO_ACCORD, type DataOpsAutomationAccord } from './DataOpsAutomation';
import { mayMaskWords, unansweredWords } from './maskingUnanswered';
import { ResumeHistory } from './ResumeHistory';
import { ResumeLeaves } from './ResumeLeaves';
import { ResumeRules } from './ResumeRules';
import { resumeReasonShown } from './resumeRefusal';
import { withColon } from '../../i18n/typography';

/** How long what a masking left may take to be counted in the org. */
const COUNT_TIMEOUT_MS = 120_000;

/** What a masking was asked for, which its resume is asked for again. */
export interface ResumedScope {
  slices?: true;
  objects?: string[];
  where?: string;
}

/** Props of {@link MaskingsWaiting}. */
export interface MaskingsWaitingProps {
  /** The org, by its id in the registry and by the name the page shows it under. */
  orgId: string;
  orgName: string;
  templates: readonly ListedAnonymizationTemplate[];
  /** Whether a masking, or a giving up, is on its way: the list is read again once it ends. */
  busy: boolean;
  onResume: (
    templateId: string,
    resumeFrom: string,
    accord: DataOpsAutomationAccord,
    scope: ResumedScope,
  ) => void;
  /** Gives up one, by the id that names it. */
  onAbandon: (templateId: string, runId: string) => void;
}

/** Records a resume of an object masks; null when the org would not count them. */
function leftOf(o: MaskingResumeObject): number | null {
  if (o.toRead === null) return null;
  return o.toReadBack - (o.alreadyMasked ?? 0) + o.toRetry + (o.putBack ?? 0) + (o.toRead ?? 0);
}

/** The object a rule masks a field of. */
const objectOf = (fieldPattern: string): string => (fieldPattern.split('.')[0] ?? '').toLowerCase();

/** What bounds a masking: its filter, that it has none, or that it was not kept. */
function filterWords(t: TFunction, one: MaskingWaiting): string {
  if (one.where !== undefined) return t('dataops.waiting.filter', { where: one.where });
  return t(one.filterUnknown ? 'dataops.waiting.filterUnknown' : 'dataops.waiting.noFilter');
}

/**
 * The confirmation of the resume of one masking, asked for with the objects
 * and the filter it was given: what it masks, counted in the org as it opens,
 * and what the org runs as those records are written over.
 */
const ResumeOne: React.FC<{
  one: MaskingWaiting & { resume: ResumedScope };
  props: MaskingsWaitingProps;
  onClose: () => void;
}> = ({ one, props, onClose }) => {
  const { orgId, orgName, templates, onResume } = props;
  const { t } = useTranslation();
  const [accord, setAccord] = useState<DataOpsAutomationAccord>(NO_ACCORD);
  const [automationHeld, setAutomationHeld] = useState<string | undefined>(undefined);
  const { objects, where } = one.resume;
  const scope = {
    ...(objects ? { objects } : {}),
    ...(where !== undefined ? { where } : {}),
  };
  const coverage = useBridgeQuery<DataOpsAnonymizeCoverageResponse['payload']>(
    'dataops:anonymize:coverage',
    { orgId, templateId: one.templateId, ...scope, resume: true },
    {
      responseType: 'dataops:anonymize:coverage:response',
      errorType: 'dataops:error',
      timeoutMs: COUNT_TIMEOUT_MS,
    },
  );
  const place = coverage.data?.checkpoint;
  const { resumeRefused, resumeRefusedGaps } = coverage.data ?? {};
  const refused =
    coverage.error ??
    (resumeRefused !== undefined
      ? resumeReasonShown(resumeRefused, t, resumeRefusedGaps)
      : undefined) ??
    (coverage.data && !place ? t('dataops.waiting.gone') : undefined);
  const held = refused
    ? t('dataops.waiting.refused', { reason: refused })
    : place
      ? automationHeld
      : t('dataops.waiting.reading', { org: orgName });
  const named = new Set(objects?.map((name) => name.toLowerCase()));
  const rules = (
    place?.automatic?.rules ??
    templates.find(({ id }) => id === one.templateId)?.rules ??
    []
  ).filter(({ fieldPattern }) => named.size === 0 || named.has(objectOf(fieldPattern)));
  const left = (place?.objects ?? []).map((o) => ({
    objectApiName: o.objectApiName,
    left: leftOf(o),
  }));

  return (
    <DangerConfirm
      open
      onClose={onClose}
      onConfirm={() => {
        onClose();
        if (place) {
          onResume(one.templateId, place.id, accord, {
            ...scope,
            ...(one.setId !== undefined ? { slices: true as const } : {}),
          });
        }
      }}
      {...(held !== undefined ? { held } : {})}
      title={t('dataops.waiting.resumeTitle', { objects: one.objects.join(', '), org: orgName })}
      description={
        rules.length === 0
          ? t('dataops.automatic.unread')
          : t('dataops.anonymizeConfirm.resumeDescription', {
              fields: rules
                .map((rule) => `${rule.fieldPattern} (${ruleTypeLabel(t, rule.ruleType)})`)
                .join(', '),
            })
      }
      confirmText={orgName}
    >
      {/* A pipeline's masking of the contacts of one city was resumed on a
          question that named the object alone. */}
      <p className="text-xs break-words text-text-primary" data-testid="waiting-resume-filter">
        {filterWords(t, one)}
      </p>
      {left.length > 0 && (
        <ul className="list-disc pl-4 text-xs text-text-primary" data-testid="waiting-resume-left">
          {left.map((o) => (
            <li key={o.objectApiName}>
              {withColon(o.objectApiName)}{' '}
              {o.left === null
                ? t('dataops.coverage.notCounted')
                : t('common.recordCountFormatted', {
                    count: o.left,
                    formatted: formatNumber(o.left),
                  })}
            </li>
          ))}
        </ul>
      )}
      <ResumeRules plan={place?.automatic} testId="waiting-resume-rules" />
      <ResumeLeaves checkpoint={place} testId="waiting-resume-leaves" />
      <ResumeHistory objects={place?.objects} testId="waiting-resume-history" />
      {one.setId !== undefined && (
        <p className="text-xs text-text-secondary">
          {t('dataops.slices.confirm.lock', { org: orgName })}
        </p>
      )}
      {place && (
        <DataOpsAutomation
          orgId={orgId}
          org={orgName}
          act="masking"
          objects={left.map((o) => ({ objectApiName: o.objectApiName, records: o.left ?? 0 }))}
          accord={accord}
          onAccordChange={setAccord}
          onHeld={setAutomationHeld}
        />
      )}
    </DangerConfirm>
  );
};

/** Why no resume carries a masking on, by the reason the extension gives. */
const NOT_RESUMED: Readonly<Record<MaskingNotResumed, string>> = {
  rulesChanged: 'dataops.waiting.notResumed.rulesChanged',
  templateGone: 'dataops.waiting.notResumed.templateGone',
  noPlace: 'dataops.waiting.notResumed.noPlace',
  snapshotGone: 'dataops.waiting.notResumed.snapshotGone',
  otherOrg: 'dataops.waiting.notResumed.otherOrg',
};

/** Why a masking has no Resume, or that it still writes; nothing for one a resume carries on. */
function whyNotResumed(one: MaskingWaiting): string | undefined {
  if (one.goesOn) return 'dataops.waiting.goesOn';
  if (one.resume) return undefined;
  return one.notResumed === undefined
    ? 'dataops.waiting.notResumed.filterNotKept'
    : NOT_RESUMED[one.notResumed];
}

/**
 * When a masking stopped, or ended, or the last time it is known to have run,
 * a space before it; nothing while it goes on, nor when nothing kept says it.
 */
function stoppedWords(t: TFunction, one: MaskingWaiting): string {
  const when = one.stoppedAt ?? one.stoppedAfter;
  if (one.goesOn || when === undefined) return '';
  const date =
    formatStoredDate(when, (d) => d.toLocaleString(uiLocale())) ?? t('common.dateUnknown');
  if (one.stoppedAt === undefined) return ` ${t('dataops.waiting.stoppedAfter', { date })}`;
  return ` ${t(one.wentToEnd ? 'dataops.waiting.ended' : 'dataops.waiting.stopped', { date })}`;
}

/** What each group of the list is said under: those that stopped before their end, */
const STOPPED = { title: 'dataops.waiting.title', intro: 'dataops.waiting.intro' };
/** those that read every record, and left what the org refused, */
const ENDED = { title: 'dataops.waiting.endedTitle', intro: 'dataops.waiting.endedIntro' };
/** and those a run still writes. */
const GOING_ON = { title: 'dataops.waiting.onTitle', intro: 'dataops.waiting.onIntro' };

/**
 * Whether what one left is asked of the org: nothing kept of it says it, as
 * of one killed in an earlier version, and it says where it stopped and under
 * which filter.
 */
function isToCount(one: MaskingWaiting): boolean {
  return (
    one.left === undefined && !one.goesOn && !one.filterUnknown && one.notResumed !== 'noPlace'
  );
}

/**
 * The maskings of the org that stopped before their end, or went to it and
 * left records the org refused, whatever was masked since: the objects and the
 * filter of each, how many records it left with their values, and its two ways
 * out, Resume and Abandon.
 *
 * The tab said one a template, under the template picked, and masking
 * something else with it made the tab, and SandForge, forget it. The list is
 * read of this machine, then what one left without its number is counted in
 * the org, apart: a count that takes long, or fails, never holds the list
 * back. A list that could not be read says so, with a Retry; nothing is drawn
 * when none waits.
 */
export const MaskingsWaiting: React.FC<MaskingsWaitingProps> = (props) => (
  // One org's words, of a list not read or of one given up, are not another's.
  <MaskingsOfOrg key={props.orgId} {...props} />
);

const MaskingsOfOrg: React.FC<MaskingsWaitingProps> = (props) => {
  const { orgId, orgName, busy, onAbandon } = props;
  const { t } = useTranslation();
  const headingId = useId();
  const [asked, setAsked] = useState<{ id: string; act: 'resume' | 'abandon' } | null>(null);
  /** The one given up here last, said once the list no longer holds it. */
  const [givenUp, setGivenUp] = useState<{
    id: string;
    unanswered: MaskingUnanswered | undefined;
  } | null>(null);
  const list = useBridgeQuery<DataOpsMaskingsWaitingResponse['payload']>(
    'dataops:maskings-waiting',
    { orgId },
    { errorType: 'dataops:error' },
  );
  /** The ones whose records left are to be counted in the org. */
  const uncounted = (list.data?.maskings ?? [])
    .filter(isToCount)
    .map(({ id }) => id)
    .join();
  const toCount = uncounted !== '';
  const counts = useBridgeQuery<DataOpsMaskingsWaitingResponse['payload']>(
    'dataops:maskings-waiting',
    { orgId, count: true },
    {
      errorType: 'dataops:error',
      timeoutMs: COUNT_TIMEOUT_MS,
      skip: !toCount,
    },
  );
  const { refetch } = list;
  const { refetch: recount } = counts;
  const wasBusy = useRef(busy);
  useEffect(() => {
    if (wasBusy.current && !busy) {
      refetch();
      if (toCount) recount();
    }
    wasBusy.current = busy;
  }, [busy, refetch, recount, toCount]);
  // Another VS Code window, or the command line, may have stopped, resumed or given up one meanwhile.
  usePanelReturn(refetch);
  const counted = useRef('');
  useEffect(() => {
    // The first are counted by the query itself; others, met since, are asked for.
    if (uncounted !== '' && counted.current !== '' && counted.current !== uncounted) recount();
    counted.current = uncounted;
  }, [uncounted, recount]);
  const unread = useHeldFailure(list.error, list.loading);

  /** What one left once the org answered, by its id alone: the list is what says the rest of it. */
  const countedOf = (id: string): number | undefined =>
    counts.loading || counts.error !== null
      ? undefined
      : counts.data?.maskings.find((one) => one.id === id)?.left;
  const maskings = (list.data?.maskings ?? []).map((one) => {
    const left = isToCount(one) ? countedOf(one.id) : one.left;
    return left === undefined ? one : { ...one, left };
  });
  const chosen = maskings.find(({ id }) => id === asked?.id);
  const isGivenUp =
    givenUp !== null &&
    list.data !== null &&
    unread === null &&
    !busy &&
    !list.loading &&
    !maskings.some(({ id }) => id === givenUp.id);
  const givenUpLine = useOutcomeFocus<HTMLParagraphElement>(isGivenUp ? givenUp : null);
  if (maskings.length === 0 && !isGivenUp && unread === null) return null;
  // One another window or terminal still writes has not stopped, nor has one
  // that read every record and was refused some: each under its own title.
  const groups = [
    { ...STOPPED, ones: maskings.filter((one) => !one.goesOn && !one.wentToEnd) },
    { ...ENDED, ones: maskings.filter((one) => !one.goesOn && one.wentToEnd) },
    { ...GOING_ON, ones: maskings.filter((one) => one.goesOn) },
  ].filter(({ ones }) => ones.length > 0);
  // Of a list not read, or of one given up, the title of those that stopped.
  const first = groups[0] ?? STOPPED;

  const objectsOf = (one: MaskingWaiting): string =>
    one.objects.join(', ') || t('dataops.waiting.objectsNotKept');
  const close = (): void => setAsked(null);
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-2 rounded-md border border-status-warning/50 bg-surface-1 px-3 py-2"
      data-testid="maskings-waiting"
    >
      <h3 id={headingId} className="text-xs font-semibold text-text-primary">
        {t(first.title)}
      </h3>
      {maskings.length > 0 && <p className="text-xs text-text-secondary">{t(first.intro)}</p>}
      {unread !== null && (
        <div className="flex flex-col items-start gap-2" data-testid="waiting-unread">
          <ErrorBanner message={t('dataops.waiting.unread', { error: unread })} />
          <Button
            variant="secondary"
            size="sm"
            loading={list.loading}
            focusableWhenDisabled
            onClick={refetch}
            ref={keyboardGoesOn}
            data-testid="waiting-retry"
          >
            {t('common.retry')}
          </Button>
        </div>
      )}
      {isGivenUp && (
        <p
          ref={givenUpLine}
          role="status"
          tabIndex={-1}
          className="text-xs text-text-primary focus:outline-hidden"
          data-testid="waiting-given-up"
        >
          {t('dataops.waiting.givenUp')}
          {givenUp.unanswered && ` ${unansweredWords(t, givenUp.unanswered)}`}
        </p>
      )}
      {groups.map(({ title, intro, ones }, index) => (
        <Fragment key={title}>
          {index > 0 && (
            <>
              <h4 className="text-xs font-semibold text-text-primary">{t(title)}</h4>
              <p className="text-xs text-text-secondary">{t(intro)}</p>
            </>
          )}
          <ul className="flex flex-col gap-2">
            {ones.map((one) => {
              const why = whyNotResumed(one);
              return (
                <li
                  key={one.id}
                  className="flex flex-wrap items-start justify-between gap-2 border-t border-subtle pt-2 text-xs text-text-primary"
                  data-testid={`waiting-${one.id}`}
                >
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="font-medium break-words">{objectsOf(one)}</span>
                    <span className="break-words" data-testid="waiting-filter">
                      {filterWords(t, one)}
                    </span>
                    <span data-testid="waiting-left">
                      {one.left === undefined
                        ? t(
                            counts.loading && isToCount(one)
                              ? 'dataops.waiting.counting'
                              : 'dataops.waiting.leftUnknown',
                          )
                        : t(one.goesOn ? 'dataops.waiting.notYet' : 'dataops.waiting.left', {
                            count: one.left,
                            formatted: formatNumber(one.left),
                          })}
                    </span>
                    {one.historyOf !== undefined && (
                      <span data-testid="waiting-history-left">
                        {t('dataops.waiting.historyLeft', {
                          count: one.historyOf,
                          formatted: formatNumber(one.historyOf),
                        })}
                      </span>
                    )}
                    {one.unanswered && (
                      <span data-testid="waiting-unanswered">
                        {mayMaskWords(t, one.unanswered)}
                      </span>
                    )}
                    <span className="text-text-secondary">
                      {one.templateName !== undefined
                        ? t('dataops.waiting.template', { name: one.templateName })
                        : t('dataops.waiting.templateGone')}
                      {stoppedWords(t, one)}
                    </span>
                    {why !== undefined && <span data-testid="waiting-why">{t(why)}</span>}
                  </div>
                  {!one.goesOn && (
                    <div className="flex flex-wrap gap-2">
                      {one.resume && (
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={busy}
                          focusableWhenDisabled
                          onClick={() => setAsked({ id: one.id, act: 'resume' })}
                          aria-label={t('dataops.waiting.resumeOf', { objects: objectsOf(one) })}
                          data-testid={`waiting-resume-${one.id}`}
                        >
                          {t('dataops.waiting.resume')}
                        </Button>
                      )}
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={busy}
                        focusableWhenDisabled
                        onClick={() => setAsked({ id: one.id, act: 'abandon' })}
                        aria-label={t('dataops.waiting.abandonOf', { objects: objectsOf(one) })}
                        data-testid={`waiting-abandon-${one.id}`}
                      >
                        {t('dataops.waiting.abandon')}
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </Fragment>
      ))}
      {chosen?.resume && asked?.act === 'resume' && (
        <ResumeOne
          key={chosen.id}
          one={{ ...chosen, resume: chosen.resume }}
          props={props}
          onClose={close}
        />
      )}
      {/* Giving up writes nothing to the org, and cannot be taken back. */}
      {chosen && asked?.act === 'abandon' && (
        <DangerConfirm
          open
          variant="warning"
          onClose={close}
          onConfirm={() => {
            close();
            setGivenUp({ id: chosen.id, unanswered: chosen.unanswered });
            onAbandon(chosen.templateId, chosen.id);
          }}
          title={t('dataops.waiting.abandonTitle', { objects: objectsOf(chosen), org: orgName })}
          description={
            (chosen.left === undefined
              ? t('dataops.waiting.abandonUncounted')
              : t('dataops.waiting.abandonDescription', {
                  count: chosen.left,
                  formatted: formatNumber(chosen.left),
                })) +
            (chosen.historyOf === undefined
              ? ''
              : ` ${t('dataops.waiting.abandonHistory', {
                  count: chosen.historyOf,
                  formatted: formatNumber(chosen.historyOf),
                })}`) +
            (chosen.unanswered ? ` ${unansweredWords(t, chosen.unanswered)}` : '')
          }
          confirmLabel={t('dataops.waiting.abandon')}
        >
          <p className="text-xs break-words text-text-primary" data-testid="waiting-abandon-filter">
            {filterWords(t, chosen)}
          </p>
        </DangerConfirm>
      )}
    </section>
  );
};
