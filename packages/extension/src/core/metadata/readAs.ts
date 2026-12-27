/**
 * Who a run reads an org as, as far as what it counts and copies goes:
 * whether the user SandForge connects as holds View All Data.
 *
 * Without it, a read sees what the org's sharing shows that one user, and a
 * backup, a sync or a frozen extraction of an org with private sharing holds
 * part of the records while its counts read as the whole. Only Checkpoint and
 * Empty asked (`checkpointGuard.ts`, `emptyGuard.ts`), and they refuse; the
 * others asked nothing and said nothing. Here the permission is read once a
 * run, in one request, and said beside what the run read: never a refusal, as
 * a read bounded to what one user sees is often the one wanted. A read the org
 * refuses is said as permissions not read, and the run goes on.
 *
 * The user is named by the org it reads, never by its username: the line goes
 * into what a person copies into a ticket or a CI log.
 */

import type { ReadAs } from '@sandforge/shared';
import { extractErrorMessage } from '../common/extractErrorMessage.js';

/** View All Data of the user the connection acts as, as Checkpoint and Empty ask it. */
export const READ_AS_SOQL = 'SELECT PermissionsViewAllData FROM UserPermissionAccess';

/** What the read sends the org: one query, which a run that prices its requests counts. */
export const READ_AS_REQUESTS = 1;

/** What the read needs of a connection: one query and its rows. */
export interface ReadAsConnection {
  query(soql: string): PromiseLike<{ records: readonly unknown[] }>;
}

/** Why an answer that names no permission is not taken for a user without it. */
const NO_PERMISSION_ANSWERED = 'the org answered no View All Data for its user';

/**
 * Whether the user `conn` acts as holds View All Data. Never throws: a
 * statement the org refuses, or an answer without the permission, is
 * `unread`, with why — taken for a user without it, a read the org would not
 * answer would say a bound it does not know.
 */
export async function readAsOf(conn: ReadAsConnection): Promise<ReadAs> {
  try {
    const answer = await conn.query(READ_AS_SOQL);
    const row = answer.records[0] as Record<string, unknown> | undefined;
    const held = row?.PermissionsViewAllData;
    return typeof held === 'boolean' ? { viewAllData: held } : { unread: NO_PERMISSION_ANSWERED };
  } catch (err: unknown) {
    return { unread: extractErrorMessage(err) };
  }
}

/**
 * Why a read of `conn` that found nothing does not tell that nothing is
 * there: a SOQL read leaves out what sharing hides from the user it is made
 * as, live or in the recycle bin, without a word. Undefined for a user who
 * sees every record; a user whose permissions could not be read is not taken
 * for one.
 *
 * @param org - The org, as the words name it.
 */
export async function unseenIn(conn: ReadAsConnection, org: string): Promise<string | undefined> {
  const readAs = await readAsOf(conn);
  if ('unread' in readAs) {
    return `whether the user ${org} is read as has View All Data could not be read (${readAs.unread})`;
  }
  return readAs.viewAllData ? undefined : `the user ${org} is read as has no View All Data`;
}

/** The read of `conn`, made the first time it is asked for and answered the same after. */
export function readAsOnce(conn: ReadAsConnection): () => Promise<ReadAs> {
  let read: Promise<ReadAs> | undefined;
  return () => (read ??= readAsOf(conn));
}

/** What a reader answers, a reader that throws included: permissions not read, never a failed run. */
export async function readAsSaid(read: () => Promise<ReadAs>): Promise<ReadAs> {
  try {
    return await read();
  } catch (err: unknown) {
    return { unread: extractErrorMessage(err) };
  }
}

/**
 * The line a run says of how it read `org`, in the command line's words:
 * nothing for a user who sees every record, or for a read nobody made.
 */
export function readAsLine(readAs: ReadAs | undefined, org: string): string | undefined {
  if (readAs === undefined) return undefined;
  const bound = 'what that user cannot see is neither counted nor copied';
  if ('unread' in readAs) {
    return (
      `permissions not read: whether the user SandForge reads ${org} as has View All Data is ` +
      `not known (${readAs.unread}); without it, ${bound}`
    );
  }
  return readAs.viewAllData
    ? undefined
    : `the user SandForge reads ${org} as has no View All Data: ${bound}`;
}

/** {@link readAsLine} as a sentence of its own, for a summary that goes on after another. */
export function readAsSentence(readAs: ReadAs | undefined, org: string): string | undefined {
  const line = readAsLine(readAs, org);
  return line === undefined ? undefined : `${line.charAt(0).toUpperCase()}${line.slice(1)}.`;
}

/**
 * What a listing of the copies kept on this machine says beside one read
 * bounded: nothing of one read whole, or of one kept before the read was.
 */
export function readAsListed(readAs: ReadAs | undefined): string | undefined {
  if (readAs === undefined || ('viewAllData' in readAs && readAs.viewAllData)) return undefined;
  return 'unread' in readAs
    ? `permissions not read (${readAs.unread}): it holds what the user it was read as could see`
    : 'read as a user without View All Data: it holds what that user could see';
}

/** Read how `conn` reads `org`, and say the line where the read is bounded. */
export async function readAsNoted(
  conn: ReadAsConnection,
  org: string,
  say: (line: string) => void,
): Promise<ReadAs> {
  const readAs = await readAsOf(conn);
  const line = readAsLine(readAs, org);
  if (line !== undefined) say(line);
  return readAs;
}

/**
 * The reader of one run: {@link readAsNoted} when the run `asked` for it, the
 * first time it is given an open connection, and the same answer after,
 * without a second request or a second line — a run that reads it as it saves
 * and again as it keeps what a failed save left asks the org once. Nothing
 * when not asked.
 */
export function readAsReader(
  asked: boolean,
  org: string,
  say: (line: string) => void,
): (conn: ReadAsConnection | undefined) => Promise<ReadAs | undefined> {
  let read: Promise<ReadAs> | undefined;
  return async (conn) => {
    if (!asked) return undefined;
    if (read === undefined) {
      if (conn === undefined) return undefined;
      read = readAsNoted(conn, org, say);
    }
    return read;
  };
}
