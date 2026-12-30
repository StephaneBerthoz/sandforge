import type { DomainHandler, HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { buildResponse, sendHandlerError } from './HandlerTypes.js';
import { seedVerifyPayloadSchema, validatePayload } from '../validatePayload.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { recordWriteRun } from '../../modules/audit/auditTrail.js';
import { verifiedOrg } from '../../modules/forge/RunVerifier.js';
import type { SeedRunCreations } from '../../modules/seed/SeedRunCreations.js';
import {
  SeedRunVerifier,
  seedRunLeft,
  seedVerificationTotals,
} from '../../modules/seed/SeedRunVerifier.js';
import type { SyncRunKept } from '../../modules/sync/SyncRunCreations.js';
import { THIS_HOST, writtenElsewhere, type RunWriterHost } from '../../modules/sync/runWriter.js';

/** Message types handled by SeedVerifyHandler. */
const SEED_VERIFY_TYPES = new Set(['seed:verify']);

/**
 * Verify what a Seed run wrote, from its results or the list of earlier seeds
 * (`seed:verify`): its file says what it created, and the lookups it filled
 * as its template declared them (`SeedRunVerifier`). A CSV import and a clone
 * of the Seed page are kept the same way, and verified so. Reads only:
 * nothing is written to the org. The verdict is recorded in the audit trail,
 * counts only.
 */
export class SeedVerifyHandler implements DomainHandler {
  private creations?: SeedRunCreations;
  /** The runs being verified now: one verification at a time each. */
  private readonly verifying = new Set<string>();

  /**
   * @param deps - Injected handler dependencies.
   * @param isRunning - Whether a run is still writing, in this window.
   * @param self - This window's process, as a run's file names the process writing it.
   */
  constructor(
    private readonly deps: HandlerDeps,
    private readonly isRunning: (runId: string) => boolean,
    private readonly self: RunWriterHost = THIS_HOST,
  ) {}

  /** Where every run of the Seed page keeps what it created. */
  setRunCreations(store: SeedRunCreations): void {
    this.creations = store;
  }

  async handle(msg: InboundRequest): Promise<boolean> {
    if (!SEED_VERIFY_TYPES.has(msg.type)) return false;
    await this.handleVerify(msg);
    return true;
  }

  private async handleVerify(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(seedVerifyPayloadSchema, msg, 'seed:verify:error', this.deps);
    if (!parsed) return;
    const { runId } = parsed;
    const refuse = (message: string, code: string): void => {
      sendHandlerError(this.deps, 'seed:verify', 'seed:verify:error', msg, new Error(message), {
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
      refuse('Nothing this run created is kept: there is nothing to verify.', 'NOT_KEPT');
      return;
    }
    if (this.isRunning(runId) || writtenElsewhere(run, this.self)) {
      refuse('The run is still writing: verify it once it has ended.', 'RUNNING');
      return;
    }
    if (!seedRunLeft(run)) {
      refuse(
        'A removal deleted every record this run created: there is nothing of it to verify.',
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
    const operationId = `seed-verify-${this.deps.nextId()}`;
    try {
      const conn = await getJsforceConnection(
        targetOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      const verification = await new SeedRunVerifier({
        target: verifiedOrg(conn, 'seed:verify'),
      }).verify({ run });
      recordWriteRun(this.deps, {
        action: 'seed_verify',
        module: 'seed',
        operationId,
        orgId: targetOrgId,
        outcome: verification.verdict === 'verified' ? 'success' : 'partial',
        verdict: verification.verdict,
        details: { runId, ...seedVerificationTotals(verification) },
      });
      const response = buildResponse(this.deps, msg, 'seed:verify:response', {
        verification,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id} verdict=${verification.verdict}`);
    } catch (err: unknown) {
      recordWriteRun(this.deps, {
        action: 'seed_verify',
        module: 'seed',
        operationId,
        orgId: targetOrgId,
        outcome: 'failure',
        details: { runId },
      });
      sendHandlerError(this.deps, 'seed:verify', 'seed:verify:error', msg, err, {
        code: 'VERIFY_ERROR',
        retryable: true,
      });
    } finally {
      this.verifying.delete(runId);
    }
  }
}
