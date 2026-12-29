import type { BaseMessage } from './base.messages.js';
import type { CopiesHolding, LocalCopiesFound } from '../localCopies.types.js';

/**
 * What this machine keeps in clear of an org's records: the panel's
 * backups, the command line's snapshots, an environment's mask snapshots,
 * the checkpoints and the journals of their rewinds. Read from this machine
 * alone, no org asked; refused on `dataops:error`.
 */
export interface DataOpsCopiesRequest extends BaseMessage {
  type: 'dataops:copies';
  payload: {
    /** The org, by its id in the registry. */
    orgId: string;
    /** Only the copies taken up to this instant: those that hold the values of before it. */
    before?: string;
    /** Only the copies that hold this, and those it is not known of, said so: every copy when absent. */
    holding?: CopiesHolding;
  };
}

/** The copies found, newest first, and the places that could not be read. */
export interface DataOpsCopiesResponse extends BaseMessage {
  type: 'dataops:copies:response';
  payload: LocalCopiesFound;
}
