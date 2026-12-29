import type { Connection } from 'jsforce';
import { sanitizeSoqlObjectName, type MaskingWaiting } from '@sandforge/shared';

import type { DomainHandler, HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { buildResponse, sendHandlerError } from './HandlerTypes.js';
import { dataOpsMaskingsWaitingPayloadSchema, validatePayload } from '../validatePayload.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { maskedRowsOf, throughArchive } from '../../modules/dataops/archivedActivities.js';
import { rowsOfTheRun } from '../../modules/dataops/maskingPages.js';
import {
  countedLeft,
  type KeptMasking,
  type MaskingsWaiting,
} from '../../modules/dataops/maskingsWaiting.js';

/** Message types handled by DataOpsWaitingHandler. */
const DATAOPS_WAITING_TYPES = new Set(['dataops:maskings-waiting']);

/** What the handler reads of the maskings that wait. */
export type WaitingRead = Pick<MaskingsWaiting, 'keptOn' | 'said' | 'rowsOf'>;

/**
 * The maskings that stopped before their end, for the pages that list them:
 * Masking, each with its two ways out, and Home. One org's, or those of every
 * org registered here.
 *
 * Read from this machine. The org is asked for a count alone, and only of a
 * masking kept without the number it left: one killed, or one an earlier
 * version ran.
 */
export class DataOpsWaitingHandler implements DomainHandler {
  /**
   * @param deps - Injected handler dependencies.
   * @param waiting - The maskings that wait, as the masking runs read them.
   */
  constructor(
    private readonly deps: HandlerDeps,
    private readonly waiting: WaitingRead,
  ) {}

  /** Answer `dataops:maskings-waiting`; any other message is not this handler's. */
  async handle(msg: InboundRequest): Promise<boolean> {
    if (!DATAOPS_WAITING_TYPES.has(msg.type)) return false;
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      dataOpsMaskingsWaitingPayloadSchema,
      msg,
      'dataops:error',
      this.deps,
    );
    if (!parsed) return true;
    try {
      const orgIds =
        parsed.orgId !== undefined
          ? [parsed.orgId]
          : this.deps.orgManager.getAllOrgs().map(({ id }) => id);
      const maskings: Array<MaskingWaiting & { orgId: string }> = [];
      for (const orgId of orgIds) {
        const kept = this.waiting.keptOn(orgId);
        const said = kept.map((one) => ({ ...this.waiting.said(one), orgId }));
        maskings.push(...(parsed.count === true ? await this.counted(orgId, kept, said) : said));
      }
      const response = buildResponse(this.deps, msg, 'dataops:maskings-waiting:response', {
        maskings,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id} maskings=${maskings.length}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'dataops:maskings-waiting', 'dataops:error', msg, err);
    }
    return true;
  }

  /**
   * Count in the org what those kept without their count left, of the rows
   * each holds to. One of which nothing says those rows is not counted: the
   * number would be another one's.
   * An org that does not answer leaves them uncounted, and still listed.
   */
  private async counted<T extends MaskingWaiting>(
    orgId: string,
    kept: readonly KeptMasking[],
    said: readonly T[],
  ): Promise<T[]> {
    let conn: Promise<Connection> | undefined;
    const countPast = async (
      one: KeptMasking,
      name: string,
      afterId: string | undefined,
    ): Promise<number | null> => {
      const rows = this.waiting.rowsOf(one, name);
      if (!rows) return null;
      conn ??= getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager);
      const { totalSize } = await throughArchive(await conn, name).query(
        `SELECT COUNT() FROM ${sanitizeSoqlObjectName(name)}${rowsOfTheRun(maskedRowsOf(name, rows.where), afterId)}`,
      );
      return typeof totalSize === 'number' ? totalSize : null;
    };
    const counted: T[] = [];
    for (const [i, one] of said.entries()) {
      const masking = kept[i];
      if (one.left !== undefined || one.goesOn || !masking?.checkpoint) {
        counted.push(one);
        continue;
      }
      const left = await countedLeft(masking.checkpoint, (name, afterId) =>
        countPast(masking, name, afterId),
      ).catch((err: unknown) => {
        this.deps.log(
          `[WARN] dataops: what a masking left was not counted: ${extractErrorMessage(err)}`,
        );
        return undefined;
      });
      counted.push(left === undefined ? one : { ...one, left });
    }
    return counted;
  }
}
