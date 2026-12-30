/**
 * Messages about a run the panel shows, whichever module made it: a Sync, a
 * Seed or a Forge run, named by its module and its id.
 */

import type { BaseMessage } from './base.messages.js';
import type { RunReactionAnswer } from '../forge.types.js';

/**
 * The run a pause or a resume names: by the id Live Operations lists it
 * under, or by the request that started it, which is what its page knows.
 */
export interface RunPauseAsked {
  operationId?: string;
  requestId?: string;
}

/**
 * What a pause, or a resume, of a run under way came to: answered to every
 * panel, as the run may have been held from its page, or from Live Operations
 * in another panel, and each shows it as it is.
 */
export interface RunPauseAnswer {
  /** Whether the run was found under way: one that ended, or was not started here, has no pause to set. */
  success: boolean;
  /** The run, by the id Live Operations lists it under; empty when it was not found, nor named by it. */
  operationId: string;
  /** The request that started it, which its page knows it by: as it was asked, for one not found. */
  requestId?: string;
  /** Whether the run is now held before its next write. */
  paused: boolean;
  /** Why nothing was done, when nothing was. */
  error?: string;
}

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
