import type { BaseMessage } from './base.messages.js';
import type { MaskingWaiting } from '../maskingWaiting.types.js';

/**
 * The maskings that stopped before their end and wait for their resume, or to
 * be given up, whatever ran since (validated by
 * dataOpsMaskingsWaitingPayloadSchema). Read from this machine; the org is
 * asked for a count alone, and only with `count`. Refused on `dataops:error`.
 */
export interface DataOpsMaskingsWaitingRequest extends BaseMessage {
  type: 'dataops:maskings-waiting';
  payload: {
    /** The org, by its id in the registry; absent, those of every org connected. */
    orgId?: string;
    /**
     * Count in the org what one kept without its count left, as an earlier
     * version kept them: asked apart from the list, which it may keep waiting.
     */
    count?: boolean;
  };
}

/** The maskings that wait, the last to stop first. */
export interface DataOpsMaskingsWaitingResponse extends BaseMessage {
  type: 'dataops:maskings-waiting:response';
  payload: { maskings: Array<MaskingWaiting & { orgId: string }> };
}
