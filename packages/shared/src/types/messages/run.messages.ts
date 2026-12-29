/**
 * Messages about a run the panel shows, whichever module made it: a Sync, a
 * Seed or a Forge run, named by its module and its id.
 */

import type { BaseMessage } from './base.messages.js';
import type { RunReactionAnswer } from '../forge.types.js';

/** The modules whose runs the read of what the org did because of one is offered for. */
export type RunReactionModule = 'sync' | 'seed' | 'forge';

/**
 * `run:reaction`. WebView -> Extension. What the target's automation did
 * because of a run, read once asked: nothing of it is read before. The run is
 * named, never records.
 */
export interface RunReactionRequest extends BaseMessage {
  type: 'run:reaction';
  payload: { module: RunReactionModule; runId: string };
}

/** `run:reaction:response`. Extension -> WebView. Counts and names of objects, never a record's. */
export interface RunReactionResponse extends BaseMessage {
  type: 'run:reaction:response';
  payload: RunReactionAnswer;
}

/** `run:reaction:error`. Extension -> WebView. Why nothing was read. */
export interface RunReactionErrorResponse extends BaseMessage {
  type: 'run:reaction:error';
  payload: { message: string; code: string; retryable: boolean };
}
