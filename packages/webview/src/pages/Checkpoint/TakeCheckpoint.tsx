import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, CheckCircle } from 'lucide-react';
import type {
  CheckpointCustomSettingKind,
  CheckpointScopeCustomSetting,
  CheckpointScopeFiles,
  CheckpointScopeMode,
  CheckpointScopeObject,
  CheckpointScopeResponse,
  CheckpointTakeResponse,
  OrgCheckpoint,
  RunNotice,
  SalesforceOrg,
} from '@sandforge/shared';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { useFocusOnChange } from '../../hooks/useFocusOnChange';
import { useLatestRef } from '../../hooks/useLatestRef';
import { useOperationCancel } from '../../hooks/useOperationCancel';
import { useOperationProgress } from '../../hooks/useOperationProgress';
import { WRITE_RUN_TIMEOUT_MS } from '../../hooks/writeRunTimeout';
import { ActNotesPart } from '../../components/ui/ActNotesPart';
import { Button } from '../../components/ui/Button';
import { Card, CardBody, CardHeader } from '../../components/ui/Card';
import { AwaitedRead } from '../../components/ui/AwaitedRead';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import { Input } from '../../components/ui/Input';
import { ProgressAnnouncer, ProgressBar } from '../../components/ui/ProgressBar';
import { listWords } from '../../utils/listWords';
import { withColon } from '../../i18n/typography';
import { leftOutWords } from '../../utils/checkpointNotes';
import { operationText } from '../../utils/operationWords';
import {
  dateTimeFormat,
  formatDate,
  formatDurationSec,
  formatFileSize,
  formatNumber,
} from '../../utils/formatters';
import {
  CHECKPOINT_MAX_TOTAL,
  CHECKPOINT_NAME_MAX,
  heldPerObject,
  isCheckpointName,
  leftOutForAccess,
  limitHoldingOf,
  objectsWithRecords,
  recordsHeld,
  refusedBeforeScope,
  roughSeconds,
  takeKeepOf,
  takeLimitOf,
} from './checkpointFacts';
import { checkpointErrorText, checkpointRefusalText } from './checkpointRefusal';
import { CheckpointsLink } from './CheckpointsLink';
import { CHECKPOINT_OBJECT_ROWS_MAX } from '../../utils/checkpointLimits';
import { withoutItsStatement } from '../../utils/quotedStatement';
import { orgDisplayName } from '@sandforge/shared';

/** What `checkpoint:scope` answers. */
type ScopeAnswer = CheckpointScopeResponse['payload'];

/**
 * How long the scope of a take is waited for: a describe of every object the
 * org holds, 25 to a call, and a count of each, 5 to a call — about half a
 * minute on a Developer Edition, more on an org of a thousand objects.
 */
const SCOPE_TIMEOUT_MS = 10 * 60_000;

/**
 * How long the picks rest before their scope is asked for: each ask reads
 * the org's describes and counts, and a click is rarely the last one.
 */
const PICKS_SETTLE_MS = 600;

/** Objects listed at once; the filter reaches the others. */
const LISTED_OBJECTS = 50;

/**
 * The names offered beside the field, and whether one keeps the checkpoint
 * until it is deleted: a baseline, and the two a sandbox refresh asks for —
 * the one taken before it, which the sandbox refreshed gets back by a replay,
 * and the one taken as testers start again in it.
 */
const NAME_CHIPS: ReadonlyArray<{ key: string; keep: boolean; testId: string }> = [
  { key: 'checkpoint.take.chip.beforeUat', keep: false, testId: 'before-uat' },
  { key: 'checkpoint.take.chip.beforeDemo', keep: false, testId: 'before-demo' },
  { key: 'checkpoint.take.chip.cleanBaseline', keep: true, testId: 'clean-baseline' },
  { key: 'checkpoint.take.chip.beforeRefresh', keep: true, testId: 'before-refresh' },
  { key: 'checkpoint.take.chip.testersStart', keep: true, testId: 'testers-start' },
];

/** The date and time a checkpoint is called by default, in the panel's language. */
function defaultName(): string {
  return dateTimeFormat({ dateStyle: 'medium', timeStyle: 'short' }).format(new Date());
}

/** `value`, once it has stopped changing for `ms`. */
function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/** Props for {@link TakeCheckpoint}. */
export interface TakeCheckpointProps {
  /** The org to take a checkpoint of: a sandbox, a scratch org or a Developer Edition. */
  org: SalesforceOrg;
  /** Leave the take: ← Checkpoints before it runs, Done once it is kept. */
  onClose: () => void;
  /** A checkpoint was kept: the list is read again. */
  onTaken: () => void;
  /** The name it opens with, in place of the date and time: a page that opened it named one. */
  name?: string;
  /** The days it keeps the checkpoint, as a page that opened it asked: 0 until it is deleted. */
  keepDays?: number;
}

/**
 * Take a checkpoint of an org: what it is called and how long it is kept,
 * what it keeps, and what it costs, said before it runs — then the take, with
 * its progress and Stop, and what it kept.
 *
 * Nothing is read from the org's records until the take is asked for: the
 * scope reads its describes and counts only, and the extension refuses there,
 * before any record is read, what the take would be refused (a production
 * org, a user without View All Data and Modify All Data who has View All and
 * Modify All on none of its objects, or on an object asked for by name, too
 * many records, too few API requests left today, a SandForge run writing to
 * the org).
 *
 * A user without View All Data and Modify All Data takes a checkpoint of the
 * objects they hold whole, with View All and Modify All per object: Before it
 * runs says so, the objects left out for their permissions are listed apart,
 * each with why, and one looked for by name among the objects to pick is
 * named there with why it cannot be, rather than missing from the list.
 *
 * The org's custom settings are offered apart, none picked: configuration a
 * rewind sets back whoever changed it since. Picked, they are held in either
 * mode, and the scope of the choice is asked with them, which a user without
 * Customize Application is refused.
 */
export const TakeCheckpoint: React.FC<TakeCheckpointProps> = ({
  org,
  onClose,
  onTaken,
  name: askedName,
  keepDays,
}) => {
  const { t } = useTranslation();
  const orgName = orgDisplayName(org);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const headingId = useId();

  const [name, setName] = useState(() =>
    askedName !== undefined && isCheckpointName(askedName) ? askedName.trim() : defaultName(),
  );
  // As asked once, then the box's: 0 days ticks it.
  const [asked] = useState(() => takeKeepOf(keepDays));
  const [keep, setKeep] = useState(asked.keep);
  const [mode, setMode] = useState<CheckpointScopeMode>('everything');
  const [picked, setPicked] = useState<string[]>([]);
  const settledPicks = useSettled(picked, PICKS_SETTLE_MS);
  const [settings, setSettings] = useState<string[]>([]);
  const settledSettings = useSettled(settings, PICKS_SETTLE_MS);
  // Named only once one is picked: a scope that names none is the one of 1.69.
  const withSettings = settledSettings.length > 0 ? { customSettings: settledSettings } : {};
  // Records at most: sent only when it is not the take's own default, so a
  // scope asked as before is asked the same; a number it cannot be keeps the
  // last scope and holds the button.
  const [limitTyped, setLimitTyped] = useState(String(CHECKPOINT_MAX_TOTAL));
  const limit = takeLimitOf(limitTyped);
  const settledLimit = useSettled(limit, PICKS_SETTLE_MS);
  const askedLimit = settledLimit ?? CHECKPOINT_MAX_TOTAL;
  const withLimit = askedLimit !== CHECKPOINT_MAX_TOTAL ? { maxTotal: askedLimit } : {};

  const everything = useBridgeQuery<ScopeAnswer>(
    'checkpoint:scope',
    { orgId: org.id, mode: 'everything', ...withLimit },
    { timeoutMs: SCOPE_TIMEOUT_MS },
  );
  const everythingWithSettings = useBridgeQuery<ScopeAnswer>(
    'checkpoint:scope',
    { orgId: org.id, mode: 'everything', ...withSettings, ...withLimit },
    { timeoutMs: SCOPE_TIMEOUT_MS, skip: mode !== 'everything' || settledSettings.length === 0 },
  );
  const pickedScope = useBridgeQuery<ScopeAnswer>(
    'checkpoint:scope',
    { orgId: org.id, mode: 'picked', objects: settledPicks, ...withSettings, ...withLimit },
    { timeoutMs: SCOPE_TIMEOUT_MS, skip: mode !== 'picked' || settledPicks.length === 0 },
  );

  // A take goes on in the extension until it ends, and answers then: its
  // progress events never reset the wait.
  const take = useBridgeMutation<CheckpointTakeResponse['payload']>('checkpoint:take', {
    timeoutMs: WRITE_RUN_TIMEOUT_MS,
    runOutlivesWait: true,
  });
  // The take runs under the id of the request that started it, as Seed's and
  // Sync's runs do: its progress is read by that id, and Stop sends it on
  // `execution:abort`, as Live Operations' Cancel does.
  const { getProgress } = useOperationProgress();
  const progress = take.loading && take.requestId ? getProgress(take.requestId) : undefined;
  const stop = useOperationCancel(take.loading ? take.requestId : null, {
    title: t('common.runCancelRefused'),
    message: t('common.runCancelRefusedDetail'),
  });

  const taken = take.data?.checkpoint;
  const announceTaken = useLatestRef(onTaken);
  useEffect(() => {
    if (taken) announceTaken.current();
  }, [taken, announceTaken]);

  const phase = taken ? 'taken' : take.loading ? 'running' : 'asking';
  useFocusOnChange(headingRef, phase, { onMount: true });

  // The scope a take of the current choice reads: the picks' own once they
  // have settled and been answered, never an earlier pick's; the same for the
  // custom settings picked.
  const settingsSettled = settledSettings === settings;
  const picksAnswered =
    mode === 'picked' &&
    settledPicks === picked &&
    settingsSettled &&
    picked.length > 0 &&
    !pickedScope.loading &&
    pickedScope.data !== null;
  const everythingQuery = settings.length > 0 ? everythingWithSettings : everything;
  const everythingRead =
    everything.data && !refusedBeforeScope(everything.data) ? everything.data : null;
  // A take refused with no object to pick from: its refusal is what there is
  // to say, not to pick one.
  const refusedOfAll =
    !everything.loading &&
    everything.data?.refusal !== undefined &&
    everything.data.objects.length === 0
      ? everything.data
      : null;
  const nonePicked = mode === 'picked' && picked.length === 0;
  const answer: ScopeAnswer | null =
    mode === 'everything'
      ? everythingQuery.loading || (settings.length > 0 && !settingsSettled)
        ? null
        : everythingQuery.data
      : picksAnswered
        ? pickedScope.data
        : nonePicked
          ? refusedOfAll
          : null;
  // The custom settings offered are of the scope of everything: when that
  // could not be read, its failure is the one to say. "Only the objects I
  // pick" says it in place of the list it brings.
  const scopeQuery =
    mode === 'picked'
      ? pickedScope
      : everything.data === null && everything.error !== null
        ? everything
        : everythingQuery;
  const offered: CheckpointScopeCustomSetting[] = everythingRead?.customSettings ?? [];
  // Without View All Data and Modify All Data, the objects held whole per
  // object: the scope of everything says it before any pick, the current
  // choice's once answered.
  const perObject =
    (everythingRead !== null && heldPerObject(everythingRead)) ||
    (answer !== null && heldPerObject(answer));
  // What the current choice leaves out for the user's permissions, said
  // apart from what any checkpoint leaves out.
  const leftOutForRights = answer?.leftOut.filter(leftOutForAccess) ?? [];
  const leftOutOtherwise = answer?.leftOut.filter((object) => !leftOutForAccess(object)) ?? [];
  const nameValid = isCheckpointName(name);
  // The scope said is of the limit typed once it has settled, never of an earlier one.
  const limitSettled = limit !== undefined && settledLimit === limit;
  const canTake =
    answer !== null &&
    answer.refusal === undefined &&
    nameValid &&
    limitSettled &&
    !take.loading &&
    !taken;

  const startTake = (): void => {
    if (!canTake) return;
    take.mutate({
      orgId: org.id,
      name: name.trim(),
      mode,
      ...(mode === 'picked' ? { objects: picked } : {}),
      ...(settings.length > 0 ? { customSettings: settings } : {}),
      ...withLimit,
      keepDays: keep ? 0 : asked.days,
    });
  };

  return (
    <section
      className="flex flex-col gap-4 rounded-sm border border-subtle bg-surface-1 p-4"
      aria-labelledby={headingId}
      data-testid="checkpoint-take"
    >
      {/* Kept in view while the take runs: it goes on in the extension, and
          its progress and Stop are here. */}
      <CheckpointsLink onClick={onClose} disabled={take.loading} testId="checkpoint-take-cancel" />
      <h2
        id={headingId}
        ref={headingRef}
        tabIndex={-1}
        className="text-base font-semibold text-text-primary"
      >
        {phase === 'running'
          ? t('checkpoint.take.running', { name: name.trim() })
          : t('checkpoint.take.title', { org: orgName })}
      </h2>

      {taken ? (
        <TakeResult checkpoint={taken} notices={take.data?.notices} onDone={onClose} />
      ) : take.loading ? (
        <TakeRun
          step={progress?.currentStep}
          processed={progress?.processedRecords ?? 0}
          total={progress?.totalRecords ?? 0}
          stopRequested={stop.requested}
          onStop={stop.cancel}
        />
      ) : (
        <>
          {take.error &&
            (take.errorCode === 'CANCELLED' ? (
              <p
                role="status"
                className="text-sm text-text-primary"
                data-testid="checkpoint-take-stopped"
              >
                {t('checkpoint.take.stopped')}
              </p>
            ) : (
              <ErrorBanner
                message={checkpointErrorText(t, take.error, take.errorCode, { orgName })}
                code={take.errorCode}
                data-testid="checkpoint-take-error"
              />
            ))}

          <NameField name={name} valid={nameValid} keep={keep} onName={setName} onKeep={setKeep} />

          <fieldset className="flex flex-col gap-2" data-testid="checkpoint-scope">
            <legend className="mb-1 text-sm font-medium text-text-primary">
              {t('checkpoint.take.whatItKeeps')}
            </legend>
            <label className="flex items-start gap-2 text-sm text-text-primary">
              <input
                type="radio"
                name="checkpoint-scope-mode"
                checked={mode === 'everything'}
                onChange={() => setMode('everything')}
                data-testid="checkpoint-scope-everything"
              />
              <span>{t('checkpoint.take.everything')}</span>
            </label>
            <label className="flex items-start gap-2 text-sm text-text-primary">
              <input
                type="radio"
                name="checkpoint-scope-mode"
                checked={mode === 'picked'}
                onChange={() => setMode('picked')}
                data-testid="checkpoint-scope-picked"
              />
              <span>{t('checkpoint.take.picked')}</span>
            </label>

            {mode === 'picked' && (
              <AwaitedRead
                reading={everything.loading}
                readingText={t('checkpoint.take.readingObjects', { org: orgName })}
                error={
                  everything.error &&
                  checkpointErrorText(t, everything.error, everything.errorCode, { orgName })
                }
                errorCode={everything.errorCode}
                onRetry={everything.refetch}
                testId="checkpoint-scope"
                readingTestId="checkpoint-objects-reading"
              />
            )}
            {everythingRead && (
              <ScopeObjects
                answer={everythingRead}
                picking={mode === 'picked'}
                picked={picked}
                onPick={setPicked}
              />
            )}
            {offered.length > 0 && (
              <CustomSettings
                offered={offered}
                picked={settings}
                onPick={setSettings}
                perObject={perObject}
                username={org.username}
              />
            )}
            <p className="text-xs text-text-secondary" data-testid="checkpoint-left-out-always">
              {settings.length > 0
                ? t('checkpoint.take.leftOutAlwaysWithSettings')
                : t('checkpoint.take.leftOutAlways')}
            </p>
            {leftOutOtherwise.length > 0 && (
              <LeftOut
                raisable={answer ?? undefined}
                objects={leftOutOtherwise}
                summary={t('checkpoint.take.seeLeftOut', {
                  count: leftOutOtherwise.length,
                  formatted: formatNumber(leftOutOtherwise.length),
                })}
                testId="checkpoint-left-out"
              />
            )}
            {leftOutForRights.length > 0 && (
              <LeftOut
                objects={leftOutForRights}
                summary={t('checkpoint.take.access.seeLeftOut', {
                  count: leftOutForRights.length,
                  formatted: formatNumber(leftOutForRights.length),
                  user: org.username,
                })}
                testId="checkpoint-left-out-access"
              />
            )}
          </fieldset>

          <LimitField typed={limitTyped} valid={limit !== undefined} onType={setLimitTyped} />

          <BeforeItRuns
            orgName={orgName}
            username={org.username}
            answer={answer}
            limit={askedLimit}
            perObject={perObject}
            keep={keep}
            days={asked.days}
            reading={
              scopeQuery.loading ||
              (mode === 'picked' && settledPicks !== picked) ||
              (settings.length > 0 && !settingsSettled)
            }
            nothingPicked={nonePicked && refusedOfAll === null}
            listed={everythingRead !== null}
            error={scopeQuery.error}
            errorCode={scopeQuery.errorCode}
            onRetry={scopeQuery.refetch}
          />

          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              onClick={startTake}
              disabled={!canTake}
              data-testid="checkpoint-take-start"
            >
              {t('checkpoint.take.start')}
            </Button>
          </div>
        </>
      )}
    </section>
  );
};

/** Props for the name of a take. */
interface NameFieldProps {
  name: string;
  valid: boolean;
  keep: boolean;
  onName: (name: string) => void;
  onKeep: (keep: boolean) => void;
}

/** What the checkpoint is called, with names to pick from, and whether it expires. */
const NameField: React.FC<NameFieldProps> = ({ name, valid, keep, onName, onKeep }) => {
  const { t } = useTranslation();
  const inputId = useId();
  const chipsId = useId();
  return (
    <div className="flex flex-col gap-2">
      <Input
        id={inputId}
        label={t('checkpoint.name')}
        value={name}
        maxLength={CHECKPOINT_NAME_MAX}
        onChange={(event) => onName(event.target.value)}
        error={valid ? undefined : t('checkpoint.nameRule')}
        data-testid="checkpoint-take-name"
      />
      <div role="group" aria-labelledby={chipsId} className="flex flex-wrap items-center gap-2">
        <span id={chipsId} className="text-xs text-text-secondary">
          {t('checkpoint.take.chips')}
        </span>
        {NAME_CHIPS.map((chip) => (
          <Button
            key={chip.key}
            variant="secondary"
            size="sm"
            onClick={() => {
              onName(t(chip.key));
              if (chip.keep) onKeep(true);
            }}
            data-testid={`checkpoint-chip-${chip.testId}`}
          >
            {t(chip.key)}
          </Button>
        ))}
      </div>
      <label className="flex items-center gap-2 text-sm text-text-primary">
        <input
          type="checkbox"
          checked={keep}
          onChange={(event) => onKeep(event.target.checked)}
          data-testid="checkpoint-take-keep"
        />
        <span>{t('checkpoint.keep')}</span>
      </label>
    </div>
  );
};

/** Props for the objects of a scope. */
interface ScopeObjectsProps {
  /** The scope of everything people work in: the objects a checkpoint can hold. */
  answer: ScopeAnswer;
  /** "Only the objects I pick": the list is the picker. */
  picking: boolean;
  picked: string[];
  onPick: (picked: string[]) => void;
}

/**
 * The objects a take of everything people work in holds — the ones holding
 * records, the empty ones it holds so that what is created there later is
 * caught, those of each managed package — and, with "Only the objects I
 * pick", the same objects to pick from: only those a checkpoint can hold.
 * An object its user's permissions leave out, looked for by name, is named
 * under them with why it can't be picked: one missing from the list would
 * read as one the org does not have.
 */
const ScopeObjects: React.FC<ScopeObjectsProps> = ({ answer, picking, picked, onPick }) => {
  const { t } = useTranslation();
  const filterId = useId();
  const [filter, setFilter] = useState('');
  const { objects } = answer;
  const holding = objects.filter((object) => object.records > 0).length;
  const empty = objects.length - holding;
  const packages = useMemo(() => {
    const counts = new Map<string, number>();
    for (const object of objects) {
      if (object.namespace) counts.set(object.namespace, (counts.get(object.namespace) ?? 0) + 1);
    }
    return [...counts].sort(([a], [b]) => a.localeCompare(b));
  }, [objects]);
  // The objects holding records first, the most first: what a take spends its time on.
  const ordered = useMemo(
    () =>
      [...objects].sort(
        (a, b) => b.records - a.records || a.objectApiName.localeCompare(b.objectApiName),
      ),
    [objects],
  );
  const needle = filter.trim().toLowerCase();
  const matching = needle
    ? ordered.filter(
        (object) =>
          object.label.toLowerCase().includes(needle) ||
          object.objectApiName.toLowerCase().includes(needle),
      )
    : ordered;
  const listed = matching.slice(0, LISTED_OBJECTS);
  const notHeld =
    picking && needle
      ? answer.leftOut
          .filter(
            (object) =>
              leftOutForAccess(object) && object.objectApiName.toLowerCase().includes(needle),
          )
          .slice(0, LISTED_OBJECTS)
      : [];

  const toggle = (object: CheckpointScopeObject): void => {
    onPick(
      picked.includes(object.objectApiName)
        ? picked.filter((apiName) => apiName !== object.objectApiName)
        : [...picked, object.objectApiName],
    );
  };

  const list = (
    <div className="mt-2 flex flex-col gap-2">
      <ul
        className="flex flex-col gap-0.5 text-xs text-text-primary"
        data-testid="checkpoint-scope-facts"
      >
        <li>
          {t('checkpoint.take.holdRecords', { count: holding, formatted: formatNumber(holding) })}
        </li>
        {empty > 0 && (
          <li>
            {t('checkpoint.take.emptyObjects', { count: empty, formatted: formatNumber(empty) })}
          </li>
        )}
        {packages.map(([namespace, count]) => (
          <li key={namespace}>
            {t('checkpoint.take.ofPackage', { count, formatted: formatNumber(count), namespace })}
          </li>
        ))}
      </ul>
      <div className="max-w-xs">
        <Input
          id={filterId}
          type="search"
          label={t('checkpoint.take.filter')}
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          data-testid="checkpoint-object-filter"
        />
      </div>
      <ul
        className="flex max-h-64 flex-col gap-0.5 overflow-y-auto rounded-sm border border-subtle p-1"
        data-testid="checkpoint-object-list"
      >
        {listed.map((object) => {
          const label = (
            <>
              <span className="flex-1 text-text-primary">{object.label}</span>
              {object.label !== object.objectApiName && (
                <span className="font-mono text-text-primary">{object.objectApiName}</span>
              )}
              <span className="text-text-primary">
                {t('checkpoint.list.records', {
                  count: object.records,
                  formatted: formatNumber(object.records),
                })}
              </span>
            </>
          );
          return (
            <li key={object.objectApiName}>
              {picking ? (
                <label className="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-xs">
                  <input
                    type="checkbox"
                    checked={picked.includes(object.objectApiName)}
                    onChange={() => toggle(object)}
                    data-testid={`checkpoint-pick-${object.objectApiName}`}
                  />
                  {label}
                </label>
              ) : (
                <div className="flex items-center gap-2 px-2 py-1 text-xs">{label}</div>
              )}
            </li>
          );
        })}
        {notHeld.map((object) => (
          <li
            key={object.objectApiName}
            className="flex flex-col gap-0.5 px-2 py-1 text-xs text-text-primary"
            data-testid={`checkpoint-pick-not-held-${object.objectApiName}`}
          >
            <span>
              <span className="font-mono">{object.objectApiName}</span>
              {' — '}
              {t('checkpoint.take.access.cannotPick')}
            </span>
            <span className="text-text-secondary">{leftOutWords(t, object)}</span>
          </li>
        ))}
      </ul>
      {matching.length === 0 && notHeld.length === 0 && (
        <p className="text-xs text-text-secondary">{t('checkpoint.take.noMatch')}</p>
      )}
      {matching.length > listed.length && (
        <p className="text-xs text-text-secondary" data-testid="checkpoint-more-objects">
          {t('checkpoint.take.moreObjects', {
            shown: formatNumber(listed.length),
            total: formatNumber(matching.length),
          })}
        </p>
      )}
      {picking && (
        <p
          aria-live="polite"
          className="text-xs text-text-secondary"
          data-testid="checkpoint-picked"
        >
          {picked.length === 0
            ? t('checkpoint.take.pickedNone')
            : t('checkpoint.take.pickedCount', {
                count: picked.length,
                formatted: formatNumber(picked.length),
              })}
        </p>
      )}
    </div>
  );

  if (picking) return list;
  return (
    <div className="flex flex-col gap-1">
      <p className="text-xs text-text-primary" data-testid="checkpoint-scope-summary">
        {t('checkpoint.take.objects', {
          count: objects.length,
          formatted: formatNumber(objects.length),
        })}
        {' · '}
        {t('checkpoint.take.aboutRecords', {
          count: answer.estimate.records,
          formatted: formatNumber(answer.estimate.records),
        })}
      </p>
      <details data-testid="checkpoint-see-objects">
        <summary className="cursor-pointer text-xs text-text-primary">
          {t('checkpoint.take.seeObjects')}
        </summary>
        {list}
      </details>
    </div>
  );
};

/**
 * What an object the scope left out for its size says of the Records at most
 * that holds it with the rest the take keeps ({@link limitHoldingOf}), as the
 * command line names its `--max-total`; nothing for one no limit holds alone.
 */
function limitHoldsWords(
  t: (key: string, options?: Record<string, unknown>) => string,
  answer: Pick<ScopeAnswer, 'objects' | 'leftOut'>,
  object: ScopeAnswer['leftOut'][number],
): string | undefined {
  const holding = limitHoldingOf(answer, object);
  if (holding === undefined) return undefined;
  if (holding === 'none') {
    return t('checkpoint.take.limitHoldsNone', {
      most: formatNumber(CHECKPOINT_OBJECT_ROWS_MAX),
    });
  }
  return t(holding.orMore ? 'checkpoint.take.limitHolds' : 'checkpoint.take.limitHoldsAt', {
    records: formatNumber(holding.limit),
  });
}

/**
 * Objects a scope leaves out, folded under `summary`, each with why; given
 * the scope (`raisable`), an object past the limit says the Records at most
 * that holds it with the rest.
 */
const LeftOut: React.FC<{
  objects: ScopeAnswer['leftOut'];
  summary: string;
  testId: string;
  raisable?: Pick<ScopeAnswer, 'objects' | 'leftOut'>;
}> = ({ objects, summary, testId, raisable }) => {
  const { t } = useTranslation();
  return (
    <details className="text-xs text-text-primary" data-testid={testId}>
      <summary className="cursor-pointer">{summary}</summary>
      <ul className="mt-1 flex max-h-48 flex-col gap-0.5 overflow-y-auto">
        {objects.map((object) => {
          const holds = raisable ? limitHoldsWords(t, raisable, object) : undefined;
          return (
            <li key={object.objectApiName}>
              <span className="font-mono">{object.objectApiName}</span>
              {' — '}
              {leftOutWords(t, object)}
              {holds !== undefined && ` ${holds}`}
            </li>
          );
        })}
      </ul>
    </details>
  );
};

/** Props for Records at most. */
interface LimitFieldProps {
  typed: string;
  valid: boolean;
  onType: (typed: string) => void;
}

/**
 * The records the take holds at most, all objects together: past it, the
 * take is refused before it reads any; an object past it alone is left out,
 * named. The command line's `--max-total`, bounded at what a checkpoint
 * holds of one object.
 */
const LimitField: React.FC<LimitFieldProps> = ({ typed, valid, onType }) => {
  const { t } = useTranslation();
  const inputId = useId();
  return (
    <Input
      id={inputId}
      type="number"
      inputMode="numeric"
      min={1}
      max={CHECKPOINT_OBJECT_ROWS_MAX}
      step={1}
      label={t('checkpoint.take.limit')}
      value={typed}
      onChange={(event) => onType(event.target.value)}
      hint={t('checkpoint.take.limitHint', {
        standard: formatNumber(CHECKPOINT_MAX_TOTAL),
        most: formatNumber(CHECKPOINT_OBJECT_ROWS_MAX),
      })}
      error={
        valid
          ? undefined
          : t('checkpoint.take.limitRule', { most: formatNumber(CHECKPOINT_OBJECT_ROWS_MAX) })
      }
      data-testid="checkpoint-take-limit"
    />
  );
};

/** What each kind of custom setting is called beside its name. */
const KIND_KEYS: Readonly<Record<CheckpointCustomSettingKind, string>> = {
  hierarchy: 'checkpoint.take.customSettings.hierarchy',
  list: 'checkpoint.take.customSettings.list',
};

/** Props for the custom settings a take may hold. */
interface CustomSettingsProps {
  /** Every custom setting the org lists. */
  offered: readonly CheckpointScopeCustomSetting[];
  picked: string[];
  onPick: (picked: string[]) => void;
  /** The user has no View All Data and Modify All Data: a custom setting ticked refuses the take. */
  perObject: boolean;
  username: string;
}

/**
 * The org's custom settings, folded, none picked: each with its kind and its
 * rows when the org said them, and one box that picks them all. A rewind sets
 * back the rows of those picked as the checkpoint holds them, whoever changed
 * them since — an integration's endpoint, an admin's switch. For a user
 * without View All Data and Modify All Data, it says before any is ticked
 * that one ticked refuses the take: no permission on an object proves who
 * sees and writes every row. Ticked all the same, the refusal names it
 * before the take is asked for.
 */
const CustomSettings: React.FC<CustomSettingsProps> = ({
  offered,
  picked,
  onPick,
  perObject,
  username,
}) => {
  const { t } = useTranslation();
  const hintId = useId();
  const accessId = useId();
  const describedBy = perObject ? `${hintId} ${accessId}` : hintId;
  const everyOne = offered.every((setting) => picked.includes(setting.objectApiName));
  const toggle = (objectApiName: string): void => {
    onPick(
      picked.includes(objectApiName)
        ? picked.filter((name) => name !== objectApiName)
        : [...picked, objectApiName],
    );
  };
  return (
    <details className="text-xs text-text-primary" data-testid="checkpoint-custom-settings">
      <summary className="cursor-pointer">
        {t('checkpoint.take.customSettings.title', {
          count: offered.length,
          formatted: formatNumber(offered.length),
        })}
      </summary>
      <div className="mt-1 flex flex-col gap-1">
        <p id={hintId} className="text-text-secondary">
          {t('checkpoint.take.customSettings.hint')}
        </p>
        {perObject && (
          <p id={accessId} data-testid="checkpoint-custom-settings-per-object">
            {t('checkpoint.take.access.settings', { user: username })}
          </p>
        )}
        <label className="flex cursor-pointer items-center gap-2 px-2 py-1">
          <input
            type="checkbox"
            checked={everyOne}
            aria-describedby={describedBy}
            onChange={() => onPick(everyOne ? [] : offered.map((setting) => setting.objectApiName))}
            data-testid="checkpoint-custom-settings-all"
          />
          <span>{t('checkpoint.take.customSettings.selectAll')}</span>
        </label>
        <ul
          className="flex max-h-48 flex-col gap-0.5 overflow-y-auto rounded-sm border border-subtle p-1"
          data-testid="checkpoint-custom-setting-list"
        >
          {offered.map((setting) => (
            <li key={setting.objectApiName}>
              <label className="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1">
                <input
                  type="checkbox"
                  checked={picked.includes(setting.objectApiName)}
                  aria-describedby={describedBy}
                  onChange={() => toggle(setting.objectApiName)}
                  data-testid={`checkpoint-custom-setting-${setting.objectApiName}`}
                />
                <span className="flex-1">{setting.label}</span>
                {setting.label !== setting.objectApiName && (
                  <span className="font-mono">{setting.objectApiName}</span>
                )}
                {setting.kind !== undefined && <span>{t(KIND_KEYS[setting.kind])}</span>}
                {setting.records !== undefined && (
                  <span>
                    {t('checkpoint.list.records', {
                      count: setting.records,
                      formatted: formatNumber(setting.records),
                    })}
                  </span>
                )}
              </label>
            </li>
          ))}
        </ul>
      </div>
    </details>
  );
};

/** Props for what a take costs. */
interface BeforeItRunsProps {
  orgName: string;
  username: string;
  /** The scope of the current choice, once answered. */
  answer: ScopeAnswer | null;
  /** Records at most, as the scope was asked it. */
  limit: number;
  /** Its user has no View All Data and Modify All Data: it holds what they hold whole, per object. */
  perObject: boolean;
  keep: boolean;
  /** The days it is kept unless Keep until I delete it is ticked. */
  days: number;
  /** The scope of the current choice is being read. */
  reading: boolean;
  /** "Only the objects I pick", and none picked yet. */
  nothingPicked: boolean;
  /** The objects to pick from are on the page. */
  listed: boolean;
  error: string | null;
  errorCode: string | null;
  onRetry: () => void;
}

/**
 * What the take costs and means, said before its button is enabled: time,
 * API requests against what the org has left today, room on this machine and
 * how long it is kept; that it holds the values in clear; the objects whose
 * deleted records come back only with their parent; the fields it cannot
 * hold; for a user without View All Data and Modify All Data, that it holds
 * what they hold whole with View All and Modify All per object, and what a
 * rewind of theirs then leaves; and, when the extension would refuse the
 * take, why.
 */
const BeforeItRuns: React.FC<BeforeItRunsProps> = ({
  orgName,
  username,
  answer,
  limit,
  perObject,
  keep,
  days,
  reading,
  nothingPicked,
  listed,
  error,
  errorCode,
  onRetry,
}) => {
  const { t } = useTranslation();
  const objects = answer?.objects ?? [];
  const withParent = objects
    .filter((object) => !object.undeletable && object.records > 0)
    .map((object) => object.objectApiName);
  const encrypted = objects.flatMap((object) =>
    object.leftOutFields
      .filter((field) => field.reason === 'encrypted')
      .map((field) => `${object.objectApiName}.${field.field}`),
  );
  /** Of those, why the org would not say whether the user views them, when it would not. */
  const encryptedUnread = objects
    .flatMap((object) => object.leftOutFields)
    .find((field) => field.unread !== undefined)?.unread;
  const hidden = objects.reduce(
    (sum, object) => sum + object.leftOutFields.filter((field) => field.reason === 'fls').length,
    0,
  );
  const until = formatDate(new Date(Date.now() + days * 86_400_000));

  let body: React.ReactNode;
  if (nothingPicked) {
    body = listed ? (
      <p className="text-xs text-text-secondary">{t('checkpoint.take.pickedNone')}</p>
    ) : (
      <p className="text-xs text-text-secondary" data-testid="checkpoint-cost-later">
        {t('checkpoint.take.costLater')}
      </p>
    );
  } else if (answer === null || reading || error !== null) {
    body = (
      <AwaitedRead
        reading={reading || error === null}
        readingText={t('checkpoint.take.reading', { org: orgName })}
        error={error && checkpointErrorText(t, error, errorCode, { orgName })}
        errorCode={errorCode}
        onRetry={onRetry}
        testId="checkpoint-scope"
      />
    );
  } else if (refusedBeforeScope(answer)) {
    // Refused before its scope was read, the take has no cost to say: the
    // refusal alone, as the command line prints it.
    body = (
      <p
        role="alert"
        className="text-xs font-medium text-text-primary"
        data-testid="checkpoint-refusal"
      >
        {checkpointRefusalText(t, answer.refusal, { orgName }) ??
          withoutItsStatement(answer.refusal.message)}
      </p>
    );
  } else {
    const cost = {
      time: formatDurationSec(roughSeconds(answer.estimate.seconds)),
      requests: formatNumber(answer.estimate.apiRequests),
      left: formatNumber(answer.estimate.apiRequestsLeft),
      size: formatFileSize(answer.estimate.bytes),
    };
    // Past Records at most, said with the field: the extension's English
    // leaves each surface to name what raises its limit. Where no limit up
    // to a million holds the take, raising it is no way out: the page said
    // "raise it, up to 1,000,000" with the field at 1,000,000.
    const raisable = (answer.refusal?.holdingLimit ?? limit + 1) <= CHECKPOINT_OBJECT_ROWS_MAX;
    const refusal =
      answer.refusal?.code === 'TOO_MANY_RECORDS'
        ? t(
            raisable ? 'checkpoint.take.tooManyRecords' : 'checkpoint.take.tooManyRecordsPastMost',
            {
              records: formatNumber(answer.estimate.records),
              limit: formatNumber(limit),
              most: formatNumber(CHECKPOINT_OBJECT_ROWS_MAX),
            },
          )
        : answer.refusal &&
          (checkpointRefusalText(t, answer.refusal, { orgName }) ??
            withoutItsStatement(answer.refusal.message));
    body = (
      <div className="flex flex-col gap-1.5 text-xs text-text-primary">
        {refusal !== undefined && (
          <p
            role="alert"
            className="font-medium text-text-primary"
            data-testid="checkpoint-refusal"
          >
            {refusal}
          </p>
        )}
        <p data-testid="checkpoint-cost">
          {keep
            ? t('checkpoint.take.costKept', cost)
            : t('checkpoint.take.cost', { ...cost, until })}
        </p>
        <p>{t('checkpoint.take.inClear')}</p>
        <p>{t('checkpoint.take.askToStop', { org: orgName })}</p>
        {perObject && (
          <p data-testid="checkpoint-access-per-object">
            {t('checkpoint.take.access.perObject', { user: username })}
          </p>
        )}
        {withParent.length > 0 && (
          <p data-testid="checkpoint-with-parent">
            {t('checkpoint.take.withParent', { objects: listWords(withParent, t) })}
          </p>
        )}
        {encrypted.length > 0 && (
          <p data-testid="checkpoint-encrypted">
            {encryptedUnread === undefined
              ? t('checkpoint.take.encrypted', {
                  count: encrypted.length,
                  fields: listWords(encrypted, t),
                  user: username,
                })
              : t('checkpoint.take.encryptedUnread', {
                  fields: listWords(encrypted, t),
                  user: username,
                  reason: encryptedUnread,
                })}
          </p>
        )}
        {hidden > 0 && (
          <p data-testid="checkpoint-hidden">
            {t('checkpoint.take.hidden', {
              count: hidden,
              formatted: formatNumber(hidden),
              user: username,
            })}
          </p>
        )}
        {answer.files && <ScopeFiles files={answer.files} username={username} />}
      </div>
    );
  }

  return (
    <Card data-testid="checkpoint-before-it-runs">
      <CardHeader title={t('checkpoint.take.beforeItRuns')} />
      <CardBody>{body}</CardBody>
    </Card>
  );
};

/**
 * What a take holds of the org's files, said before it runs: the files
 * attached to the records it holds, with what it keeps of them and what it
 * leaves; the objects of files added to the ones picked, without which a
 * rewind would leave the files attached since; and, for a user without Query
 * All Files, what of other users' files it cannot see. A scope that holds no
 * file says so: a rewind to it leaves files as SandForge 1.69 did.
 */
const ScopeFiles: React.FC<{ files: CheckpointScopeFiles; username: string }> = ({
  files,
  username,
}) => {
  const { t } = useTranslation();
  if (!files.held) {
    return <p data-testid="checkpoint-files-not-held">{t('checkpoint.take.filesNotHeld')}</p>;
  }
  return (
    <>
      <p data-testid="checkpoint-files-held">{t('checkpoint.take.filesHeld')}</p>
      {files.addedToPicked.length > 0 && (
        <p data-testid="checkpoint-files-added">
          {t('checkpoint.take.filesAdded', {
            count: files.addedToPicked.length,
            objects: listWords(files.addedToPicked, t),
          })}
        </p>
      )}
      {!files.queryAllFiles && (
        <p data-testid="checkpoint-files-blind-spot">
          {t('checkpoint.take.filesBlindSpot', { user: username })}
        </p>
      )}
    </>
  );
};

/** Props for a take under way. */
interface TakeRunProps {
  /** What the take is reading, as the extension says it. */
  step?: string;
  processed: number;
  total: number;
  stopRequested: boolean;
  onStop: () => void;
}

/** A take under way: what it reads, how far it is, and Stop. A stopped take is not kept. */
const TakeRun: React.FC<TakeRunProps> = ({ step, processed, total, stopRequested, onStop }) => {
  const { t } = useTranslation();
  const said = step === undefined ? t('checkpoint.take.starting') : operationText(t, step);
  const counted = `${formatNumber(processed)} / ${formatNumber(total)}`;
  return (
    <div className="flex flex-col gap-3" data-testid="checkpoint-take-run">
      <p className="text-sm text-text-primary" data-testid="checkpoint-take-step">
        {said}
        {total > 0 && ` — ${counted}`}
      </p>
      {total > 0 ? (
        <ProgressBar
          value={processed}
          max={total}
          ariaLabel={t('checkpoint.take.progress')}
          valueText={counted}
        />
      ) : (
        <ProgressBar indeterminate ariaLabel={t('checkpoint.take.progress')} />
      )}
      <ProgressAnnouncer message={said} testId="checkpoint-take-announcer" />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          onClick={onStop}
          disabled={stopRequested}
          focusableWhenDisabled
          data-testid="checkpoint-take-stop"
        >
          {t('checkpoint.take.stop')}
        </Button>
        {stopRequested && (
          <span role="status" className="text-xs text-text-secondary">
            {t('checkpoint.take.stopping')}
          </span>
        )}
      </div>
    </div>
  );
};

/** The objects a take names in sight; past them, they are listed under a line to open. */
const OBJECTS_IN_SIGHT = 6;

/** What a take kept, and what moved while it read. */
const TakeResult: React.FC<{
  checkpoint: OrgCheckpoint;
  notices: readonly RunNotice[] | undefined;
  onDone: () => void;
}> = ({ checkpoint, notices, onDone }) => {
  const { t } = useTranslation();
  const records = recordsHeld(checkpoint);
  const objects = objectsWithRecords(checkpoint);
  const { changed, deleted, created } = checkpoint.movedWhileTaken;
  const moved = changed + deleted + created;
  // The files attached to its records, which a rewind acts on: absent when
  // its scope left files out.
  const files = checkpoint.files;
  const recordsHeldText = t('checkpoint.list.records', {
    count: records,
    formatted: formatNumber(records),
  });
  const objectsText = t('checkpoint.take.objects', {
    count: objects.length,
    formatted: formatNumber(objects.length),
  });
  // A checkpoint of one object picked holds its files too: "2 objects" alone
  // left the second to guess.
  const held = objects.map(
    ({ objectApiName, records: rows }) => `${withColon(objectApiName)} ${formatNumber(rows)}`,
  );
  return (
    <div className="flex flex-col gap-3" data-testid="checkpoint-take-result">
      <p
        className="flex items-start gap-2 text-sm text-text-primary"
        data-testid="checkpoint-taken"
      >
        <CheckCircle className="mt-0.5 h-4 w-4 shrink-0 text-status-success" aria-hidden="true" />
        <span>
          {t('checkpoint.take.taken', {
            name: checkpoint.name,
            records: recordsHeldText,
            objects: objectsText,
            size: formatFileSize(checkpoint.bytes),
          })}
        </span>
      </p>
      {held.length > 0 && held.length <= OBJECTS_IN_SIGHT && (
        <p className="text-xs text-text-secondary" data-testid="checkpoint-taken-objects">
          {held.join(' · ')}
        </p>
      )}
      {held.length > OBJECTS_IN_SIGHT && (
        <details data-testid="checkpoint-taken-objects">
          <summary className="cursor-pointer text-xs text-text-primary">
            {t('checkpoint.take.seeObjects')}
          </summary>
          <ul className="mt-1 text-xs text-text-secondary">
            {held.map((object) => (
              <li key={object}>{object}</li>
            ))}
          </ul>
        </details>
      )}
      {files && files.anchored > 0 && (
        <p className="text-sm text-text-primary" data-testid="checkpoint-taken-files">
          {t('checkpoint.take.filesKept', {
            count: files.anchored,
            formatted: formatNumber(files.anchored),
            links: t('checkpoint.take.fileLinks', {
              count: files.links,
              formatted: formatNumber(files.links),
            }),
          })}
          {(files.readByIds?.length ?? 0) > 0 &&
            ` ${t('checkpoint.take.filesReadByIds', {
              objects: listWords(files.readByIds ?? [], t),
              org: orgDisplayName(checkpoint.org),
            })}`}
        </p>
      )}
      {moved > 0 && (
        <p
          className="flex items-start gap-2 text-sm text-text-primary"
          data-testid="checkpoint-moved"
        >
          <AlertTriangle
            className="mt-0.5 h-4 w-4 shrink-0 text-status-warning"
            aria-hidden="true"
          />
          <span>
            {t('checkpoint.take.moved', { count: moved, formatted: formatNumber(moved) })}
          </span>
        </p>
      )}
      <ActNotesPart notices={notices} testId="checkpoint-take-notes" />
      <div>
        <Button variant="primary" onClick={onDone} data-testid="checkpoint-take-done">
          {t('checkpoint.take.done')}
        </Button>
      </div>
    </div>
  );
};
