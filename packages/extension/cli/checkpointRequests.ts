/**
 * What `checkpoint rewind` and `checkpoint undo` say of the API requests they
 * sent, part by part, as a take says its own phase by phase.
 *
 * A rewind's preview says about how many the rewind sends, and its end said
 * how many the whole command had: "about 35", then "sent 64", with nothing on
 * the 29 that connected the org and read it for the preview.
 */

import type { RewindResult } from '@sandforge/shared';

/** The parts of a command, in the order they go. */
export interface ActRequestsByPhase {
  /** Those that connected the org: `sf` reading its session, its limits and its record. */
  connection?: number;
  /** A rewind's alone: those its preview read the org with, and what it checked beside. */
  preview?: number;
  /** Those the act read the org with before its first write. */
  checks?: number;
  /** Those it sent from its first write on: its writes, and what it read again after them. */
  writes?: number;
}

/** What a command says of the requests it sent, in its line and under `apiRequests`. */
export type ActRequests = Omit<RewindResult['apiRequests'], 'beforeWriting'> & {
  byPhase?: ActRequestsByPhase;
  /** A rewind's alone: about how many its preview said the checks and the writes send. */
  estimated?: number;
};

/** The count of a command's requests as its act began: `connection`, then `preview`, both from the first one on. */
export interface SentBeforeTheAct {
  connection: number;
  preview?: number;
}

/**
 * The requests of a whole command, whose act sent `act`, as its result counts them.
 *
 * @param sent - Every request the command sent.
 * @param before - What it had sent once connected, and once its preview was shown.
 * @param estimated - What its preview said of the act, about.
 */
export function requestsOfTheCommand(
  act: RewindResult['apiRequests'],
  sent: number,
  before: SentBeforeTheAct,
  estimated?: number,
): ActRequests {
  const used = Math.max(act.used, sent);
  const writes = act.beforeWriting === undefined ? 0 : act.used - act.beforeWriting;
  const preview = (before.preview ?? before.connection) - before.connection;
  const parts = {
    connection: before.connection,
    preview,
    checks: used - before.connection - preview - writes,
    writes,
  };
  const byPhase = Object.fromEntries(Object.entries(parts).filter(([, count]) => count > 0));
  return {
    used,
    leftToday: act.leftToday,
    byPhase,
    ...(estimated !== undefined ? { estimated } : {}),
  };
}

/** The line of what a rewind or an undo sent the org, each part of it named. */
export function requestsUsedLine(
  { used, leftToday, byPhase = {}, estimated }: ActRequests,
  count: (n: number) => string,
): string {
  const parts = Object.entries(byPhase).map(([phase, sent]) => `${phase} ${count(sent as number)}`);
  const ofTheAct = byPhase.checks !== undefined && byPhase.writes !== undefined;
  const said =
    estimated === undefined
      ? ''
      : ` (about ${count(estimated)} estimated${ofTheAct ? ' for the last two' : ''})`;
  return (
    `  sent ${count(used)} API requests to the org` +
    (parts.length > 0 ? `: ${parts.join(', ')}${said}` : '') +
    `; ${count(leftToday)} left today`
  );
}
