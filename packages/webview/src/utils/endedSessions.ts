/**
 * The org of each sentence said of an ended session and of nothing else, as
 * the page worded it: the page keeps the sentence alone, and its Reconnect and
 * its banner are of an org.
 */
const endedSessions = new Map<string, string>();

/** Keep which org a sentence that says a session ended is of. */
export function noteEndedSession(message: string, orgId: unknown): void {
  if (typeof orgId === 'string' && orgId !== '') endedSessions.set(message, orgId);
}

/** The org whose session ended, when a page's error says that and nothing else. */
export function endedSessionOrg(message: string | null): string | undefined {
  return message === null ? undefined : endedSessions.get(message);
}
