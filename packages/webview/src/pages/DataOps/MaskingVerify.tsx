import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  DataOpsAnonymizeVerifyExportResponse,
  MaskingAttestationFormat,
  MaskingVerification,
  MaskingVerdict,
} from '@sandforge/shared';
import { Button } from '../../components/ui/Button';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { formatNumber } from '../../utils/formatters';

/**
 * How long the page waits for a verification: a describe of each object and a
 * read of every two hundred records, up to the bound of a thousand requests.
 */
const VERIFY_TIMEOUT_MS = 30 * 60_000;

/** What the host answers an attestation's export with. */
type ExportAnswer = DataOpsAnonymizeVerifyExportResponse['payload'];

/** The color each verdict is said in. */
const VERDICT_CLASS: Record<MaskingVerdict, string> = {
  clean: 'text-text-primary',
  left: 'text-status-error',
  incomplete: 'text-status-warning',
};

/** Record Ids, the first ones when the host gave fewer than the records it counted. */
const RecordIds: React.FC<{ ids: readonly string[] | undefined; count: number }> = ({
  ids,
  count,
}) => {
  const { t } = useTranslation();
  if (!ids || ids.length === 0) return null;
  return (
    <p className="pl-4 font-mono text-[11px] text-text-secondary break-all select-text">
      {t(ids.length < count ? 'dataops.verify.idsFirst' : 'dataops.verify.ids', {
        ids: ids.join(', '),
      })}
    </p>
  );
};

/**
 * What a verification found: its verdict, its counts, and per object each
 * masked field with a value left and each text field holding a value kept
 * elsewhere, with the Ids of their records to open or mask again. Never a
 * value: the host gives none.
 */
const VerificationResult: React.FC<{ found: MaskingVerification }> = ({ found }) => {
  const { t } = useTranslation();
  const compared = found.objects.reduce(
    (sum, o) => sum + o.fields.reduce((n, f) => n + f.compared, 0),
    0,
  );
  const { totals, reads } = found;
  return (
    <div
      className="flex flex-col gap-1 text-xs text-text-primary"
      data-testid="masking-verify-result"
    >
      <p
        role="status"
        className={`font-medium ${VERDICT_CLASS[found.verdict]}`}
        data-testid="masking-verify-verdict"
        data-verdict={found.verdict}
      >
        {t(`dataops.verify.verdict.${found.verdict}`)}
      </p>
      <p className="text-text-secondary" data-testid="masking-verify-totals">
        {t('dataops.verify.totals', {
          kept: formatNumber(totals.kept),
          verified: formatNumber(totals.verified),
          gone: formatNumber(totals.gone),
          notRead: formatNumber(totals.notRead),
          requests: formatNumber(reads.requests),
          seconds: formatNumber(Math.round(reads.durationMs / 100) / 10),
        })}
      </p>
      {reads.stoppedAtBound && (
        <p className="text-status-warning">
          {t('dataops.verify.stoppedAtBound', { max: formatNumber(reads.maxRequests) })}
        </p>
      )}
      {found.slices && (
        <p className="text-text-secondary">
          {t('dataops.verify.slices', {
            read: formatNumber(found.slices.read),
            restored: formatNumber(found.slices.restored),
            notTaken: formatNumber(found.slices.notTaken),
            notKept: formatNumber(totals.notKept),
          })}
        </p>
      )}
      {compared > 0 && totals.valuesLeft === compared && (
        <p className="text-text-secondary">{t('dataops.verify.allLeft')}</p>
      )}
      {(found.history ?? []).map((history) => (
        <p
          key={history.objectApiName}
          className={(history.left ?? 0) > 0 ? 'text-status-error' : 'text-text-secondary'}
          data-testid={`masking-verify-history-${history.objectApiName}`}
        >
          {history.notTracked
            ? t('dataops.verify.history.notTracked', { object: history.objectApiName })
            : history.unread !== undefined
              ? t('dataops.verify.history.unread', {
                  object: history.objectApiName,
                  code: history.unread,
                })
              : (history.left ?? 0) > 0
                ? t('dataops.verify.history.left', {
                    count: history.left,
                    formatted: formatNumber(history.left ?? 0),
                    object: history.objectApiName,
                    history: history.historyObject,
                  })
                : t('dataops.verify.history.none', {
                    object: history.objectApiName,
                    history: history.historyObject,
                  })}
        </p>
      ))}
      {found.objects.map((object) => (
        <div key={object.objectApiName} className="flex flex-col gap-0.5">
          {object.fields
            .filter((field) => field.left > 0)
            .map((field) => (
              <div
                key={field.fieldApiName}
                data-testid={`masking-verify-left-${object.objectApiName}-${field.fieldApiName}`}
              >
                <p>
                  {t('dataops.verify.fieldLeft', {
                    count: field.left,
                    formatted: formatNumber(field.left),
                    object: object.objectApiName,
                    field: field.fieldApiName,
                    compared: formatNumber(field.compared),
                  })}
                </p>
                <RecordIds ids={field.leftIds} count={field.left} />
              </div>
            ))}
          {object.elsewhere.map((found) => (
            <div
              key={`${found.fieldApiName}-${found.as}`}
              data-testid={`masking-verify-elsewhere-${object.objectApiName}-${found.fieldApiName}-${found.as}`}
            >
              <p>
                {t('dataops.verify.elsewhere', {
                  count: found.records,
                  formatted: formatNumber(found.records),
                  object: object.objectApiName,
                  field: found.fieldApiName,
                  as: t(`dataops.verify.as.${found.as}`),
                })}
              </p>
              <RecordIds ids={found.ids} count={found.records} />
            </div>
          ))}
          {object.fieldsUnseen && object.fieldsUnseen.length > 0 && (
            <p className="text-status-warning">
              {t('dataops.verify.unseen', {
                object: object.objectApiName,
                fields: object.fieldsUnseen.join(', '),
              })}
            </p>
          )}
          {object.notReadCode !== undefined && (
            <p className="text-status-warning">
              {t('dataops.verify.notRead', {
                object: object.objectApiName,
                code: object.notReadCode,
              })}
            </p>
          )}
        </div>
      ))}
    </div>
  );
};

/** MaskingVerify component props. */
export interface MaskingVerifyProps {
  /** The org the masking wrote to, by its id in the registry. */
  orgId: string;
  /** The snapshot a masking run took, or the set of slices of a run in slices. */
  backupId: string;
}

/**
 * Verify the masking whose values a backup kept: Masking's result and the
 * Backups tab offer it beside the snapshot of a masking run, or its set of
 * slices. The host reads the masked records again and compares them with
 * what was kept; the page shows what it found, and saves its attestation,
 * Markdown or JSON, which holds no value and no record Id.
 */
export const MaskingVerify: React.FC<MaskingVerifyProps> = ({ orgId, backupId }) => {
  const { t } = useTranslation();
  const hintId = useId();
  const verify = useBridgeMutation<MaskingVerification>('dataops:anonymize:verify', {
    responseType: 'dataops:anonymize:verify:response',
    errorType: 'dataops:error',
    timeoutMs: VERIFY_TIMEOUT_MS,
  });
  const exported = useBridgeMutation<ExportAnswer>('dataops:anonymize:verify:export', {
    responseType: 'dataops:anonymize:verify:export:response',
    errorType: 'dataops:error',
    // The dialog waits on the person choosing where the file goes.
    timeoutMs: 10 * 60_000,
  });
  // An answer of another backup is not this one's.
  const found = verify.data && verify.data.backupId === backupId ? verify.data : null;
  const saved =
    exported.data && found && exported.data.verificationId === found.verificationId
      ? exported.data
      : null;
  const exportAs = (format: MaskingAttestationFormat): void => {
    if (found) exported.mutate({ verificationId: found.verificationId, format });
  };

  return (
    <div className="flex flex-col gap-2" data-testid={`masking-verify-${backupId}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            exported.reset();
            verify.mutate({ orgId, backupId });
          }}
          loading={verify.loading}
          focusableWhenDisabled
          aria-describedby={hintId}
          data-testid="masking-verify-btn"
        >
          {verify.loading ? t('dataops.verify.running') : t('dataops.verify.button')}
        </Button>
        <span id={hintId} className="text-xs text-text-secondary">
          {t('dataops.verify.hint')}
        </span>
      </div>
      {verify.error && !verify.loading && (
        <p role="alert" className="text-xs text-status-error" data-testid="masking-verify-error">
          {verify.error}
        </p>
      )}
      {found && !verify.loading && (
        <>
          <VerificationResult found={found} />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => exportAs('markdown')}
              disabled={exported.loading}
              focusableWhenDisabled
              data-testid="masking-verify-export-md"
            >
              {t('dataops.verify.exportMarkdown')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => exportAs('json')}
              disabled={exported.loading}
              focusableWhenDisabled
              data-testid="masking-verify-export-json"
            >
              {t('dataops.verify.exportJson')}
            </Button>
          </div>
          <p className="text-xs text-text-secondary">{t('dataops.verify.exportNote')}</p>
          {saved && (
            <p
              role="status"
              className="text-xs text-text-secondary break-all"
              data-testid="masking-verify-exported"
            >
              {saved.saved.status === 'saved'
                ? t('dataops.verify.exported', { path: saved.saved.path, sha256: saved.sha256 })
                : t('dataops.verify.exportCancelled')}
            </p>
          )}
          {exported.error && !exported.loading && (
            <p role="alert" className="text-xs text-status-error">
              {exported.error}
            </p>
          )}
        </>
      )}
    </div>
  );
};

/**
 * Said in place of Verify the masking after a run that kept no values: there
 * is nothing to compare the org with, and the way to keep them next time.
 */
export const MaskingNotVerifiable: React.FC = () => {
  const { t } = useTranslation();
  return (
    <p className="text-xs text-text-secondary" data-testid="masking-verify-not-kept">
      {t('dataops.verify.notKept')}
    </p>
  );
};
