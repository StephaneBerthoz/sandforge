import React, { useEffect, useId, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { ShieldCheck } from 'lucide-react';
import { forgeRunCreatedSome } from '@sandforge/shared';
import type {
  ForgeExecutionResult,
  ForgeRunVerification,
  ForgeVerificationLink,
  ForgeVerificationObject,
  ForgeVerificationVerdict,
  SeedLinkParents,
} from '@sandforge/shared';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { Button } from '../../components/ui/Button';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import { RunReactionPart } from '../../components/ui/RunReactionPart';
import { cn } from '../../theme';
import { useForgeStore } from '../../stores/useForgeStore';
import { formatNumber, formatStoredDate, localInstant } from '../../utils/formatters';
import { colon } from '../../i18n/typography';
import { ForgeResultsMasking } from './ForgeResultsMasking';

/**
 * How long a verification may take: every record is read back, after a pause
 * and again until two readings agree, two hundred ids a query.
 */
const VERIFY_TIMEOUT_MS = 300_000;

/** What `forge:verify:request` answers. */
interface VerifyAnswer {
  verification: ForgeRunVerification;
}

/** What each verdict says, in the words of its heading. */
const VERDICT_KEYS: Record<ForgeVerificationVerdict, string> = {
  verified: 'forgeRun.verify.verdictVerified',
  partial: 'forgeRun.verify.verdictPartial',
  unstable: 'forgeRun.verify.verdictUnstable',
};

/** The colour each verdict is said in. */
const VERDICT_CLASSES: Record<ForgeVerificationVerdict, string> = {
  verified: 'text-status-success',
  partial: 'text-status-warning',
  unstable: 'text-status-warning',
};

/** A count in a sentence: the plural the count picks, the number as the reader writes it. */
function counted(
  t: TFunction,
  key: string,
  count: number,
  extra: Record<string, string> = {},
): string {
  return t(key, { count, formatted: formatNumber(count), ...extra });
}

/**
 * How many records more than the run wrote its user created during it, and,
 * of feed items, of which types: what a person posted is told by its own.
 */
function moreThanTheRun(t: TFunction, object: ForgeVerificationObject, more: number): string {
  const types = Object.entries(object.moreInTheWindowByType ?? {});
  const said = types.map(([type, count]) => `${type} ${formatNumber(count)}`).join(', ');
  return counted(t, 'forgeRun.verify.moreInTheWindow', more) + (said ? ` (${said})` : '');
}

/** What became of one object's records, in reading order: there, not there, changed, its lookups. */
function objectParts(t: TFunction, object: ForgeVerificationObject): string[] {
  if (object.error !== undefined)
    return [t('forgeRun.verify.objectUnread', { reason: object.error })];
  // An object the run wrote none of, and the platform wrote records of with
  // the run's — the contact role of an opportunity created with its contact:
  // what it wrote, and more of it in the run's window. "0 of 0 there" and
  // "no lookup the run set to check" said nothing of it.
  if (object.expected === 0 && (object.withTheirRecord ?? 0) > 0) {
    const more = object.moreInTheWindow ?? 0;
    return [
      t('forgeRun.verify.noneByTheRun'),
      counted(t, 'forgeRun.verify.withTheirRecordAlone', object.withTheirRecord ?? 0),
      ...(more > 0 ? [moreThanTheRun(t, object, more)] : []),
    ];
  }
  const parts = [
    t('forgeRun.verify.present', {
      present: formatNumber(object.present),
      expected: formatNumber(object.expected),
    }),
  ];
  // What the platform wrote with the run's records: the run's too.
  const withTheirRecord = object.withTheirRecord ?? 0;
  if (withTheirRecord > 0) {
    parts.push(counted(t, 'forgeRun.verify.withTheirRecord', withTheirRecord));
  }
  if (object.deleted > 0) parts.push(counted(t, 'forgeRun.verify.deleted', object.deleted));
  if (object.notVisible > 0)
    parts.push(counted(t, 'forgeRun.verify.notVisible', object.notVisible));
  if (object.changed > 0) parts.push(counted(t, 'forgeRun.verify.changed', object.changed));
  // More records of the object than the run wrote, by its user in its window.
  const more = object.moreInTheWindow ?? 0;
  if (more > 0) parts.push(moreThanTheRun(t, object, more));
  // The lookups the run or the target explains: counted apart, never as broken.
  const byTheRun = object.linksLeftEmptyByTheRun ?? 0;
  const leftEmpty = object.linksLeftEmptyByFilter ?? 0;
  const byAutomation = object.linksSetByAutomation ?? 0;
  const explained = byTheRun + leftEmpty + byAutomation;
  if (object.linksUnchecked !== undefined) {
    parts.push(t('forgeRun.verify.linksUnchecked', { reason: object.linksUnchecked }));
  } else if (object.linksChecked === 0) {
    parts.push(t('forgeRun.verify.noLinks'));
  } else if (object.linksBroken === 0 && explained === 0) {
    parts.push(counted(t, 'forgeRun.verify.linksHold', object.linksChecked));
  } else if (object.linksBroken === 0) {
    parts.push(
      counted(t, 'forgeRun.verify.linksHoldSome', object.linksChecked - explained, {
        checked: formatNumber(object.linksChecked),
      }),
    );
  } else {
    parts.push(
      counted(t, 'forgeRun.verify.linksBroken', object.linksBroken, {
        checked: formatNumber(object.linksChecked),
      }),
    );
  }
  if (object.linksUnchecked === undefined) {
    if (byTheRun > 0) parts.push(counted(t, 'forgeRun.verify.linksLeftEmptyByTheRun', byTheRun));
    if (leftEmpty > 0) parts.push(counted(t, 'forgeRun.verify.linksLeftEmptyByFilter', leftEmpty));
    if (byAutomation > 0) {
      parts.push(counted(t, 'forgeRun.verify.linksSetByAutomation', byAutomation));
    }
  }
  return parts;
}

/** Whether a lookup of the verification is one the run or the target explains. */
function explainsAny(verification: ForgeRunVerification): boolean {
  return verification.objects.some(
    (object) =>
      (object.linksLeftEmptyByTheRun ?? 0) +
        (object.linksLeftEmptyByFilter ?? 0) +
        (object.linksSetByAutomation ?? 0) >
      0,
  );
}

/** What a seed's lookup was to point at, by where its parents come from: see `ForgeVerificationLink.parents`. */
const POINTED_KEYS: Record<SeedLinkParents, string> = {
  run: 'forgeRun.verify.pointedRun',
  org: 'forgeRun.verify.pointedOrg',
  ids: 'forgeRun.verify.pointedIds',
  'run-or-org': 'forgeRun.verify.pointedRunOrOrg',
};

/** One lookup that does not point where the run set it, and why when the target says. */
function linkLine(t: TFunction, link: ForgeVerificationLink): string {
  // A seed's lookup, checked by what it points at: it was set to no one id.
  if (link.parents !== undefined) {
    const values = {
      record: link.recordId,
      field: link.field,
      found: link.found ?? '',
      pointed: t(POINTED_KEYS[link.parents], { object: link.expected }),
    };
    if (link.cause === 'automation') return t('forgeRun.verify.memberSetByAutomation', values);
    return t(
      link.found === null ? 'forgeRun.verify.memberEmpty' : 'forgeRun.verify.memberElsewhere',
      values,
    );
  }
  const values = {
    record: link.recordId,
    field: link.field,
    found: link.found ?? '',
    expected: link.expected,
  };
  if (link.cause === 'run') return t('forgeRun.verify.linkLeftEmptyByTheRun', values);
  if (link.cause === 'lookup-filter') return t('forgeRun.verify.linkLeftEmptyByFilter', values);
  if (link.cause === 'automation') return t('forgeRun.verify.linkSetByAutomation', values);
  return t(
    link.found === null ? 'forgeRun.verify.linkEmpty' : 'forgeRun.verify.linkElsewhere',
    values,
  );
}

/** Props for {@link ForgeVerificationView}. */
export interface ForgeVerificationViewProps {
  verification: ForgeRunVerification;
}

/**
 * What a verification of the run found: its verdict, how many readings it
 * took, per object the records there and those not, the lookups that do not
 * hold, and the records changed since the run, which a removal keeps.
 */
export const ForgeVerificationView: React.FC<ForgeVerificationViewProps> = ({ verification }) => {
  const { t } = useTranslation();
  const headingId = useId();
  const changed = verification.objects.flatMap((object) =>
    object.changedRecords.map((change) => ({ objectApiName: object.objectApiName, ...change })),
  );
  const changedCount = verification.objects.reduce((sum, object) => sum + object.changed, 0);
  return (
    <section
      aria-labelledby={headingId}
      data-testid="forge-verification"
      className="flex flex-col gap-1 text-[11px]"
    >
      <h4
        id={headingId}
        data-testid="forge-verification-verdict"
        className={cn('text-[11px] font-semibold', VERDICT_CLASSES[verification.verdict])}
      >
        {t(
          verification.verdict === 'verified' && explainsAny(verification)
            ? 'forgeRun.verify.verdictVerifiedExplained'
            : VERDICT_KEYS[verification.verdict],
        )}
      </h4>
      <p className="text-text-secondary">
        {counted(t, 'forgeRun.verify.readings', verification.attempts, {
          date:
            formatStoredDate(verification.verifiedAt, 'yyyy-MM-dd HH:mm') ??
            t('common.dateUnknown'),
        })}
      </p>
      <ul className="flex flex-col gap-1">
        {verification.objects.map((object) => (
          <li
            key={object.objectApiName}
            data-testid={`forge-verification-${object.objectApiName}`}
            className="text-text-secondary"
          >
            <span className="font-mono text-text-primary">{object.objectApiName}</span>
            {colon()}
            {objectParts(t, object).join(' · ')}
            {(object.brokenLinks.length > 0 ||
              (object.explainedLinks ?? []).length > 0 ||
              object.recycleBinUnread !== undefined ||
              object.createdUnread !== undefined) && (
              <ul className="ml-3 mt-0.5 list-disc list-inside wrap-break-word">
                {[...object.brokenLinks, ...(object.explainedLinks ?? [])].map((link) => (
                  <li key={`${link.recordId}:${link.field}`}>{linkLine(t, link)}</li>
                ))}
                {object.emptyPerhapsByTheRun !== undefined && (
                  <li>
                    {t('forgeRun.verify.emptyPerhapsByTheRun', {
                      fields: object.emptyPerhapsByTheRun.join(', '),
                    })}
                  </li>
                )}
                {object.recycleBinUnread !== undefined && (
                  <li>
                    {t('forgeRun.verify.recycleBinUnread', { reason: object.recycleBinUnread })}
                  </li>
                )}
                {object.createdUnread !== undefined && (
                  <li>{t('forgeRun.verify.createdUnread', { reason: object.createdUnread })}</li>
                )}
              </ul>
            )}
          </li>
        ))}
      </ul>
      {changedCount > 0 && (
        <div data-testid="forge-verification-changed" className="text-text-secondary">
          <p>{counted(t, 'forgeRun.verify.changedTitle', changedCount)}</p>
          <ul className="ml-3 mt-0.5 list-disc list-inside wrap-break-word">
            {changed.map((change) => (
              <li key={change.recordId}>
                {t('forgeRun.verify.changedRecord', {
                  object: change.objectApiName,
                  record: change.recordId,
                  date: localInstant(change.modifiedAt),
                })}
              </li>
            ))}
          </ul>
        </div>
      )}
      {verification.linksUnchecked !== undefined && (
        <p data-testid="forge-verification-links-unchecked" className="text-status-warning">
          {t('forgeRun.verify.linksUncheckedRun', { reason: verification.linksUnchecked })}
        </p>
      )}
      {verification.createdUnread !== undefined && (
        <p data-testid="forge-verification-created-unread" className="text-status-warning">
          {t('forgeRun.verify.createdUnread', { reason: verification.createdUnread })}
        </p>
      )}
    </section>
  );
};

/** Props for {@link ForgeResultsVerify}. */
export interface ForgeResultsVerifyProps {
  /** The run the results show. */
  run: ForgeExecutionResult;
}

/**
 * The verification of what the run on screen created, from its results: the
 * extension reads back from the target every record the run's history entry
 * says it created, once the target has settled, and the verdict is shown in
 * place — and kept on the entry, and on the results, whose report says it.
 * A run that anonymized offers the verification of its values beside it. A
 * simulation wrote nothing, and a run that created nothing, or was kept
 * before runs said what they created, has nothing to verify: no action is
 * offered.
 */
export const ForgeResultsVerify: React.FC<ForgeResultsVerifyProps> = ({ run }) => {
  const { t } = useTranslation();
  const hintId = useId();
  const verify = useBridgeMutation<VerifyAnswer>('forge:verify:request', {
    responseType: 'forge:verify:response',
    errorType: 'forge:verify:error',
    timeoutMs: VERIFY_TIMEOUT_MS,
  });
  const created = useMemo(() => forgeRunCreatedSome(run), [run]);
  const answered = verify.data?.verification;
  // The results on screen carry the verdict, as the run's entry does: the
  // report copied from them said nothing of it.
  useEffect(() => {
    if (!answered) return;
    useForgeStore.setState((state) =>
      state.result?.forgeId === run.forgeId
        ? { result: { ...state.result, verification: answered } }
        : {},
    );
  }, [answered, run.forgeId]);
  // A run whose ids were in a journal that is gone has nothing to read back by.
  if (run.dryRun === true || !created || !run.idRemapCreated || run.journalGone) return null;

  const verification = answered ?? run.verification;
  return (
    <div data-testid="forge-results-verify" className="flex flex-col gap-1.5">
      <Button
        variant="secondary"
        size="md"
        icon={<ShieldCheck size={14} />}
        loading={verify.loading}
        disabled={verify.loading}
        onClick={() => verify.mutate({ forgeId: run.forgeId })}
        aria-describedby={hintId}
        data-testid="forge-results-verify-run"
        className="self-start"
      >
        {verification ? t('forgeRun.verify.again') : t('forgeRun.verify.action')}
      </Button>
      <p id={hintId} className="text-xs text-text-secondary">
        {t('forgeRun.verify.hint')}
      </p>
      {verify.loading && (
        <p
          role="status"
          data-testid="forge-results-verifying"
          className="text-xs text-text-secondary"
        >
          {t('forgeRun.verify.verifying')}
        </p>
      )}
      {verify.error && (
        <ErrorBanner
          message={verify.error}
          code={verify.errorCode}
          module="forge"
          data-testid="forge-results-verify-error"
        />
      )}
      {verification && <ForgeVerificationView verification={verification} />}
      <ForgeResultsMasking run={run} />
      {/* What the target's automation did because of the run, once asked. */}
      <RunReactionPart module="forge" runId={run.forgeId} testId="forge-results-reaction" />
    </div>
  );
};
