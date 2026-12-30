import React, { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FileCode, Loader2 } from 'lucide-react';
import {
  ALIAS_PLACEHOLDER,
  aliasWordOf,
  orgDisplayName,
  type ForgeRecordAsApexRequest,
  type ForgeRecordAsApexResponse,
  type SalesforceOrg,
} from '@sandforge/shared';
import { AdminCopy } from '../../components/ui/AdminCopy';
import { Button } from '../../components/ui/Button';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { useOperationCancel } from '../../hooks/useOperationCancel';
import { actStarted, useOutcomeFocus } from '../../hooks/useOutcomeFocus';
import { cn } from '../../theme';
import { heldButton } from '../../utils/heldButton';

/** The save dialog waits on a person, and a deep clone is read after it. */
const SAVE_THE_CLASS_MS = 1_800_000;

/** The most fields the page names in one sentence: the top of the class names them all. */
const FIELDS_NAMED = 10;

/** Props of {@link ForgeRecordAsApex}. */
export interface ForgeRecordAsApexProps {
  sourceOrg: SalesforceOrg | undefined;
  /** The record Id the form holds, read out of what was pasted; null when it holds none. */
  recordId: string | null;
  depth: ForgeRecordAsApexRequest['payload']['depth'];
  customDepth?: number;
  maxRecordsPerObject?: number;
  /** Why this record starts no clone, in the panel's words; absent when it may. */
  blocked?: string;
}

/** What a class saved holds, and the line that checks it. */
const SavedClass: React.FC<{
  saved: Extract<ForgeRecordAsApexResponse['payload'], { status: 'saved' }>;
  sourceOrg: SalesforceOrg | undefined;
}> = ({ saved, sourceOrg }) => {
  const { t } = useTranslation();
  const records = t('common.recordCount', { count: saved.records });
  const objects = t('common.objectCount', { count: saved.objects });
  const firstValues = saved.valuesAsRead.slice(0, FIELDS_NAMED).join(', ');
  const moreValues = saved.valuesAsRead.length - FIELDS_NAMED;
  const values =
    moreValues > 0
      ? t('forgeAsApex.moreFields', { fields: firstValues, count: moreValues })
      : firstValues;
  const savedSaid = useOutcomeFocus<HTMLParagraphElement>(saved);
  const unaliased = sourceOrg !== undefined && aliasWordOf(sourceOrg) === ALIAS_PLACEHOLDER;
  return (
    <div
      className="mt-1 flex flex-col gap-1 text-xs text-text-secondary"
      data-testid="forge-as-apex-saved"
    >
      <p
        ref={savedSaid}
        tabIndex={-1}
        className="break-words text-text-primary focus:outline-hidden"
        data-testid="forge-as-apex-saved-line"
      >
        {t('forgeAsApex.saved', { path: saved.path, records, objects })}
      </p>
      {saved.leftOut > 0 && <p>{t('forgeAsApex.leftOut', { count: saved.leftOut })}</p>}
      {saved.notCreated.length > 0 && (
        <p className="break-words">
          {t('forgeAsApex.notCreated', { objects: saved.notCreated.join(', ') })}
        </p>
      )}
      {saved.setupRecords?.map(({ objectApiName, names }) => (
        <p key={objectApiName} className="break-words" data-testid="forge-as-apex-setup-records">
          {t('forgeAsApex.setupRecords', { object: objectApiName, names })}
        </p>
      ))}
      {saved.moreObjects === true && (
        <p data-testid="forge-as-apex-more-objects">{t('forgeAsApex.moreObjects')}</p>
      )}
      {saved.textsAsRead.length > 0 && (
        <p className="break-words" data-testid="forge-as-apex-as-read">
          {t('forgeAsApex.asRead', { fields: saved.textsAsRead.join(', ') })}
        </p>
      )}
      {saved.valuesAsRead.length > 0 && (
        <p className="break-words" data-testid="forge-as-apex-values-as-read">
          {t('forgeAsApex.valuesAsRead', { fields: values })}
        </p>
      )}
      {saved.judgedByName.length > 0 && (
        <p className="break-words" data-testid="forge-as-apex-by-name">
          {t('forgeAsApex.judgedByName', { objects: saved.judgedByName.join(', ') })}
        </p>
      )}
      <p>{t('forgeAsApex.check')}</p>
      <code
        className="break-all rounded-sm bg-surface-1 px-2 py-1 font-mono text-text-primary"
        data-testid="forge-as-apex-check"
      >
        {saved.check}
      </code>
      <AdminCopy
        text={saved.check}
        testId="forge-as-apex-copy"
        labelKey="asCode.copyLine"
        copiedKey="asCode.copied"
      />
      {unaliased && <p>{t('asCode.noAlias', { org: orgDisplayName(sourceOrg) })}</p>}
    </div>
  );
};

/**
 * Save as an Apex test class, among the other ways to start from a record:
 * the class whose set-up creates the record and what its clone takes, read
 * from the source org alone. The one way with no target org to pick, since no
 * org is written to; every field told as personal is anonymized, whatever the form's
 * own anonymization says. The extension asks where to save the class, by
 * default where the project open in VS Code keeps its classes, and opens it.
 */
export const ForgeRecordAsApex: React.FC<ForgeRecordAsApexProps> = ({
  sourceOrg,
  recordId,
  depth,
  customDepth,
  maxRecordsPerObject,
  blocked,
}) => {
  const { t } = useTranslation();
  const request = useBridgeMutation<ForgeRecordAsApexResponse['payload']>(
    'forge:record-as-apex:request',
    {
      responseType: 'forge:record-as-apex:response',
      errorType: 'forge:record-as-apex:error',
      timeoutMs: SAVE_THE_CLASS_MS,
    },
  );
  const { mutate, data, error, loading, requestId } = request;
  const { requested, cancel } = useOperationCancel(loading ? requestId : null, {
    title: t('forgeAsApex.action'),
    message: t('forgeAsApex.cancelRefused'),
  });
  // What an answer is about: another record or org typed since is not it.
  const key = `${sourceOrg?.id ?? ''} ${recordId ?? ''}`;
  const [askedFor, setAskedFor] = useState<string | null>(null);
  const answered = !loading && askedFor === key;

  const save = useCallback(() => {
    if (!sourceOrg || recordId === null) return;
    actStarted();
    setAskedFor(key);
    mutate({
      sourceOrgId: sourceOrg.id,
      recordId,
      depth,
      ...(depth === 'custom' && customDepth !== undefined ? { customDepth } : {}),
      ...(maxRecordsPerObject !== undefined ? { maxRecordsPerObject } : {}),
    } satisfies ForgeRecordAsApexRequest['payload']);
  }, [mutate, key, sourceOrg, recordId, depth, customDepth, maxRecordsPerObject]);

  const missing = !sourceOrg || recordId === null ? t('forgeAsApex.needRecord') : blocked;
  const cancelled = answered && data?.status === 'cancelled';
  const cancelledSaid = useOutcomeFocus<HTMLParagraphElement>(cancelled ? data : null);
  const refusalSaid = useOutcomeFocus<HTMLParagraphElement>(answered ? error : null);
  const status = loading ? t('forgeAsApex.running') : cancelled ? t('forgeAsApex.cancelled') : null;
  return (
    <div className="mt-2 flex flex-col" data-testid="forge-as-apex">
      <button
        type="button"
        data-testid="forge-as-apex-btn"
        {...heldButton(save, { busy: loading, unavailable: missing !== undefined })}
        aria-describedby="forge-as-apex-hint"
        className={cn(
          'w-full py-2 rounded-lg text-xs font-medium',
          'border border-forge/30 bg-forge/5 text-hue-forge',
          'hover:bg-forge/10 hover:border-forge/50',
          'disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-forge/5',
          'aria-disabled:opacity-40 aria-disabled:cursor-not-allowed aria-disabled:hover:bg-forge/5',
          'transition-all flex items-center justify-center gap-2',
        )}
      >
        {loading ? <Loader2 size={12} className="animate-spin" /> : <FileCode size={12} />}
        {t('forgeAsApex.action')}
      </button>
      <p
        id="forge-as-apex-hint"
        data-testid="forge-as-apex-hint"
        className="text-[10px] text-text-secondary text-center"
      >
        {t('forgeAsApex.hint')}
        {missing !== undefined ? ` ${missing}` : ''}
      </p>
      <p
        ref={cancelledSaid}
        role="status"
        tabIndex={-1}
        data-testid="forge-as-apex-status"
        className="text-xs text-text-secondary focus:outline-hidden"
      >
        {status}
      </p>
      {loading && (
        <Button
          variant="secondary"
          size="sm"
          className="self-center"
          data-testid="forge-as-apex-cancel"
          disabled={requested}
          focusableWhenDisabled
          onClick={cancel}
        >
          {t('common.cancel')}
        </Button>
      )}
      {answered && error !== null && (
        <p
          ref={refusalSaid}
          role="alert"
          tabIndex={-1}
          data-testid="forge-as-apex-error"
          className="break-words text-xs text-status-error focus:outline-hidden"
        >
          {error}
        </p>
      )}
      {answered && data?.status === 'saved' && <SavedClass saved={data} sourceOrg={sourceOrg} />}
    </div>
  );
};
