import type { BaseMessage } from './base.messages.js';
import type {
  MaskingAttestationFormat,
  MaskingVerification,
} from '../maskingVerification.types.js';

/**
 * Verify a masking: read again, by Id, the records whose values a snapshot or
 * a set of slices kept before the masking, and say what still holds them.
 * Reads only; refused on `dataops:error`.
 */
export interface DataOpsAnonymizeVerifyRequest extends BaseMessage {
  type: 'dataops:anonymize:verify';
  payload: {
    orgId: string;
    /** The snapshot a masking run took, or the set of slices of a run in slices. */
    backupId: string;
    /** The most requests the read sends; the default bound when absent. */
    maxRequests?: number;
  };
}

/** What a verification found, the Ids of the records with a value left among it. */
export interface DataOpsAnonymizeVerifyResponse extends BaseMessage {
  type: 'dataops:anonymize:verify:response';
  payload: MaskingVerification;
}

/**
 * Save the attestation of a verification this window made, in Markdown or in
 * JSON, to a file the user picks: counts and names, no value, no record Id.
 */
export interface DataOpsAnonymizeVerifyExportRequest extends BaseMessage {
  type: 'dataops:anonymize:verify:export';
  payload: { verificationId: string; format: MaskingAttestationFormat };
}

/**
 * Where the attestation went, or that the dialog was dismissed; with the
 * SHA-256 of its JSON, which the Markdown quotes.
 */
export interface DataOpsAnonymizeVerifyExportResponse extends BaseMessage {
  type: 'dataops:anonymize:verify:export:response';
  payload: {
    verificationId: string;
    format: MaskingAttestationFormat;
    sha256: string;
    saved: { status: 'saved'; path: string } | { status: 'cancelled' };
  };
}

/**
 * Open in the browser the page of a record a verification of this window
 * listed with a value left, or holding one elsewhere, in the org it read.
 * The request names the verification and the record, never an address: the
 * extension takes the object and the org from the verification it holds,
 * and opens only a record it listed. Refused on `dataops:error`: a
 * verification no longer held (`VERIFICATION_NOT_FOUND`), a record it did
 * not list (`RECORD_NOT_LISTED`), an org gone or with no address a page can
 * be built from (`ORG_NOT_FOUND`, `INVALID_INSTANCE_URL`).
 */
export interface DataOpsAnonymizeVerifyOpenRequest extends BaseMessage {
  type: 'dataops:anonymize:verify:open';
  payload: { verificationId: string; recordId: string };
}

/** What the browser did: VS Code may decline to open the page. */
export interface DataOpsAnonymizeVerifyOpenResponse extends BaseMessage {
  type: 'dataops:anonymize:verify:open:response';
  payload: { status: 'opened' } | { status: 'error'; message: string };
}
