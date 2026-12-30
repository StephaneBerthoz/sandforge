import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink } from 'lucide-react';
import {
  AUTO_PERSONAL_TEMPLATE_ID,
  FIELDS_NOT_RECORDED,
  NOT_ON_THIS_MACHINE,
  type DataOpsAnonymizeVerifyExportResponse,
  type DataOpsAnonymizeVerifyOpenResponse,
  type MaskingAttestationFormat,
  type MaskingToReadAs,
  type MaskingVerification,
  type MaskingVerdict,
} from '@sandforge/shared';
import { Button } from '../../components/ui/Button';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { formatNumber } from '../../utils/formatters';
import { objectReasonWords } from './dataOpsRefusal';
import { LocalCopiesBefore } from './LocalCopiesBefore';

/**
 * How long the page waits for a verification: a describe of each object and a
 * read of every two hundred records, up to the bound of a thousand requests.
 */
const VERIFY_TIMEOUT_MS = 30 * 60_000;

/** What the host answers an attestation's export with. */
type ExportAnswer = DataOpsAnonymizeVerifyExportResponse['payload'];

/** What the host answers the opening of a record with: what the browser did. */
type OpenAnswer = DataOpsAnonymizeVerifyOpenResponse['payload'];

/**
 * Why records were not compared, when it was not the org that refused the
 * read: the values the masking wrote over are on another host, or their file
 * no longer gives them all back.
 */
const NOT_READ_KEYS: Readonly<Record<string, string>> = {
  [NOT_ON_THIS_MACHINE]: 'dataops.verify.notHere',
  SNAPSHOT_DAMAGED: 'dataops.verify.damaged',
};

/**
 * Why a verification was refused, in the page's language: the values are no
 * longer on this machine, or the backup is no masking's.
 */
const REFUSED_KEYS: Readonly<Record<string, string>> = {
  BACKUP_NOT_FOUND: 'dataops.verify.refused.valuesGone',
  MASKING_NOT_VERIFIABLE: 'dataops.verify.refused.notAMasking',
};

/** What a text to read again holds. */
const TO_READ_KEYS: Readonly<Record<MaskingToReadAs, string>> = {
  sender: 'dataops.verify.clone.toReadAgain',
  words: 'dataops.verify.mayBeName',
};

/** The color each verdict is said in. */
const VERDICT_CLASS: Record<MaskingVerdict, string> = {
  clean: 'text-text-primary',
  left: 'text-status-error',
  incomplete: 'text-status-warning',
};

/** Props of {@link RecordIds}. */
interface RecordIdsProps {
  ids: readonly string[] | undefined;
  count: number;
  /** The object of the records, and the org they are in, which each button names. */
  object: string;
  org: string;
  onOpen: (recordId: string) => void;
}

/**
 * Record Ids, the first ones when the host gave fewer than the records it
 * counted: each a button that has the host open the record in the org, named
 * for what it opens, as Forge's Id map opens the records a run created.
 */
const RecordIds: React.FC<RecordIdsProps> = ({ ids, count, object, org, onOpen }) => {
  const { t } = useTranslation();
  if (!ids || ids.length === 0) return null;
  return (
    <p className="pl-4 font-mono text-[11px] text-text-secondary break-all select-text">
      {t(ids.length < count ? 'dataops.verify.idsFirst' : 'dataops.verify.ids')}{' '}
      {ids.map((id, at) => (
        <React.Fragment key={id}>
          {at > 0 && ', '}
          <button
            type="button"
            onClick={() => onOpen(id)}
            aria-label={t('dataops.verify.openRecord', { object, id, org })}
            data-testid="masking-verify-open"
            className="inline-flex items-center gap-1 font-mono text-text-primary underline decoration-dotted underline-offset-2 hover:decoration-solid"
          >
            {id}
            <ExternalLink size={10} aria-hidden="true" className="shrink-0" />
          </button>
        </React.Fragment>
      ))}
    </p>
  );
};

/**
 * What a verification found: its verdict, its counts, and per object each
 * masked field with a value left and each text field holding a value kept
 * elsewhere, with the Ids of their records to open or mask again. Never a
 * value: the host gives none. A Forge clone's — its copies set against the
 * source they were made from, Forge's results ask for it — says so in its
 * verdict and its counts, with the copies whose source is gone or changed
 * since the run, the contact points that still reach someone, and the texts
 * to read again, which the verdict does not count. Either names the people its
 * records point at whom it could look for nowhere, their names unread, and,
 * under the verdict, what no verification sees: the name of someone the run
 * did not hold.
 */
export const VerificationResult: React.FC<{
  found: MaskingVerification;
  onOpen: (recordId: string) => void;
}> = ({ found, onOpen }) => {
  const { t } = useTranslation();
  const compared = found.objects.reduce(
    (sum, o) => sum + o.fields.reduce((n, f) => n + f.compared, 0),
    0,
  );
  const { totals, reads, peopleNotRead = [] } = found;
  /** The org the records open in, as the page names it. */
  const orgName = found.org.name;
  const clone = found.from === 'clone';
  /** Whether a resume left fields personal in the org since its run began: said beside the verdict. */
  const resumeLeft = found.recognizedSince !== undefined || found.recognizedSinceUnread === true;
  const holdsToRead = (as: MaskingToReadAs): boolean =>
    found.objects.some(({ toReadAgain = [] }) => toReadAgain.some((again) => again.as === as));
  const sourceApart = (totals.sourceGone ?? 0) + (totals.changedInSource ?? 0);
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
        {/* Whose name a text keeps was looked for nowhere: a user's is said apart. */}
        {clone && found.verdict === 'clean' && found.ownersKept
          ? t('dataops.verify.clone.verdict.cleanOwnersKept')
          : clone
            ? t(`dataops.verify.clone.verdict.${found.verdict}`)
            : found.verdict === 'clean' && resumeLeft
              ? t('dataops.verify.verdict.cleanMasked')
              : t(`dataops.verify.verdict.${found.verdict}`)}
      </p>
      {found.recognizedSince && (
        <p className="text-status-warning" data-testid="masking-verify-not-masked">
          {t('dataops.verify.notMaskedSince', { fields: found.recognizedSince.join(', ') })}
        </p>
      )}
      {found.recognizedSinceUnread && (
        <p className="text-status-warning" data-testid="masking-verify-not-masked-unread">
          {t('dataops.verify.notMaskedSinceUnread')}
        </p>
      )}
      <p className="text-text-secondary" data-testid="masking-verify-cannot-see">
        {t(
          !clone
            ? found.template?.id === AUTO_PERSONAL_TEMPLATE_ID
              ? 'dataops.verify.cannotSeeAutomatic'
              : 'dataops.verify.cannotSee'
            : found.anonymizationMode === 'everything'
              ? 'dataops.verify.clone.cannotSee'
              : 'dataops.verify.clone.cannotSeeStandard',
        )}
      </p>
      <p className="text-text-secondary" data-testid="masking-verify-totals">
        {t(clone ? 'dataops.verify.clone.totals' : 'dataops.verify.totals', {
          kept: formatNumber(totals.kept),
          verified: formatNumber(totals.verified),
          gone: formatNumber(totals.gone),
          notRead: formatNumber(totals.notRead),
          requests: formatNumber(reads.requests),
          seconds: formatNumber(Math.round(reads.durationMs / 100) / 10),
        })}
      </p>
      {clone && sourceApart > 0 && (
        <p className="text-status-warning" data-testid="masking-verify-source-apart">
          {t('dataops.verify.clone.sourceApart', {
            gone: formatNumber(totals.sourceGone ?? 0),
            changed: formatNumber(totals.changedInSource ?? 0),
          })}
        </p>
      )}
      {found.sendersApart !== undefined && found.sendersApart > 0 && (
        <p className="text-text-secondary" data-testid="masking-verify-senders-apart">
          {t('runResults.namesInTexts.sendersApart', {
            count: found.sendersApart,
            formatted: formatNumber(found.sendersApart),
          })}
        </p>
      )}
      {peopleNotRead.map(({ objectApiName, code, people, from }) => (
        <p
          key={`${objectApiName} ${code} ${String(people === undefined)}`}
          className="text-status-warning"
          data-testid="masking-verify-people-not-read"
        >
          {people === undefined
            ? t('dataops.verify.peopleNotReadThrough', {
                object: objectApiName,
                from: from.join(', '),
                code,
              })
            : t('dataops.verify.peopleNotRead', {
                count: people,
                formatted: formatNumber(people),
                object: objectApiName,
                from: from.join(', '),
                code,
              })}
        </p>
      ))}
      {peopleNotRead.length > 0 && (
        <p className="text-text-secondary">{t('dataops.verify.peopleNotReadNext')}</p>
      )}
      {found.ownersKept && (
        <p className="text-text-secondary" data-testid="masking-verify-owners-kept">
          {t('dataops.verify.ownersKept')}
        </p>
      )}
      {reads.stoppedAtBound && (
        <p className="text-status-warning">
          {t('dataops.verify.stoppedAtBound', { max: formatNumber(reads.maxRequests) })}
        </p>
      )}
      {found.leftUnsaid && (
        <p className="text-status-warning" data-testid="masking-verify-left-unsaid">
          {t('dataops.verify.leftUnsaid')}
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
      {(found.slices?.notReached ?? []).map(({ objectApiName, records }) => (
        <p
          key={objectApiName}
          className="text-status-warning"
          data-testid={`masking-verify-not-reached-${objectApiName}`}
        >
          {records !== undefined
            ? t('dataops.verify.notReached', {
                count: records,
                formatted: formatNumber(records),
                object: objectApiName,
              })
            : t('dataops.verify.notReachedUnknown', { object: objectApiName })}
        </p>
      ))}
      {(found.slices?.lateNotCounted ?? []).map((object) => (
        <p
          key={object}
          className="text-status-warning"
          data-testid={`masking-verify-late-not-counted-${object}`}
        >
          {t('dataops.verify.lateNotCounted', { object })}
        </p>
      ))}
      {compared > 0 && totals.valuesLeft === compared && (
        <p className="text-text-secondary">
          {t(clone ? 'dataops.verify.clone.allLeft' : 'dataops.verify.allLeft')}
        </p>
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
                <RecordIds
                  ids={field.leftIds}
                  count={field.left}
                  object={object.objectApiName}
                  org={orgName}
                  onOpen={onOpen}
                />
              </div>
            ))}
          {object.fields
            .filter((field) => (field.alreadyFictional ?? 0) > 0)
            .map((field) => (
              <p
                key={`${field.fieldApiName}-fictional`}
                className="text-text-secondary"
                data-testid={`masking-verify-fictional-${object.objectApiName}-${field.fieldApiName}`}
              >
                {t('dataops.verify.clone.alreadyFictional', {
                  count: field.alreadyFictional,
                  formatted: formatNumber(field.alreadyFictional ?? 0),
                  object: object.objectApiName,
                  field: field.fieldApiName,
                })}
              </p>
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
              <RecordIds
                ids={found.ids}
                count={found.records}
                object={object.objectApiName}
                org={orgName}
                onOpen={onOpen}
              />
            </div>
          ))}
          {(object.reachable ?? []).map((reaches) => (
            <div
              key={`${reaches.fieldApiName}-${reaches.as}`}
              data-testid={`masking-verify-reachable-${object.objectApiName}-${reaches.fieldApiName}`}
            >
              <p>
                {t('dataops.verify.clone.reachable', {
                  count: reaches.records,
                  formatted: formatNumber(reaches.records),
                  object: object.objectApiName,
                  field: reaches.fieldApiName,
                  as: t(`dataops.verify.clone.as.${reaches.as}`),
                })}
              </p>
              <RecordIds
                ids={reaches.ids}
                count={reaches.records}
                object={object.objectApiName}
                org={orgName}
                onOpen={onOpen}
              />
            </div>
          ))}
          {(object.toReadAgain ?? []).map((again) => (
            <div
              key={`${again.fieldApiName}-${again.as}`}
              data-testid={
                `masking-verify-to-read-again-${object.objectApiName}-${again.fieldApiName}` +
                (again.as === 'words' ? '-words' : '')
              }
            >
              <p className="text-text-secondary">
                {t(TO_READ_KEYS[again.as], {
                  count: again.records,
                  formatted: formatNumber(again.records),
                  object: object.objectApiName,
                  field: again.fieldApiName,
                })}
              </p>
              <RecordIds
                ids={again.ids}
                count={again.records}
                object={object.objectApiName}
                org={orgName}
                onOpen={onOpen}
              />
            </div>
          ))}
          {object.notKept !== undefined && object.notKept > 0 && (
            <p
              className="text-status-warning"
              data-testid={`masking-verify-not-kept-${object.objectApiName}`}
            >
              {t('dataops.verify.leftUnmasked', {
                count: object.notKept,
                formatted: formatNumber(object.notKept),
                object: object.objectApiName,
              })}
            </p>
          )}
          {object.fieldsUnseen && object.fieldsUnseen.length > 0 && (
            <p className="text-status-warning">
              {t(clone ? 'dataops.verify.clone.unseen' : 'dataops.verify.unseen', {
                object: object.objectApiName,
                fields: object.fieldsUnseen.join(', '),
              })}
            </p>
          )}
          {object.fieldsNotWritten && object.fieldsNotWritten.length > 0 && (
            <p
              className="text-text-secondary"
              data-testid={`masking-verify-not-written-${object.objectApiName}`}
            >
              {t('dataops.verify.clone.notWritten', {
                object: object.objectApiName,
                fields: object.fieldsNotWritten.join(', '),
              })}
            </p>
          )}
          {object.fieldsNotAnonymized && object.fieldsNotAnonymized.length > 0 && (
            <p
              className="text-status-warning"
              data-testid={`masking-verify-not-anonymized-${object.objectApiName}`}
            >
              {t('dataops.verify.clone.notAnonymized', {
                object: object.objectApiName,
                fields: object.fieldsNotAnonymized.join(', '),
              })}
            </p>
          )}
          {clone && object.notReadCode === FIELDS_NOT_RECORDED ? (
            <p
              className="text-status-warning"
              data-testid={`masking-verify-not-recorded-${object.objectApiName}`}
            >
              {t('dataops.verify.clone.notRecorded', { object: object.objectApiName })}
            </p>
          ) : (
            object.notReadCode !== undefined && (
              <p className="text-status-warning">
                {t(NOT_READ_KEYS[object.notReadCode] ?? 'dataops.verify.notRead', {
                  object: object.objectApiName,
                  code: object.notReadCode,
                })}
              </p>
            )
          )}
        </div>
      ))}
      {holdsToRead('sender') && (
        <p className="text-text-secondary" data-testid="masking-verify-to-read-again-note">
          {t('dataops.verify.clone.toReadAgainNote')}
        </p>
      )}
      {holdsToRead('words') && (
        <p className="text-text-secondary" data-testid="masking-verify-may-be-name-note">
          {t('dataops.verify.mayBeNameNote')}
        </p>
      )}
    </div>
  );
};

/**
 * Save the attestation of a verification the host holds, in Markdown or in
 * JSON, and say where it went with the SHA-256 of its JSON: Masking's result
 * and Forge's results offer it beside what was found.
 */
export const AttestationExport: React.FC<{ verificationId: string }> = ({ verificationId }) => {
  const { t } = useTranslation();
  const exported = useBridgeMutation<ExportAnswer>('dataops:anonymize:verify:export', {
    responseType: 'dataops:anonymize:verify:export:response',
    errorType: 'dataops:error',
    // The dialog waits on the person choosing where the file goes.
    timeoutMs: 10 * 60_000,
  });
  const saved =
    exported.data && exported.data.verificationId === verificationId ? exported.data : null;
  const exportAs = (format: MaskingAttestationFormat): void => {
    exported.mutate({ verificationId, format });
  };
  return (
    <>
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
  const opener = useBridgeMutation<OpenAnswer>('dataops:anonymize:verify:open', {
    responseType: 'dataops:anonymize:verify:open:response',
    errorType: 'dataops:error',
  });
  const refusedKey = verify.errorCode !== null ? REFUSED_KEYS[verify.errorCode] : undefined;
  // An answer of another backup is not this one's.
  const found = verify.data && verify.data.backupId === backupId ? verify.data : null;
  /*
   * The page names the verification and the record; the host finds the org
   * and the object in the verification it holds, and builds the address.
   */
  const openRecord = (recordId: string): void => {
    if (found) opener.mutate({ verificationId: found.verificationId, recordId });
  };
  /** Why the last record asked for did not open, or null. */
  const openFailure =
    opener.error ??
    (opener.data?.status === 'error' ? objectReasonWords(opener.data.message, t) : null);

  return (
    <div className="flex flex-col gap-2" data-testid={`masking-verify-${backupId}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => verify.mutate({ orgId, backupId })}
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
          {refusedKey !== undefined ? t(refusedKey) : verify.error}
        </p>
      )}
      {found && !verify.loading && (
        <>
          <VerificationResult found={found} onOpen={openRecord} />
          {openFailure && !opener.loading && (
            <p
              role="alert"
              className="text-xs text-status-error"
              data-testid="masking-verify-open-error"
            >
              {openFailure}
            </p>
          )}
          {/* A verification of its own: what an earlier one saved is not said of it. */}
          <AttestationExport key={found.verificationId} verificationId={found.verificationId} />
          {/* No value left: the copies of the objects masked, taken up to the
              snapshot, hold the only values the masking wrote over, offered to
              be deleted. */}
          {found.verdict === 'clean' && found.keptAt !== undefined && found.objects.length > 0 && (
            <LocalCopiesBefore
              orgId={orgId}
              after="masking"
              before={found.keptAt}
              holding={{ objects: found.objects.map((object) => object.objectApiName) }}
              testId="masking-copies"
            />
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
