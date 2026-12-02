import { randomUUID } from 'node:crypto';

import * as z from 'zod';
import type { MaskingAttestationFormat, MaskingVerification } from '@sandforge/shared';
import { orgDisplayName } from '@sandforge/shared';

import type { DomainHandler, HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { buildResponse, sendHandlerError } from './HandlerTypes.js';
import { orgIdSchema, validatePayload } from '../validatePayload.js';
import { ANONYMIZATION_TEMPLATES } from '../templates/anonymizationTemplates.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { SaveDialogAdapter } from '../../adapters/fs/SaveDialogAdapter.js';
import { recordWriteRun } from '../../modules/audit/auditTrail.js';
import { AnonymizationTemplateStore } from '../../modules/dataops/AnonymizationTemplateStore.js';
import type { BackupRecord, BackupRecordStore } from '../../modules/dataops/BackupRecordStore.js';
import { orgSession } from '../../modules/dataops/RecordRemoval.js';
import { historyOrgOf } from '../../modules/dataops/maskingHistory.js';
import { attestationJson, attestationMarkdown } from '../../modules/dataops/maskingAttestation.js';
import {
  auditOutcomeOf,
  maskingToVerifyOf,
  VERIFY_MAX_REQUESTS,
  verifyMasking,
  type KeptStores,
} from '../../modules/dataops/maskingVerification.js';
import { BackupSetStore } from '../../modules/dataops/slices/backupSet.js';

/** Message types handled by DataOpsVerifyHandler. */
const VERIFY_TYPES = new Set(['dataops:anonymize:verify', 'dataops:anonymize:verify:export']);

/** The most requests a verification may be asked to send. */
const MAX_REQUESTS_ASKED = 1_000_000;

/** `dataops:anonymize:verify`: the org, the snapshot or set of slices, and the bound of requests. */
export const dataOpsAnonymizeVerifyPayloadSchema = z.object({
  orgId: orgIdSchema,
  backupId: z.string().min(1).max(240),
  maxRequests: z.number().int().positive().max(MAX_REQUESTS_ASKED).optional(),
});

/** `dataops:anonymize:verify:export`: a verification of this window, and the format. */
export const dataOpsAnonymizeVerifyExportPayloadSchema = z.object({
  verificationId: z.string().min(1).max(200),
  format: z.enum(['markdown', 'json']),
});

/** The code of a verification of a masking run still under way. */
export const MASKING_STILL_RUNNING = 'MASKING_STILL_RUNNING';

/** The code of an attestation asked of a verification this window no longer holds. */
export const VERIFICATION_NOT_FOUND = 'VERIFICATION_NOT_FOUND';

/** Verifications held for their attestation, the oldest dropped past it. */
const HELD_VERIFICATIONS = 20;

/** A verification refused before it read the org: its code and why. */
export class VerifyRefusedError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = 'VerifyRefusedError';
  }
}

/**
 * Verify a masking, and attest it: Masking's result and the Backups tab ask
 * for a verification of the snapshot a masking run took, or of its set of
 * slices, and for its attestation; the command line's `sandforge dataops
 * verify`, and `anonymize --verify`, run the same verification.
 *
 * A verification reads only: a describe of each object and its records by
 * Id, against the values kept on this machine. It goes in the audit trail,
 * counts and names alone, as `masking_verify`. The attestation is written
 * from a verification this window made and holds, never from what a page
 * sends: its counts are the ones the org was read for.
 */
export class DataOpsVerifyHandler implements DomainHandler {
  private backupRecords?: BackupRecordStore;
  /** The verifications this window made, newest last, by id. */
  private readonly held = new Map<string, MaskingVerification>();
  private readonly saveDialog: SaveDialogAdapter;

  /**
   * @param deps - Injected handler dependencies.
   * @param saveDialog - Injected for tests; defaults to the real VS Code dialog.
   */
  constructor(
    private readonly deps: HandlerDeps,
    saveDialog?: SaveDialogAdapter,
  ) {
    this.saveDialog = saveDialog ?? new SaveDialogAdapter();
  }

  /** Where the backups' records are kept: the kept values a verification compares. */
  setBackupRecordStore(store: BackupRecordStore): void {
    this.backupRecords = store;
  }

  async handle(msg: InboundRequest): Promise<boolean> {
    if (!VERIFY_TYPES.has(msg.type)) return false;
    if (msg.type === 'dataops:anonymize:verify') await this.handleVerify(msg);
    else await this.handleExport(msg);
    return true;
  }

  private async handleVerify(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      dataOpsAnonymizeVerifyPayloadSchema,
      msg,
      'dataops:error',
      this.deps,
    );
    if (!parsed) return;
    try {
      const verification = await this.verify(parsed);
      const response = buildResponse(this.deps, msg, 'dataops:anonymize:verify:response', {
        ...verification,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(
        `[TX] ${response.type} id=${response.id} verdict=${verification.verdict} ` +
          `requests=${verification.reads.requests}`,
      );
    } catch (err: unknown) {
      sendHandlerError(this.deps, msg.type, 'dataops:error', msg, err, {
        ...(err instanceof VerifyRefusedError ? { code: err.code } : {}),
      });
    }
  }

  /**
   * Verify the masking whose values `backupId` kept, in `orgId`: refused
   * before the org is read for a backup no masking kept, one this machine
   * does not hold for the org, and a masking run still under way.
   *
   * @throws {VerifyRefusedError} When it is refused; the connection's error
   *   when the org cannot be reached.
   */
  async verify(
    request: { orgId: string; backupId: string; maxRequests?: number },
    signal?: AbortSignal,
  ): Promise<MaskingVerification> {
    const asked = maskingToVerifyOf(this.keptStores(), request);
    if ('refused' in asked) throw new VerifyRefusedError(asked.refused.message, asked.refused.code);
    const { toVerify } = asked;
    // A run that still writes leaves records a verification would call
    // left, which the run has simply not reached yet.
    const running = toVerify.runId
      ? this.deps.infraServices?.backgroundRegistry?.get(toVerify.runId)
      : undefined;
    if (running?.status === 'running') {
      throw new VerifyRefusedError(
        `The masking run of backup ${request.backupId} is still under way: verify it once it ` +
          'has ended.',
        MASKING_STILL_RUNNING,
      );
    }
    const org = this.deps.orgManager.getOrg(request.orgId);
    const conn = await getJsforceConnection(
      request.orgId,
      this.deps.orgRegistry,
      this.deps.orgManager,
    );
    const session = orgSession(conn, 'dataops:anonymize:verify');
    const verificationId = randomUUID();
    const verification = await verifyMasking(
      {
        describe: (objectApiName) => session.describe(objectApiName),
        query: (soql) => session.query(soql),
        // What a masking wrote into the history of a tracked field, its old value.
        history: historyOrgOf(conn),
        kept: (snapshotId, objectApiName, size) => this.kept(snapshotId, objectApiName, size),
      },
      toVerify,
      {
        verificationId,
        org: {
          name: org ? orgDisplayName(org, request.orgId) : request.orgId,
          ...(org?.orgType ? { type: org.orgType } : {}),
        },
        maxRequests: request.maxRequests ?? VERIFY_MAX_REQUESTS,
        ...(signal ? { signal } : {}),
      },
    );
    this.hold(verification);
    const { totals } = verification;
    // Reads only, named and counted: no value and no record Id goes in.
    recordWriteRun(this.deps, {
      action: 'masking_verify',
      module: 'dataops',
      operationId: verificationId,
      orgId: request.orgId,
      outcome: auditOutcomeOf(verification.verdict),
      objects: [],
      details: {
        backup: verification.backupId,
        ...(verification.template ? { template: verification.template.name } : {}),
        verified: totals.verified,
        valuesLeft: totals.valuesLeft,
        foundElsewhere: totals.foundElsewhere,
        ...(verification.history ? { historyLeft: totals.historyLeft } : {}),
        recordsGone: totals.gone,
        recordsNotRead: totals.notRead + totals.notKept,
        requests: verification.reads.requests,
      },
    });
    this.deps.log(
      `[INFO] dataops:anonymize:verify ${request.backupId}: ${verification.verdict}, ` +
        `${totals.verified} of ${totals.kept} record(s) verified, ${totals.valuesLeft} value(s) ` +
        `left, ${totals.foundElsewhere} found elsewhere, ${verification.reads.requests} request(s)`,
    );
    return verification;
  }

  /** A verification this window made, by id. */
  verification(verificationId: string): MaskingVerification | undefined {
    return this.held.get(verificationId);
  }

  private async handleExport(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      dataOpsAnonymizeVerifyExportPayloadSchema,
      msg,
      'dataops:error',
      this.deps,
    );
    if (!parsed) return;
    const verification = this.held.get(parsed.verificationId);
    if (!verification) {
      sendHandlerError(
        this.deps,
        msg.type,
        'dataops:error',
        msg,
        new Error(
          'This verification is no longer held by this window: verify the masking again, then ' +
            'export its attestation.',
        ),
        { code: VERIFICATION_NOT_FOUND },
      );
      return;
    }
    const format: MaskingAttestationFormat = parsed.format;
    const { text, sha256 } = attestationJson(verification);
    const name = `sandforge-masking-attestation-${verification.verifiedAt.slice(0, 10)}`;
    const saved =
      format === 'json'
        ? await this.saveDialog.save(`${name}.json`, text, ['json'])
        : await this.saveDialog.save(`${name}.md`, attestationMarkdown(verification), ['md']);
    if (saved.status === 'error') {
      sendHandlerError(this.deps, msg.type, 'dataops:error', msg, new Error(saved.message));
      return;
    }
    const response = buildResponse(this.deps, msg, 'dataops:anonymize:verify:export:response', {
      verificationId: verification.verificationId,
      format,
      sha256,
      saved,
    });
    this.deps.broker.postToWebview(response);
    // Not the path: where a person keeps an attestation is theirs.
    this.deps.log(`[TX] ${response.type} id=${response.id} ${format} ${saved.status}`);
  }

  /** Keep a verification for its attestation, the oldest dropped past the bound. */
  private hold(verification: MaskingVerification): void {
    this.held.set(verification.verificationId, verification);
    while (this.held.size > HELD_VERIFICATIONS) {
      const oldest = this.held.keys().next().value;
      if (oldest === undefined) break;
      this.held.delete(oldest);
    }
  }

  /** Where the kept values are read from: the config store, and the templates for a set's methods. */
  private keptStores(): KeptStores {
    const configStore = this.deps.configStore;
    const sets = new BackupSetStore(configStore);
    const saved = new AnonymizationTemplateStore(configStore);
    return {
      meta: (backupId) => configStore.get<unknown>(`backup:${backupId}`),
      set: (setId) => sets.get(setId),
      template: (templateId) =>
        ANONYMIZATION_TEMPLATES.find((t) => t.id === templateId) ?? saved.load(templateId),
    };
  }

  /**
   * A part's kept records, wherever the backup keeps them: its file, or the
   * config store for a backup taken before the files.
   */
  private async kept(
    snapshotId: string,
    objectApiName: string,
    size: number,
  ): Promise<AsyncIterable<BackupRecord[]> | null> {
    const fromFile = await this.backupRecords?.batches(snapshotId, objectApiName, size);
    if (fromFile) return fromFile;
    const stored: unknown = this.deps.configStore.get(`backup:${snapshotId}:${objectApiName}`);
    if (!Array.isArray(stored)) return null;
    const held = stored as BackupRecord[];
    return {
      async *[Symbol.asyncIterator]() {
        for (let at = 0; at < held.length; at += size) yield held.slice(at, at + size);
      },
    };
  }
}
