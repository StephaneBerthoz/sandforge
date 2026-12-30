import { panelWordingOf, type ConnectionFacts, type ErrorHint } from '@sandforge/shared';
import { dateTimeFormat, formatStoredDate } from './formatters';

/** Translates a key in the interface language. */
type Translate = (key: string, options?: Record<string, unknown>) => string;

/** What an error carries of a connection that failed, read as the untrusted field of a message it is. */
export function connectionFactsOf(value: unknown): ConnectionFacts {
  if (typeof value !== 'object' || value === null) return {};
  const { org, proxy, why, status } = value as Record<string, unknown>;
  return {
    ...(typeof org === 'string' ? { org } : {}),
    ...(typeof proxy === 'string' ? { proxy } : {}),
    ...(typeof why === 'string' ? { why } : {}),
    ...(typeof status === 'number' ? { status } : {}),
  };
}

/** A day alone, as the host dates the end of a scratch org: Salesforce counts it in UTC. */
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The same facts as a sentence takes them, a day written as the reader writes one. */
export function saidFacts(facts: ConnectionFacts): Record<string, unknown> {
  const { why } = facts;
  if (why === undefined || !DAY.test(why)) return { ...facts };
  const written = dateTimeFormat({ dateStyle: 'medium', timeZone: 'UTC' });
  return { ...facts, why: formatStoredDate(why, written.format) ?? why };
}

/**
 * An error that says more than the end of a session — how far the run was, what
 * it was reading — and that end after it, once, in the interface language: the
 * host writes both in English, for its log. Undefined for any other error.
 *
 * @param said - What the page says of the words alone, when it knows them.
 */
export function endedSessionWords(
  payload: Record<string, unknown>,
  t: Translate,
  said: (words: string) => string | undefined = () => undefined,
): string | undefined {
  const { org } = connectionFactsOf(payload.connection);
  if (payload.sessionEnded !== true || typeof payload.said !== 'string' || org === undefined) {
    return undefined;
  }
  return (
    `${said(payload.said) ?? payload.said} ` +
    `${t('errors.orgAuthExpired.named', { org })} ${t('errors.orgAuthExpired.action')}`
  );
}

/** What took the target of a clone, by the code it is worded by when the host names none. */
const LOSS_CODES: ReadonlyMap<unknown, string | undefined> = new Map([
  ['session', 'ORG_AUTH_EXPIRED'],
  ['unreached', 'ORG_NOT_REACHED'],
  ['requests', undefined],
]);

/**
 * A clone stopped part way, its target gone, in the interface language: what
 * took the target, what sets it right, then that the run is taken up where it
 * stopped, when it was kept so. Undefined for any other error.
 */
export function targetLostWords(
  payload: Record<string, unknown>,
  t: Translate,
): string | undefined {
  const { loss, code } = Object(payload.targetLost) as { loss?: unknown; code?: unknown };
  if (!LOSS_CODES.has(loss)) return undefined;
  const wording =
    panelWordingOf(typeof code === 'string' ? code : null, connectionFactsOf(payload.connection)) ??
    panelWordingOf(LOSS_CODES.get(loss));
  const why = wording
    ? `${t(wording.explanationKey, saidFacts(wording.vars ?? {}))} ${t(wording.actionKey)}`
    : t('errors.targetLost.requests');
  const { resumable } = Object(payload.result) as { resumable?: unknown };
  // Nothing brings back a scratch org past its date, nor what the run wrote there.
  const resumed = resumable === true && code !== 'SCRATCH_ORG_EXPIRED';
  return resumed ? [why, t('errors.targetLost.thenResume')].join(' ') : why;
}

/** The hint under a message: none whose way out the message says already, a refused session's among them. */
export function hintNotSaid(
  hint: ErrorHint | null,
  message: string,
  t: Translate,
): ErrorHint | null {
  if (hint?.actionKey && message.includes(t(hint.actionKey))) return null;
  return hint?.code === 'INVALID_SESSION_ID' && message.includes(t('errors.orgAuthExpired.action'))
    ? null
    : hint;
}
