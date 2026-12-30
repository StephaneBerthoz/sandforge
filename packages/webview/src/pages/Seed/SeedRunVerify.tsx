import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { ShieldCheck } from 'lucide-react';
import type { SeedRunVerification } from '@sandforge/shared';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { Button } from '../../components/ui/Button';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import { formatNumber } from '../../utils/formatters';
import { ForgeVerificationView } from '../Forge/ForgeResultsVerify';
import { withColon } from '../../i18n/typography';

/**
 * How long a verification may take: every record read back, after a pause
 * and again until two readings agree, then every record's contact points.
 */
const VERIFY_TIMEOUT_MS = 300_000;

/** What `seed:verify` answers. */
interface VerifyAnswer {
  verification: SeedRunVerification;
}

/** A count in a sentence: the plural the count picks, the number as the reader writes it. */
function counted(t: TFunction, key: string, count: number): string {
  return t(key, { count, formatted: formatNumber(count) });
}

/** Props for {@link SeedVerificationParts}. */
export interface SeedVerificationPartsProps {
  verification: SeedRunVerification;
}

/**
 * What a verification of a Seed run adds to what the records come to: how
 * its lookups were checked, the email addresses and phone numbers someone
 * can be reached at, and its Knowledge articles. Field names and counts: no
 * value.
 */
export const SeedVerificationParts: React.FC<SeedVerificationPartsProps> = ({ verification }) => {
  const { t } = useTranslation();
  const points = verification.contactPoints;
  // A value someone can be reached at where the run drew one that reaches nobody.
  const unexpected = points.reachable > 0 && points.kept !== true;
  const knowledge = verification.knowledge;
  const knowledgeShort =
    knowledge !== undefined &&
    (knowledge.unchecked !== undefined ||
      knowledge.published < (knowledge.publishedSaid ?? 0) ||
      knowledge.linked < (knowledge.linkedSaid ?? 0));
  return (
    <div data-testid="seed-verification" className="flex flex-col gap-1 text-[11px]">
      <p data-testid="seed-verification-links" className="text-text-secondary">
        {verification.linksBy === 'declared'
          ? t('seedVerify.linksDeclared')
          : t('seedVerify.linksDescribed')}
      </p>
      <div
        data-testid="seed-verification-contact-points"
        className={unexpected ? 'text-status-warning' : 'text-text-secondary'}
      >
        <p>
          {points.reachable === 0 && points.records === 0
            ? t('seedVerify.contactPointsNoField')
            : points.reachable === 0
              ? counted(t, 'seedVerify.contactPointsNone', points.records)
              : counted(
                  t,
                  points.kept === true
                    ? 'seedVerify.contactPointsKept'
                    : 'seedVerify.contactPointsReachable',
                  points.reachable,
                )}
        </p>
        {points.fields.length > 0 && (
          <ul className="ml-3 mt-0.5 list-disc list-inside wrap-break-word">
            {points.fields.map((field) => (
              <li key={`${field.objectApiName}.${field.field}`} className="font-mono">
                {`${field.objectApiName}.${withColon(field.field)} ${formatNumber(field.values)}`}
              </li>
            ))}
          </ul>
        )}
        {points.unchecked !== undefined && (
          <p className="text-status-warning">
            {t('seedVerify.contactPointsUnchecked', { reason: points.unchecked })}
          </p>
        )}
      </div>
      {knowledge !== undefined && (
        <div
          data-testid="seed-verification-knowledge"
          className={knowledgeShort ? 'text-status-warning' : 'text-text-secondary'}
        >
          {knowledge.unchecked !== undefined ? (
            <p>{t('seedVerify.knowledgeUnchecked', { reason: knowledge.unchecked })}</p>
          ) : (
            <>
              <p>
                {t(
                  knowledge.publishedSaid === undefined
                    ? 'seedVerify.knowledgeOnline'
                    : 'seedVerify.knowledgeOnlineSaid',
                  {
                    published: formatNumber(knowledge.published),
                    articles: formatNumber(knowledge.articles),
                    said: formatNumber(knowledge.publishedSaid ?? 0),
                  },
                )}
              </p>
              <p>
                {t(
                  knowledge.linkedSaid === undefined
                    ? 'seedVerify.knowledgeLinked'
                    : 'seedVerify.knowledgeLinkedSaid',
                  {
                    linked: formatNumber(knowledge.linked),
                    said: formatNumber(knowledge.linkedSaid ?? 0),
                  },
                )}
              </p>
            </>
          )}
        </div>
      )}
    </div>
  );
};

/** Props for {@link SeedRunVerify}. */
export interface SeedRunVerifyProps {
  /** The run, by the id what it created is kept under: its result's `operationId`. */
  runId: string;
  /** Test id of the card. */
  testId?: string;
}

/**
 * The verification of what a Seed run wrote, from its results or the list of
 * earlier seeds: the extension reads back from the org what the run's file
 * says it created, once the org has settled, and the verdict is shown in
 * place. The records come to Forge's verdict, as Forge says it, the lookups
 * checked by what each points at; what Seed adds is said under it.
 */
export const SeedRunVerify: React.FC<SeedRunVerifyProps> = ({ runId, testId }) => {
  const { t } = useTranslation();
  const hintId = useId();
  const verify = useBridgeMutation<VerifyAnswer>('seed:verify', {
    responseType: 'seed:verify:response',
    errorType: 'seed:verify:error',
    timeoutMs: VERIFY_TIMEOUT_MS,
  });
  const verification = verify.data?.verification;
  return (
    <div data-testid={testId ?? 'seed-verify'} className="flex flex-col gap-1.5">
      <Button
        variant="secondary"
        size="md"
        icon={<ShieldCheck size={14} />}
        loading={verify.loading}
        disabled={verify.loading}
        onClick={() => verify.mutate({ runId })}
        aria-describedby={hintId}
        data-testid="seed-verify-run"
        className="self-start"
      >
        {verification ? t('seedVerify.again') : t('seedVerify.action')}
      </Button>
      <p id={hintId} className="text-xs text-text-secondary">
        {t('seedVerify.hint')}
      </p>
      {verify.loading && (
        <p role="status" data-testid="seed-verifying" className="text-xs text-text-secondary">
          {t('seedVerify.verifying')}
        </p>
      )}
      {verify.error && (
        <ErrorBanner
          message={verify.error}
          code={verify.errorCode}
          module="seed"
          data-testid="seed-verify-error"
        />
      )}
      {verification && (
        <>
          <ForgeVerificationView
            verification={{ ...verification, verdict: verification.recordsVerdict }}
          />
          <SeedVerificationParts verification={verification} />
        </>
      )}
    </div>
  );
};
