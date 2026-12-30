import type { ConnectionFacts, ErrorHint } from '@sandforge/shared';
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

/** The hint under a message: none of a refused session where the message says how it is renewed. */
export function hintNotSaid(
  hint: ErrorHint | null,
  message: string,
  t: Translate,
): ErrorHint | null {
  return hint?.code === 'INVALID_SESSION_ID' && message.includes(t('errors.orgAuthExpired.action'))
    ? null
    : hint;
}
