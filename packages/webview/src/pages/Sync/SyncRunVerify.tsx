import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { ShieldCheck } from 'lucide-react';
import type { SyncRewrittenObject, SyncRunVerification } from '@sandforge/shared';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { Button } from '../../components/ui/Button';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import { formatNumber } from '../../utils/formatters';
import { PeopleNotRead } from '../DataOps/PeopleNotRead';
import { ForgeVerificationView } from '../Forge/ForgeResultsVerify';
import { colon, withColon, semicolon } from '../../i18n/typography';

/**
 * How long a verification may take: every record read back, after a pause
 * and again until two readings agree, then a sample of each object read in
 * both orgs, then every record's contact points.
 */
const VERIFY_TIMEOUT_MS = 300_000;

/** What `sync:verify` answers. */
interface VerifyAnswer {
  verification: SyncRunVerification;
}

/** A count in a sentence: the plural the count picks, the number as the reader writes it. */
function counted(t: TFunction, key: string, count: number, extra: Record<string, string> = {}) {
  return t(key, { count, formatted: formatNumber(count), ...extra });
}

/** What the comparison of one object's sample with its source found, in reading order. */
function rewrittenParts(t: TFunction, object: SyncRewrittenObject): string[] {
  if (object.unchecked !== undefined) {
    return [t('syncVerify.objectUnchecked', { reason: object.unchecked })];
  }
  const parts = [
    object.compared === 0
      ? t('syncVerify.noneCompared')
      : counted(t, 'syncVerify.compared', object.compared),
  ];
  if (object.notInTarget !== undefined && object.notInTarget > 0) {
    parts.push(counted(t, 'syncVerify.notInTarget', object.notInTarget));
  }
  if (object.targetChanged > 0) {
    parts.push(counted(t, 'syncVerify.targetChanged', object.targetChanged));
  }
  if (object.sourceChanged > 0) {
    parts.push(counted(t, 'syncVerify.sourceChanged', object.sourceChanged));
  }
  if (object.notInSource > 0) parts.push(counted(t, 'syncVerify.notInSource', object.notInSource));
  // The fields the run anonymized hold its pseudonyms: not compared.
  if (object.anonymized && object.anonymized.length > 0) {
    parts.push(
      counted(t, 'syncVerify.anonymizedApart', object.anonymized.length, {
        fields: object.anonymized.join(', '),
      }),
    );
  }
  // The short texts it read for personal data, apart: most hold what the
  // source holds, and said among the fields it anonymized they counted as
  // pseudonyms.
  if (object.shortTexts && object.shortTexts.length > 0) {
    parts.push(
      counted(t, 'syncVerify.shortTextsApart', object.shortTexts.length, {
        fields: object.shortTexts.join(', '),
      }),
    );
  }
  // Nothing compared says nothing of the fields: "0 records compared ·
  // every field as the run wrote it" vouched for records no one had read.
  if (object.compared > 0 && object.fields.length === 0) parts.push(t('syncVerify.asWritten'));
  for (const field of object.fields) {
    parts.push(counted(t, 'syncVerify.rewrittenField', field.records, { field: field.field }));
  }
  return parts;
}

/** What is said of the names of the source left in a text, and of the words that may be one. */
const NAMES_KEYS = {
  namesLeft: 'syncVerify.namesLeft',
  namesToRead: 'syncVerify.namesToRead',
} as const;

/** The names of the source found in the texts the run anonymized, of every object, a line each. */
function namesInTexts(
  t: TFunction,
  { rewritten }: SyncRunVerification,
  held: keyof typeof NAMES_KEYS,
): string[] {
  return rewritten.flatMap((object) =>
    (object[held] ?? []).map(({ field, records }) =>
      counted(t, NAMES_KEYS[held], records, { field: `${object.objectApiName}.${field}` }),
    ),
  );
}

/** Props for {@link SyncVerificationParts}. */
export interface SyncVerificationPartsProps {
  verification: SyncRunVerification;
}

/**
 * What a verification of a Sync run adds to what the records come to: what
 * the run wrote of each object, the fields it left as the source holds them
 * though they hold personal data, those the target holds otherwise than
 * the run wrote them on the sample compared, and the email addresses and
 * phone numbers someone can be reached at. Field names and counts: no value.
 */
export const SyncVerificationParts: React.FC<SyncVerificationPartsProps> = ({ verification }) => {
  const { t } = useTranslation();
  const points = verification.contactPoints;
  const rewritten = verification.rewritten.some((object) => object.fields.length > 0);
  const leftAsRead = Object.entries(verification.leftAsRead ?? {}).flatMap(([object, fields]) =>
    fields.map((field) => `${object}.${field}`),
  );
  // A value someone can be reached at that the run should have written unreachable.
  const unexpected = points.reachable > 0 && points.kept !== true;
  const left = namesInTexts(t, verification, 'namesLeft');
  const toRead = namesInTexts(t, verification, 'namesToRead');
  return (
    <div data-testid="sync-verification" className="flex flex-col gap-1 text-[11px]">
      <p data-testid="sync-verification-writes" className="text-text-secondary">
        {verification.writes
          .map((w) =>
            [
              w.objectApiName,
              w.created > 0 ? counted(t, 'syncVerify.created', w.created) : '',
              w.updated > 0 ? counted(t, 'syncVerify.updated', w.updated) : '',
            ]
              .filter(Boolean)
              .join(' · '),
          )
          .join(semicolon())}
      </p>
      {/* Compared with the source they are the same: the verdict says nothing of them. */}
      {leftAsRead.length > 0 && (
        <p data-testid="sync-verification-left-as-read" className="text-status-warning">
          {counted(t, 'syncVerify.leftAsRead', leftAsRead.length, {
            fields: leftAsRead.join(', '),
          })}
        </p>
      )}
      {verification.rewrittenUnchecked !== undefined ? (
        <p data-testid="sync-verification-fields-unchecked" className="text-status-warning">
          {t('syncVerify.fieldsUnchecked', { reason: verification.rewrittenUnchecked })}
        </p>
      ) : (
        verification.rewritten.length > 0 && (
          <div data-testid="sync-verification-fields" className="text-text-secondary">
            <p>{t('syncVerify.fieldsTitle')}</p>
            <ul className="ml-3 mt-0.5 list-disc list-inside wrap-break-word">
              {verification.rewritten.map((object) => (
                <li key={object.objectApiName}>
                  <span className="font-mono text-text-primary">{object.objectApiName}</span>
                  {colon()}
                  {rewrittenParts(t, object).join(' · ')}
                </li>
              ))}
            </ul>
            {rewritten && (
              <p>
                {t(
                  verification.rewritten.some((object) => object.anonymizationUnknown)
                    ? 'syncVerify.rewrittenNoteUnknown'
                    : 'syncVerify.rewrittenNote',
                )}
              </p>
            )}
          </div>
        )
      )}
      {left.map((line) => (
        <p key={line} data-testid="sync-verification-names-left" className="text-status-warning">
          {line}
        </p>
      ))}
      {toRead.map((line) => (
        <p key={line} data-testid="sync-verification-names-to-read" className="text-text-secondary">
          {line}
        </p>
      ))}
      {verification.peopleNotRead && (
        <PeopleNotRead people={verification.peopleNotRead} testId="sync-verification-not-read" />
      )}
      <div
        data-testid="sync-verification-contact-points"
        className={unexpected ? 'text-status-warning' : 'text-text-secondary'}
      >
        <p>
          {points.reachable === 0 && points.records === 0
            ? t('syncVerify.contactPointsNoField')
            : points.reachable === 0
              ? counted(t, 'syncVerify.contactPointsNone', points.records)
              : counted(
                  t,
                  points.kept === true
                    ? 'syncVerify.contactPointsKept'
                    : 'syncVerify.contactPointsReachable',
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
            {t('syncVerify.contactPointsUnchecked', { reason: points.unchecked })}
          </p>
        )}
      </div>
    </div>
  );
};

/**
 * The words of the verdict of a verification its contact points, its texts or
 * its samples leave short of what its records come to — an address someone
 * can be reached at that the run should have hidden, a name of the source
 * left in a text it anonymized, contact points not all read, or the read of a
 * sample an org did not answer —, as the command line heads it and the audit
 * trail keeps it; none when the records' verdict is the verification's.
 */
function overallVerdictKey(verification: SyncRunVerification): string | undefined {
  if (verification.verdict === verification.recordsVerdict) return undefined;
  const points = verification.contactPoints;
  if (points.reachable > 0 && points.kept !== true) return 'syncVerify.verdictPartialReachable';
  if (verification.rewritten.some(({ namesLeft }) => namesLeft !== undefined)) {
    return 'syncVerify.verdictPartialNames';
  }
  return points.unchecked !== undefined
    ? 'syncVerify.verdictPartialUnchecked'
    : 'syncVerify.verdictPartialNotCompared';
}

/** Props for {@link SyncRunVerify}. */
export interface SyncRunVerifyProps {
  /** The run, by the id what it wrote is kept under (`SyncRunCreated.runId`). */
  runId: string;
  /** Test id of the card. */
  testId?: string;
}

/**
 * The verification of what a Sync run wrote, from its results or its
 * history entry: the extension reads back from the target what the run's
 * file says it created and wrote over, once the target has settled, and the
 * verdict is shown in place. The records come to Forge's verdict, as Forge
 * says it; what Sync adds is said under it. A verification its contact
 * points or its texts leave partial is headed with that verdict first: headed by the
 * records' green Verified alone, the panel said otherwise than the command
 * line, which exits 3, and the audit trail.
 */
export const SyncRunVerify: React.FC<SyncRunVerifyProps> = ({ runId, testId }) => {
  const { t } = useTranslation();
  const hintId = useId();
  const verify = useBridgeMutation<VerifyAnswer>('sync:verify', {
    responseType: 'sync:verify:response',
    errorType: 'sync:verify:error',
    timeoutMs: VERIFY_TIMEOUT_MS,
  });
  const verification = verify.data?.verification;
  const overall = verification ? overallVerdictKey(verification) : undefined;
  return (
    <div data-testid={testId ?? 'sync-verify'} className="flex flex-col gap-1.5">
      <Button
        variant="secondary"
        size="md"
        icon={<ShieldCheck size={14} />}
        loading={verify.loading}
        disabled={verify.loading}
        onClick={() => verify.mutate({ runId })}
        aria-describedby={hintId}
        data-testid="sync-verify-run"
        className="self-start"
      >
        {verification ? t('syncVerify.again') : t('syncVerify.action')}
      </Button>
      <p id={hintId} className="text-xs text-text-secondary">
        {t('syncVerify.hint')}
      </p>
      {verify.loading && (
        <p role="status" data-testid="sync-verifying" className="text-xs text-text-secondary">
          {t('syncVerify.verifying')}
        </p>
      )}
      {verify.error && (
        <ErrorBanner
          message={verify.error}
          code={verify.errorCode}
          data-testid="sync-verify-error"
        />
      )}
      {verification && (
        <>
          {overall !== undefined && (
            <p
              data-testid="sync-verification-verdict"
              className="text-[11px] font-semibold text-status-warning"
            >
              {t(overall)}
            </p>
          )}
          <ForgeVerificationView
            verification={{ ...verification, verdict: verification.recordsVerdict }}
          />
          <SyncVerificationParts verification={verification} />
        </>
      )}
    </div>
  );
};
