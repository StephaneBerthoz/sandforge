import { useState, useCallback, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { BaseMessage, ForgePreviewErrorMessage } from '@sandforge/shared';
import { useSendMessage, useMessageListener } from '../../hooks/useMessageBus';
import { buildMessage } from '../../bridge/messageHelpers';
import { extractRecordId } from '../../utils/recordId';
import { codedErrorWords } from '../../utils/runCheckpoint';
import type { RecordPreview } from './forgeUtils';

/** Return type for the useRecordPreview hook. */
export interface RecordPreviewState {
  /** Preview data for the current record, or null when not loaded. */
  preview: RecordPreview | null;
  /** Whether a preview request is in flight. */
  previewLoading: boolean;
  /** Error message from the last preview request, if any. */
  previewError: string | null;
  /**
   * The source org picked holds no record of the id, or none the user
   * connected there sees (`RECORD_NOT_FOUND`), or no object of its prefix
   * (`UNKNOWN_KEY_PREFIX`): a clone from it would read nothing of its root.
   */
  previewNotInSource: boolean;
  /**
   * The record is of an object no clone writes — a profile, a permission
   * set, a file — (`ROOT_NEVER_CLONED`): no clone starts from it, and the
   * extension read nothing of it.
   */
  previewRootNeverCloned: boolean;
  /** Fetch a preview of the record from the source org. */
  handlePreview: () => void;
  /** Clear both preview and error (used when the record input changes). */
  resetPreview: () => void;
  /** Dismiss the preview card only (keeps a standing error visible). */
  closePreview: () => void;
}

/**
 * Hook managing the record preview lifecycle for the Forge input form:
 * bridge request/response listeners, loading/error state, and the
 * auto-trigger debounce that fires when the record ID becomes valid.
 */
export function useRecordPreview(recordId: string, sourceOrgId: string): RecordPreviewState {
  const sendMessage = useSendMessage();

  const [preview, setPreview] = useState<RecordPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewNotInSource, setPreviewNotInSource] = useState(false);
  const [previewRootNeverCloned, setPreviewRootNeverCloned] = useState(false);
  /** The id the last preview asked for, which the words of a record not found name. */
  const requestedIdRef = useRef('');
  const { t } = useTranslation();

  /**
   * Last-call-wins correlation guard. The extension echoes the request id as
   * `correlationId` on responses built with buildResponse — without a guard,
   * a late response from a superseded request would overwrite the preview of
   * the record the user is currently editing. `null` means no request was
   * sent yet (uncorrelated responses keep the legacy behavior, e.g. tests);
   * `''` means the input was reset and any correlated response is stale.
   */
  const pendingRequestIdRef = useRef<string | null>(null);

  /** True only when the response positively correlates to a DIFFERENT request. */
  const isStaleResponse = useCallback((correlationId: string | undefined): boolean => {
    const pending = pendingRequestIdRef.current;
    return pending != null && correlationId != null && correlationId !== pending;
  }, []);

  useMessageListener<BaseMessage & { payload: RecordPreview }>(
    'forge:preview:response',
    useCallback(
      (msg) => {
        if (isStaleResponse(msg.correlationId)) return;
        setPreview(msg.payload);
        setPreviewLoading(false);
        setPreviewError(null);
        setPreviewNotInSource(false);
        setPreviewRootNeverCloned(false);
      },
      [isStaleResponse],
    ),
  );

  useMessageListener<BaseMessage & { payload: ForgePreviewErrorMessage['payload'] }>(
    'forge:preview:error',
    useCallback(
      (msg) => {
        if (isStaleResponse(msg.correlationId)) return;
        setPreviewLoading(false);
        const { code, orgName, message, objectApiName, rootKind } = msg.payload;
        // A record no clone starts from, said in the page's language with the
        // way to what it stands for: users and their access, a file, setup.
        const neverCloned = code === 'ROOT_NEVER_CLONED' && objectApiName !== undefined;
        setPreviewRootNeverCloned(neverCloned);
        if (neverCloned) {
          setPreviewNotInSource(false);
          setPreviewError(
            t(
              rootKind === 'access'
                ? 'forge.previewRootUsersAccess'
                : rootKind === 'file'
                  ? 'forge.previewRootFile'
                  : 'forge.previewRootNeverCloned',
              { object: objectApiName },
            ),
          );
          return;
        }
        // A record the source does not hold is said in the page's language,
        // naming the org it was looked for in: "Record not found: 003…"
        // named none, and a record pasted from another org read as one gone.
        const notInSource = code === 'RECORD_NOT_FOUND' || code === 'UNKNOWN_KEY_PREFIX';
        setPreviewNotInSource(notInSource);
        if (notInSource && orgName) {
          const record = requestedIdRef.current;
          setPreviewError(
            code === 'RECORD_NOT_FOUND'
              ? t('forge.previewRecordNotFound', { record, org: orgName })
              : t('forge.previewUnknownPrefix', { prefix: record.slice(0, 3), org: orgName }),
          );
          return;
        }
        setPreviewError(codedErrorWords(msg.payload, t) ?? message);
      },
      [isStaleResponse, t],
    ),
  );

  /** Clear preview + error — called when the user edits the record input. */
  const resetPreview = useCallback(() => {
    // Invalidate the in-flight request: its late response must not
    // re-populate the preview the user just cleared.
    pendingRequestIdRef.current = '';
    // Nothing waits any more: left loading, the next id was never previewed.
    setPreviewLoading(false);
    setPreview(null);
    setPreviewError(null);
    setPreviewNotInSource(false);
    setPreviewRootNeverCloned(false);
  }, []);

  /** Dismiss only the preview card (close button on the card). */
  const closePreview = useCallback(() => {
    setPreview(null);
  }, []);

  /** Fetch a preview of the record from the source org. */
  const handlePreview = useCallback(() => {
    const id = extractRecordId(recordId);
    if (!id || !sourceOrgId) return;
    setPreviewLoading(true);
    setPreviewError(null);
    setPreviewNotInSource(false);
    setPreviewRootNeverCloned(false);
    setPreview(null);
    requestedIdRef.current = id;
    const request = buildMessage<{ recordId: string; orgId: string }>('forge:preview', {
      recordId: id,
      orgId: sourceOrgId,
    });
    pendingRequestIdRef.current = request.id;
    sendMessage(request);
  }, [recordId, sourceOrgId, sendMessage]);

  /* ---- Auto-trigger preview when record ID is valid ---- */
  const previewTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Mirror loading state in a ref so the debounce effect only re-runs when
  // the inputs change — depending on `previewLoading` directly would
  // re-schedule a preview after every response and loop forever.
  const previewLoadingRef = useRef(previewLoading);
  previewLoadingRef.current = previewLoading;
  /** The record and the org what is shown was asked for, which any other makes stale. */
  const askedForRef = useRef('');
  useEffect(() => {
    if (previewTimerRef.current) clearTimeout(previewTimerRef.current);
    const asked = `${recordId}|${sourceOrgId}`;
    if (askedForRef.current !== asked) {
      askedForRef.current = asked;
      previewLoadingRef.current = false;
      resetPreview();
    }
    const id = extractRecordId(recordId);
    if (id && sourceOrgId && !previewLoadingRef.current) {
      previewTimerRef.current = setTimeout(() => handlePreview(), 400);
    }
    return () => {
      if (previewTimerRef.current) clearTimeout(previewTimerRef.current);
    };
  }, [recordId, sourceOrgId, handlePreview, resetPreview]);

  return {
    preview,
    previewLoading,
    previewError,
    previewNotInSource,
    previewRootNeverCloned,
    handlePreview,
    resetPreview,
    closePreview,
  };
}
