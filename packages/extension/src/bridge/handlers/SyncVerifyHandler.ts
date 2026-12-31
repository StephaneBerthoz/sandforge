import type { SyncObjectConfig } from '@sandforge/shared';

import type { DomainHandler, HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { buildResponse, sendHandlerError } from './HandlerTypes.js';
import { syncVerifyPayloadSchema, validatePayload } from '../validatePayload.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { recordWriteRun } from '../../modules/audit/auditTrail.js';
import { verifiedOrg, type SourceOrg } from '../../modules/forge/RunVerifier.js';
import { SyncConfigStore } from '../../modules/sync/SyncConfigStore.js';
import type { SyncHistoryStore } from '../../modules/sync/SyncHistoryStore.js';
import {
  deletedCount,
  madeAgainCount,
  notComingBackCount,
  type SyncRunCreations,
  type SyncRunKept,
} from '../../modules/sync/SyncRunCreations.js';
import { leftAsReadOf, withLeftAsRead } from '../../modules/sync/keysAsRead.js';
import { toldByTheRunFile } from '../../modules/sync/notAsRead.js';
import { withRelationsStillKept } from '../../modules/sync/relationsMadeAgain.js';
import {
  lookupsLeftOutByObject,
  SyncRunVerifier,
  syncRunWrites,
  syncVerificationTotals,
} from '../../modules/sync/SyncRunVerifier.js';
import { THIS_HOST, writtenElsewhere, type RunWriterHost } from '../../modules/sync/runWriter.js';
import {
  rewrittenFieldsOf,
  shortTextsReadOf,
  withShortTextsApart,
} from '../../modules/sync/syncAnonymization.js';

/** Message types handled by SyncVerifyHandler. */
const SYNC_VERIFY_TYPES = new Set(['sync:verify']);

/**
 * Verify what a Sync run wrote, from its results or its history entry
 * (`sync:verify`): its file says what it created and wrote over, and which
 * source record each came from; its history entry, the configuration it ran,
 * the fields it wrote rows again without, and whether it kept the emails and
 * phone numbers as read (`SyncRunVerifier`). Reads only: nothing is written
 * to either org. The verdict is recorded in the audit trail, counts only.
 */
export class SyncVerifyHandler implements DomainHandler {
  private creations?: SyncRunCreations;
  private readonly configs: SyncConfigStore;
  /** The runs being verified now: one verification at a time each. */
  private readonly verifying = new Set<string>();

  /**
   * @param deps - Injected handler dependencies.
   * @param history - The sync history: the configuration each run ran.
   * @param isRunning - Whether a run is still writing, in this window.
   * @param self - This window's process, as a run's file names the process writing it.
   */
  constructor(
    private readonly deps: HandlerDeps,
    private readonly history: Pick<SyncHistoryStore, 'list'>,
    private readonly isRunning: (runId: string) => boolean,
    private readonly self: RunWriterHost = THIS_HOST,
  ) {
    this.configs = new SyncConfigStore(deps.configStore);
  }

  /** Where every run keeps what it wrote. */
  setRunCreations(store: SyncRunCreations): void {
    this.creations = store;
  }

  async handle(msg: InboundRequest): Promise<boolean> {
    if (!SYNC_VERIFY_TYPES.has(msg.type)) return false;
    await this.handleVerify(msg);
    return true;
  }

  private async handleVerify(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(syncVerifyPayloadSchema, msg, 'sync:verify:error', this.deps);
    if (!parsed) return;
    const { runId } = parsed;
    const refuse = (message: string, code: string): void => {
      sendHandlerError(this.deps, 'sync:verify', 'sync:verify:error', msg, new Error(message), {
        code,
      });
    };

    let run: SyncRunKept | undefined;
    try {
      run = await this.creations?.get(runId);
    } catch (err: unknown) {
      refuse(extractErrorMessage(err), 'RUN_UNREAD');
      return;
    }
    if (!run) {
      refuse('Nothing this run wrote is kept: there is nothing to verify.', 'NOT_KEPT');
      return;
    }
    if (this.isRunning(runId) || writtenElsewhere(run, this.self)) {
      refuse('The run is still writing: verify it once it has ended.', 'RUNNING');
      return;
    }
    // A run that created and wrote over nothing — a delta run that only
    // deleted what the source had deleted — was told a removal had taken it
    // back, though none had run: the command line tells the two apart.
    if (run.created.length === 0 && (run.overwritten ?? []).length === 0) {
      const deleted = deletedCount(run);
      // As its removal would find them: the relations it makes again are read
      // from a backup, which may be gone since.
      const asKept = withRelationsStillKept(run, (backup) =>
        this.deps.configStore.get(`backup:${backup}`),
      );
      const lost = notComingBackCount(asKept);
      const madeAgain = madeAgainCount(asKept);
      refuse(
        deleted > 0
          ? `The run created and wrote over no record: it deleted ${deleted} record(s) as the ` +
              'source had deleted them, which its removal brings back from the recycle bin' +
              (madeAgain > 0 ? `, ${madeAgain} of them made again under new Ids` : '') +
              (lost > 0
                ? `, but for ${lost} deleted before a record they hang from or name. `
                : '. ') +
              'There is nothing of it to verify.'
          : 'The run wrote no record: there is nothing of it to verify.',
        'NOTHING_TO_VERIFY',
      );
      return;
    }
    if (syncRunWrites(run).length === 0) {
      refuse(
        'A removal deleted every record this run created and gave back every one it wrote over: ' +
          'there is nothing of it to verify.',
        'NOTHING_TO_VERIFY',
      );
      return;
    }
    const targetOrgId = run.targetOrgId;
    if (!this.deps.orgManager.getOrg(targetOrgId)) {
      refuse(
        'The org the run wrote to is no longer connected: connect it again to verify the run.',
        'ORG_GONE',
      );
      return;
    }
    if (this.verifying.has(runId)) {
      refuse(
        'This run is being verified already: its verdict shows under the run once it ends.',
        'VERIFY_RUNNING',
      );
      return;
    }
    this.verifying.add(runId);
    const operationId = `sync-verify-${this.deps.nextId()}`;
    try {
      // The configuration it ran, as its history entry keeps it, or as it is
      // saved now; the fields it wrote rows again without; and whether it kept
      // the emails and phone numbers as read.
      const entry = this.history.list().find((e) => e.result.created?.runId === runId);
      const config = entry?.configSnapshot ?? this.configs.load(run.configId);
      const objects: readonly SyncObjectConfig[] | undefined = config?.objects;
      // Neither kept with the run nor saved: its fields are not compared.
      const configurationUnknown = config
        ? undefined
        : 'the configuration this run ran is neither in its history entry nor saved';
      const writtenWithout: Record<string, string[]> = {};
      for (const result of entry?.result.objectResults ?? []) {
        const fields = (result.writtenWithoutFields?.fields ?? []).map((f) => f.field);
        if (fields.length > 0) writtenWithout[result.objectApiName] = fields;
      }
      const keepContactPoints =
        config?.keepContactPoints === true || entry?.result.contactPoints?.neutralized === false;
      // Its pseudonyms and its redacted short texts: not compared with the source.
      const anonymized = rewrittenFieldsOf(entry?.result.anonymization);
      // With no history entry left of it, what its file says of both.
      const told = entry ? undefined : toldByTheRunFile(run, config?.anonymize);
      // The pairs a saved configuration keeps between its runs: a file kept
      // before files named their copies falls back on them.
      let earlierCopies: Record<string, string> | undefined;
      if (this.creations && this.configs.isSaved(run.configId)) {
        try {
          earlierCopies = Object.fromEntries(
            await this.creations.idMap().load(run.configId, {
              sourceOrgId: run.sourceOrgId,
              targetOrgId,
            }),
          );
        } catch (err: unknown) {
          this.deps.log(
            `[WARN] sync:verify ${runId}: the configuration's pairs could not be read: ` +
              extractErrorMessage(err),
          );
        }
      }
      const conn = await getJsforceConnection(
        targetOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      const verified = await new SyncRunVerifier({
        target: verifiedOrg(conn, 'sync:verify'),
        source: await this.sourceOf(run.sourceOrgId),
      }).verify({
        run,
        ...(objects ? { objects } : {}),
        ...(earlierCopies ? { earlierCopies } : {}),
        ...(Object.keys(writtenWithout).length > 0 ? { writtenWithout } : {}),
        ...(anonymized && Object.keys(anonymized).length > 0 ? { anonymized } : {}),
        // The lookups it wrote records without, as its history entry counts them.
        ...(entry ? { lookupsLeftOut: lookupsLeftOutByObject(entry.result.objectResults) } : {}),
        ...(told?.writtenWithout ? { writtenWithout: told.writtenWithout } : {}),
        ...(told?.anonymized ? { anonymized: told.anonymized } : {}),
        ...(told?.anonymizationUnknown ? { anonymizationUnknown: true } : {}),
        ...(configurationUnknown !== undefined ? { configurationUnknown } : {}),
        keepContactPoints,
      });
      // The short texts it read said apart from the fields it anonymized.
      // And what it left as read that holds personal data, which compares the same.
      const verification = withLeftAsRead(
        withShortTextsApart(
          verified,
          told ? told.shortTexts : shortTextsReadOf(entry?.result.anonymization),
        ),
        told ? told.leftAsRead : leftAsReadOf(entry?.result.anonymization),
      );
      recordWriteRun(this.deps, {
        action: 'sync_verify',
        module: 'sync',
        operationId,
        orgId: targetOrgId,
        outcome: verification.verdict === 'verified' ? 'success' : 'partial',
        verdict: verification.verdict,
        details: { runId, ...syncVerificationTotals(verification) },
      });
      const response = buildResponse(this.deps, msg, 'sync:verify:response', {
        verification,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id} verdict=${verification.verdict}`);
    } catch (err: unknown) {
      recordWriteRun(this.deps, {
        action: 'sync_verify',
        module: 'sync',
        operationId,
        orgId: targetOrgId,
        outcome: 'failure',
        details: { runId },
      });
      sendHandlerError(this.deps, 'sync:verify', 'sync:verify:error', msg, err, {
        code: 'VERIFY_ERROR',
        retryable: true,
      });
    } finally {
      this.verifying.delete(runId);
    }
  }

  /** The org the run read from, or why its lookups and its fields cannot be checked against it. */
  private async sourceOf(sourceOrgId: string): Promise<SourceOrg | { unavailable: string }> {
    if (!this.deps.orgManager.getOrg(sourceOrgId)) {
      return { unavailable: 'The org this run read from is no longer connected.' };
    }
    try {
      const conn = await getJsforceConnection(
        sourceOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      return verifiedOrg(conn, 'sync:verify source');
    } catch (err: unknown) {
      return {
        unavailable: `The org this run read from could not be reached: ${extractErrorMessage(err)}`,
      };
    }
  }
}
