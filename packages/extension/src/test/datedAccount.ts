/**
 * An account another run of this machine made in an org, which the org dates
 * anew at any write sent to it, as it dates a record summed by the rows under
 * it: what a run that writes there keeps the dates of (`MovedDates`).
 *
 * Lives under `src/test/` with no `.test.ts` suffix: a helper, not a suite.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { MOVED_DATES_FOLDER } from '../modules/forge/movedDates.js';
import { noteStorageWritten, storageWrittenDirOf } from '../modules/forge/storageWritten.js';

/** The org it is in, by its Organization Id: runs note what they write under no other name. */
export const DATED_ORG = '00D000000000001AAA';
export const DATED_ACCOUNT = '001000000000901AAA';

const BEFORE = '2026-10-22T09:00:00.000+0000';
const AFTER = '2026-10-22T10:00:00.000+0000';
const RUNS_AS = '005000000000001AAA';

/** What the list of the org keeps of it once the first write dated it. */
export const DATED_LINE = {
  id: DATED_ACCOUNT,
  was: BEFORE,
  wasBy: RUNS_AS,
  now: AFTER,
  nowBy: RUNS_AS,
};

type Call = (...args: never[]) => unknown;

/** A connection a test fakes, as far as it goes. */
interface FakeConnection {
  sobject?: (objectApiName: string) => Record<string, Call>;
  query?: Call;
  request?: Call;
}

/** `connection`, to an org that holds the account, once another run noted what it made there. */
export function withDatedAccount<C extends object>(connection: C): C {
  noteStorageWritten(DATED_ORG, { Account: 1 }, { over: [] });
  const { sobject, query, request } = connection as FakeConnection;
  let at = BEFORE;
  let writes = 0;
  const dating =
    (write: Call): Call =>
    (...args) => {
      // A second later at each write.
      at = new Date(Date.parse(AFTER) + 1000 * writes++).toISOString().replace('Z', '+0000');
      return write(...args);
    };
  return {
    ...connection,
    query: ((soql: string) =>
      /^SELECT Id, LastModifiedDate, LastModifiedById FROM Account\b/.test(soql)
        ? Promise.resolve({
            done: true,
            totalSize: 1,
            records: [
              { Id: DATED_ACCOUNT, LastModifiedDate: at, LastModifiedById: RUNS_AS },
            ].filter(({ Id }) => soql.includes(Id)),
          })
        : ((query as ((soql: string) => unknown) | undefined)?.(soql) ??
          Promise.resolve({ done: true, totalSize: 0, records: [] }))) as Call,
    soap: { getUserInfo: async () => ({ userId: RUNS_AS }) },
    sobject: (objectApiName: string) =>
      Object.fromEntries(
        Object.entries(sobject?.(objectApiName) ?? {}).map(([name, write]) => [
          name,
          dating(write),
        ]),
      ),
    ...(request
      ? {
          request: ((asked?: { method?: string }) =>
            (asked?.method === 'POST' ? dating(request) : request)(asked as never)) as Call,
        }
      : {}),
  };
}

/** The lookup of an object to it, as its describe names it. */
export const TO_AN_ACCOUNT = {
  name: 'AccountId',
  label: 'Account',
  type: 'reference',
  referenceTo: ['Account'],
  createable: true,
  updateable: true,
  nillable: true,
};

/** The lines the list of the org keeps. */
export function datesKept(): unknown[] {
  const file = join(
    dirname(storageWrittenDirOf()),
    MOVED_DATES_FOLDER,
    `${DATED_ORG.slice(0, 15)}.ndjson`,
  );
  return existsSync(file)
    ? readFileSync(file, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as unknown)
    : [];
}
