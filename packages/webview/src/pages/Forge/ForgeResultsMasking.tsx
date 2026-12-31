import React, { useEffect, useId } from 'react';
import { useTranslation } from 'react-i18next';
import { ScanSearch } from 'lucide-react';
import type {
  DataOpsAnonymizeVerifyOpenResponse,
  ForgeExecutionResult,
  MaskingVerification,
} from '@sandforge/shared';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { Button } from '../../components/ui/Button';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import { useForgeStore } from '../../stores/useForgeStore';
import { formatStoredDate } from '../../utils/formatters';
import { sayErrorsOf } from '../../utils/channelWords';
import { withoutItsStatement } from '../../utils/quotedStatement';
import { DATAOPS_ERRORS, dataOpsErrorWords } from '../DataOps/dataOpsRefusal';
import { AttestationExport, VerificationResult } from '../DataOps/MaskingVerify';

// Its attestation and its records are asked of DataOps, whose refusals say why.
sayErrorsOf(DATAOPS_ERRORS, dataOpsErrorWords);

/**
 * How long the page waits for the values: a describe of each object in both
 * orgs and a read of every two hundred copies and their sources, up to the
 * bound of a thousand requests.
 */
const VERIFY_VALUES_TIMEOUT_MS = 30 * 60_000;

/** What `forge:verify-masking:request` answers. */
interface ValuesAnswer {
  verification: MaskingVerification;
}

/** What the host answers the opening of a record with: what the browser did. */
type OpenAnswer = DataOpsAnonymizeVerifyOpenResponse['payload'];

/** Props for {@link ForgeResultsMasking}. */
export interface ForgeResultsMaskingProps {
  /** The run the results show, or one of the history. */
  run: ForgeExecutionResult;
  /**
   * On a run's line in the history: a small button, what it does as its
   * title, and what an earlier verification found folded under its date.
   */
  compact?: boolean;
}

/**
 * The verification of the values of what the run on screen created, for a
 * run that anonymized: the extension reads each copy in the target and its
 * source record in the org the run read from, and says what of the source is
 * left — a value in an anonymized field or elsewhere, an address or a number
 * that still reaches someone —, as DataOps verifies a masking, with the same
 * attestation. What it found is kept on the run's entry and on the results,
 * whose report says it. The history offers it too, of a run whose results
 * were left.
 */
export const ForgeResultsMasking: React.FC<ForgeResultsMaskingProps> = ({
  run,
  compact = false,
}) => {
  const { t } = useTranslation();
  const hintId = useId();
  const verify = useBridgeMutation<ValuesAnswer>('forge:verify-masking:request', {
    responseType: 'forge:verify-masking:response',
    errorType: 'forge:verify-masking:error',
    timeoutMs: VERIFY_VALUES_TIMEOUT_MS,
  });
  const opener = useBridgeMutation<OpenAnswer>('dataops:anonymize:verify:open', {
    responseType: 'dataops:anonymize:verify:open:response',
    errorType: 'dataops:error',
  });
  const answered = verify.data?.verification;
  // The results on screen carry what was found, as the run's entry does: the
  // report copied from them says it.
  useEffect(() => {
    if (!answered) return;
    useForgeStore.setState((state) =>
      state.result?.forgeId === run.forgeId
        ? { result: { ...state.result, maskingVerification: answered } }
        : {},
    );
  }, [answered, run.forgeId]);
  if (run.config?.anonymizePII !== true) return null;

  const found = answered ?? run.maskingVerification;
  /** Why the last record asked for did not open, or null. */
  const openFailure =
    opener.error ?? (opener.data?.status === 'error' ? opener.data.message : null);
  const whatWasFound = found && (
    <>
      <VerificationResult
        found={found}
        onOpen={(recordId) => opener.mutate({ verificationId: found.verificationId, recordId })}
      />
      {openFailure && !opener.loading && (
        <p role="alert" className="text-xs text-status-error">
          {withoutItsStatement(openFailure)}
        </p>
      )}
      <AttestationExport key={found.verificationId} verificationId={found.verificationId} />
    </>
  );
  return (
    <div data-testid="forge-results-masking" className="flex flex-col gap-1.5">
      <Button
        variant="secondary"
        size={compact ? 'sm' : 'md'}
        icon={<ScanSearch size={compact ? 11 : 14} />}
        loading={verify.loading}
        disabled={verify.loading}
        onClick={() => verify.mutate({ forgeId: run.forgeId })}
        {...(compact ? { title: t('forgeRun.masking.hint') } : { 'aria-describedby': hintId })}
        data-testid="forge-results-masking-run"
        className="self-start"
      >
        {found ? t('forgeRun.masking.again') : t('forgeRun.masking.action')}
      </Button>
      {!compact && (
        <p id={hintId} className="text-xs text-text-secondary">
          {t('forgeRun.masking.hint')}
        </p>
      )}
      {verify.loading && (
        <p
          role="status"
          data-testid="forge-results-masking-verifying"
          className="text-xs text-text-secondary"
        >
          {t('forgeRun.masking.verifying')}
        </p>
      )}
      {verify.error && (
        <ErrorBanner
          message={verify.error}
          code={verify.errorCode}
          module="forge"
          data-testid="forge-results-masking-error"
        />
      )}
      {found &&
        !verify.loading &&
        (compact ? (
          // Open on what was just asked for, folded on what an earlier one
          // found: a history of twenty runs stays one to read.
          <details open={answered !== undefined} data-testid="forge-results-masking-found">
            <summary className="cursor-pointer text-xs text-text-secondary">
              {t('forgeRun.masking.foundOn', {
                date: formatStoredDate(found.verifiedAt, 'yyyy-MM-dd HH:mm') ?? found.verifiedAt,
              })}
            </summary>
            <div className="mt-1.5 flex flex-col gap-1.5">{whatWasFound}</div>
          </details>
        ) : (
          whatWasFound
        ))}
    </div>
  );
};
