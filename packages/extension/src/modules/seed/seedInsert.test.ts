import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  bulkRows,
  MAY_HAVE_BEEN_WRITTEN,
  seedInsert,
  STREAMING_THRESHOLD,
  type SeedInsertConnection,
  type SeedInsertDeps,
} from './seedInsert.js';
import type { InsertedRow } from './SeedOrchestrator.js';
import { GOVERNOR_LIMIT_KEPT_WHOLE } from '../../core/common/governorLimit.js';
import { nodeSeedRunCreations, SEED_RUNS_DIR } from './SeedRunCreations.js';
import { nodeSyncRunCreations } from '../sync/SyncRunCreations.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import { RetryableOperation } from '../../core/engine/RetryableOperation.js';
import { whatTheWriteLeft } from '../../core/common/thrownWrite.js';
import type { BulkJobHandle, BulkJobRecordResult } from '../../core/engine/BulkApiExecutor.js';
import { lockedParentOrg, type LockedParentOrg } from '../../test/lockedParentOrg.js';
import { RULE_WORDS, RULE_WORDS_SAID } from '../../test/refusalSaid.js';

/** `count` records of `object`, each a name of its own. */
function records(count: number): Record<string, unknown>[] {
  return Array.from({ length: count }, (_, i) => ({ Name: `Row ${i}` }));
}

/**
 * An org that takes every record it is sent: through REST, `create` calls of
 * the size sent; through the Bulk API, jobs that complete at once. `ruled`
 * are the objects an active duplicate rule watches.
 */
function fakeOrg({
  ruled = [] as string[],
  rulesUnread = false,
  jobIds = false,
  failRest = false,
} = {}) {
  const restCalls: Array<{ object: string; rows: number; headers: Record<string, string> }> = [];
  const jobs: Array<{ object: string; uploads: number }> = [];
  /** The jobs closed, in order. */
  const closed: string[] = [];
  let made = 0;
  const id = (): string => `a00000000000${String(100000 + made++).slice(-6)}`;
  const conn: SeedInsertConnection = {
    sobject: (object) => ({
      create: async (sent, options) => {
        restCalls.push({ object, rows: sent.length, headers: options.headers });
        if (failRest) throw new Error('UNABLE_TO_LOCK_ROW: try again');
        return sent.map(() => ({ success: true, id: id() }));
      },
    }),
    query: async () => {
      if (rulesUnread) throw new Error('INVALID_TYPE: DuplicateRule');
      return { records: ruled.map((SobjectType) => ({ SobjectType })) };
    },
    bulk2: {
      createJob: ({ object }) => {
        const entry = { object, uploads: 0 };
        jobs.push(entry);
        let sent = 0;
        const number = jobs.length;
        // jsforce gives a job its id once the org has opened it.
        let opened = false;
        const job: BulkJobHandle = {
          get id() {
            return jobIds ? (opened ? `75000000000000${number}AAA` : undefined) : `750${number}`;
          },
          open: async () => {
            opened = true;
          },
          uploadData: async (csv: string) => {
            entry.uploads++;
            sent = csv.trim().split('\n').length - 1;
          },
          close: async () => {
            closed.push(object);
          },
          abort: async () => {},
          check: async () => ({ state: 'JobComplete', numberRecordsProcessed: sent }),
          getAllResults: async (): Promise<BulkJobRecordResult[]> =>
            Array.from({ length: sent }, () => ({ success: true, id: id() })),
        };
        return job;
      },
    },
  };
  return { conn, restCalls, jobs, closed };
}

/** The write path over `org`, with the panel's defaults; `signal` is the run's cancel. */
function writer(org: ReturnType<typeof fakeOrg>, signal = new AbortController().signal) {
  const logged: string[] = [];
  const insert = seedInsert({
    conn: org.conn,
    bulkThreshold: 200,
    bulkManager: new BulkApiManager(5),
    retry: new RetryableOperation({ retryConfig: { maxRetries: 0 }, signal }),
    signal,
    label: 'seed:execute op-1',
    log: (line) => logged.push(line),
    onProgress: () => {},
  });
  return { insert, logged };
}

describe('the write path of a seed', () => {
  it('writes an insert of the bulk threshold or fewer through REST, a batch a call, with the duplicate header', async () => {
    const org = fakeOrg();
    const { insert } = writer(org);

    const answer = await insert('org', 'Account', records(200), 150);

    expect(org.jobs).toEqual([]);
    expect(org.restCalls.map((call) => call.rows)).toEqual([150, 50]);
    expect(org.restCalls[0].headers['Sforce-Duplicate-Rule-Header']).toBe('allowSave=true');
    expect(answer.successIds).toHaveLength(200);
    expect(answer.rows).toHaveLength(200);
  });

  it('sends an insert past the threshold as one Bulk API job', async () => {
    const org = fakeOrg();
    const { insert } = writer(org);

    const answer = await insert('org', 'Asset', records(201), 200);

    expect(org.restCalls).toEqual([]);
    expect(org.jobs).toEqual([{ object: 'Asset', uploads: 1 }]);
    expect(answer.successIds).toHaveLength(201);
  });

  it('opens no job for emails that name their task, whatever their number', async () => {
    // A job is taken row by row: an email refused, the org would write the tasks of the others again.
    for (const count of [450, STREAMING_THRESHOLD + 1]) {
      const org = fakeOrg();
      const emails = records(count).map((row) => ({ ...row, ActivityId: '00T000000000001AAA' }));

      const result = await writer(org).insert('org', 'EmailMessage', emails, 200);

      expect(result.successIds).toHaveLength(count);
      expect(org.jobs).toEqual([]);
      expect(org.restCalls).toHaveLength(Math.ceil(count / 200));
    }
  });

  it('sends an object a duplicate rule watches through REST, whatever it holds, and says why', async () => {
    const org = fakeOrg({ ruled: ['Contact'] });
    const { insert, logged } = writer(org);

    await insert('org', 'Contact', records(450), 200);

    expect(org.jobs).toEqual([]);
    expect(org.restCalls.map((call) => call.rows)).toEqual([200, 200, 50]);
    expect(logged).toContain(
      '[INFO] seed:execute op-1: Contact goes through REST: an active duplicate rule watches it, ' +
        'which a Bulk API job cannot waive',
    );
  });

  it('tells of each REST call before it goes and of what it created as it answers, before the insert returns', async () => {
    const org = fakeOrg({ ruled: ['Contact'] });
    const told: string[] = [];
    const insert = seedInsert({
      conn: org.conn,
      bulkThreshold: 200,
      bulkManager: new BulkApiManager(5),
      retry: new RetryableOperation({ retryConfig: { maxRetries: 0 } }),
      signal: new AbortController().signal,
      label: 'seed:execute op-1',
      log: () => {},
      onProgress: () => {},
      calls: {
        sending: (object, rows) => {
          told.push(`sending ${object} ${rows} after ${org.restCalls.length}`);
        },
        answered: (object, ids) =>
          told.push(`answered ${object} ${ids.length} after ${org.restCalls.length}`),
      },
    });

    await insert('org', 'Contact', records(450), 200);

    // Each call kept before it went, and its records once it answered, not all of them at the end.
    expect(told).toEqual([
      'sending Contact 200 after 0',
      'answered Contact 200 after 1',
      'sending Contact 200 after 1',
      'answered Contact 200 after 2',
      'sending Contact 50 after 2',
      'answered Contact 50 after 3',
    ]);
  });

  it('hands with each REST call the rows it sends, and none with a Bulk API job', async () => {
    const org = fakeOrg({ ruled: ['Contact'] });
    const handed: Array<[string, unknown]> = [];
    const insert = seedInsert({
      conn: org.conn,
      bulkThreshold: 200,
      bulkManager: new BulkApiManager(5),
      retry: new RetryableOperation({ retryConfig: { maxRetries: 0 } }),
      signal: new AbortController().signal,
      label: 'seed:execute op-1',
      log: () => {},
      onProgress: () => {},
      calls: {
        sending: (object, _rows, call) => void handed.push([object, call?.sent]),
        answered: () => undefined,
      },
    });
    const rows = records(250);

    await insert('org', 'Contact', rows, 200);
    await insert('org', 'Asset', records(STREAMING_THRESHOLD + 1), 200);

    expect(handed.slice(0, 2)).toEqual([
      ['Contact', rows.slice(0, 200)],
      ['Contact', rows.slice(200)],
    ]);
    expect(handed.slice(2).map(([object, sent]) => [object, sent])).toEqual(
      handed.slice(2).map(() => ['Asset', undefined]),
    );
  });

  it('names a Bulk API job by its id once the org has opened it, before the job is closed', async () => {
    const org = fakeOrg({ jobIds: true });
    const told: string[] = [];
    const insert = seedInsert({
      conn: org.conn,
      bulkThreshold: 200,
      bulkManager: new BulkApiManager(5),
      retry: new RetryableOperation({ retryConfig: { maxRetries: 0 } }),
      signal: new AbortController().signal,
      label: 'seed:execute op-1',
      log: () => {},
      onProgress: () => {},
      calls: {
        sending: (object, rows, call) => {
          told.push(
            `sending ${object} ${rows}${call?.job ? ` job ${call.job}` : ''} closed ${org.closed.length}`,
          );
        },
        answered: (object, ids) => told.push(`answered ${object} ${ids.length}`),
      },
    });

    await insert('org', 'Contact', records(250), 200);
    await insert('org', 'Asset', records(STREAMING_THRESHOLD + 1), 200);

    expect(told).toEqual([
      'sending Contact 250 closed 0',
      'sending Contact 250 job 750000000000001AAA closed 0',
      'answered Contact 250',
      `sending Asset ${STREAMING_THRESHOLD + 1} closed 1`,
      `sending Asset ${STREAMING_THRESHOLD + 1} job 750000000000002AAA closed 1`,
      `answered Asset ${STREAMING_THRESHOLD + 1}`,
    ]);
  });

  it('answers a REST call the org failed on with nothing created, so the call is no longer under way', async () => {
    const org = fakeOrg({ failRest: true });
    const told: string[] = [];
    const insert = seedInsert({
      conn: org.conn,
      bulkThreshold: 200,
      bulkManager: new BulkApiManager(5),
      retry: new RetryableOperation({ retryConfig: { maxRetries: 0 } }),
      signal: new AbortController().signal,
      label: 'seed:execute op-1',
      log: () => {},
      onProgress: () => {},
      calls: {
        sending: (object, rows) => {
          told.push(`sending ${object} ${rows}`);
        },
        answered: (object, ids) => told.push(`answered ${object} ${ids.length}`),
      },
    });

    const answer = await insert('org', 'Account', records(3), 200);

    expect(answer.successIds).toEqual([]);
    expect(told).toEqual(['sending Account 3', 'answered Account 0']);
  });

  it('sends an object a duplicate rule watches through REST past 10 000 records too, and says it is slower', async () => {
    const org = fakeOrg({ ruled: ['Contact'] });
    const { insert, logged } = writer(org);

    const answer = await insert('org', 'Contact', records(STREAMING_THRESHOLD + 500), 200);

    expect(org.jobs).toEqual([]);
    expect(org.restCalls).toHaveLength(53);
    expect(org.restCalls.every((call) => call.headers['Sforce-Duplicate-Rule-Header'])).toBe(true);
    expect(answer.successIds).toHaveLength(STREAMING_THRESHOLD + 500);
    expect(logged).toContain(
      '[INFO] seed:execute op-1: Contact goes through REST: an active duplicate rule watches it, ' +
        'which a Bulk API job cannot waive — 10500 records in 53 calls, slower than one job',
    );
  });

  it('sends what a standard duplicate rule watches through REST when the rules could not be read, says so in the result, and the rest as a job', async () => {
    // Sent as jobs past rules nobody could read — the query needs View
    // Setup — the standard account rule refused 296 of 500 accounts, said
    // only in the log.
    const org = fakeOrg({ rulesUnread: true });
    const { insert, logged } = writer(org);

    const contacts = await insert('org', 'Contact', records(300), 200);
    const leads = await insert('org', 'Lead', records(300), 200);
    await insert('org', 'Asset', records(300), 200);

    expect(org.jobs.map((job) => job.object)).toEqual(['Asset']);
    expect(org.restCalls).toHaveLength(4);
    expect(org.restCalls.every((call) => call.headers['Sforce-Duplicate-Rule-Header'])).toBe(true);
    expect(contacts.notes).toEqual([
      "The org's duplicate rules could not be read (the user SandForge connects as needs View " +
        'Setup and Configuration): Contact, which a standard duplicate rule watches, was sent ' +
        'through REST, whose header lets its matches be saved, rather than as a Bulk API job.',
    ]);
    expect(leads.notes?.[0]).toContain('Lead, which a standard duplicate rule watches');
    expect(logged.filter((line) => line.includes('could not be read:'))).toHaveLength(1);
  });

  it('sends an insert past 10 000 records as one job, uploaded once', async () => {
    const org = fakeOrg();
    const { insert } = writer(org);

    const answer = await insert('org', 'Asset', records(STREAMING_THRESHOLD + 500), 200);

    expect(org.restCalls).toEqual([]);
    expect(org.jobs).toEqual([{ object: 'Asset', uploads: 1 }]);
    expect(answer.successIds).toHaveLength(STREAMING_THRESHOLD + 500);
    expect(answer.errors).toEqual([]);
  });

  it('opens no job and sends no call once the run is cancelled', async () => {
    const org = fakeOrg();
    const stop = new AbortController();
    stop.abort();
    const { insert } = writer(org, stop.signal);

    for (const count of [50, 300, STREAMING_THRESHOLD + 1]) {
      expect(await insert('org', 'Asset', records(count), 200)).toMatchObject({
        successIds: [],
        stopped: true,
      });
    }
    expect(org.jobs).toEqual([]);
    expect(org.restCalls).toEqual([]);
  });

  it('keeps every error of a refused record with its code, and counts each record of a lost batch', async () => {
    const org = fakeOrg();
    org.conn.sobject = (object) => ({
      create: async (sent) => {
        org.restCalls.push({ object, rows: sent.length, headers: {} });
        if (sent.length === 1) {
          return [
            {
              success: false,
              errors: [{ statusCode: 'REQUIRED_FIELD_MISSING', message: 'Name', fields: ['Name'] }],
            },
          ];
        }
        throw Object.assign(new Error('UNABLE_TO_LOCK_ROW'), { errorCode: 'UNABLE_TO_LOCK_ROW' });
      },
    });
    const { insert } = writer(org);

    const one = await insert('org', 'Account', records(1), 200);
    const lost = await insert('org', 'Account', records(3), 200);

    expect(one.errors).toEqual(['REQUIRED_FIELD_MISSING: Name [Name]']);
    expect(lost.errors).toHaveLength(3);
  });
});

describe('the write path of a seed, into a target where another transaction holds the parent', () => {
  /** The account the records hang from, which another transaction holds. */
  const HUB = `001${'0'.repeat(11)}9AAA`;

  /** `count` contacts: the first `onHub` under the held account, the others under none. */
  function contacts(count: number, onHub = count): Record<string, unknown>[] {
    return Array.from({ length: count }, (_, i) => ({
      LastName: `Contact ${i}`,
      ...(i < onHub ? { AccountId: HUB } : {}),
    }));
  }

  /** The write path over `org`, its waits kept rather than waited out. */
  function lockedWriter(org: LockedParentOrg, onWait?: () => void, signal?: AbortSignal) {
    const waits: number[] = [];
    const created: string[] = [];
    const stop = signal ?? new AbortController().signal;
    const insert = seedInsert({
      conn: org.connection as unknown as SeedInsertConnection,
      bulkThreshold: 200,
      bulkManager: new BulkApiManager(5),
      retry: new RetryableOperation({ retryConfig: { maxRetries: 0 }, signal: stop }),
      signal: stop,
      label: 'seed:execute op-1',
      log: () => {},
      onProgress: () => {},
      calls: { sending: () => {}, answered: (_object, ids) => created.push(...ids) },
      wait: async (ms) => {
        waits.push(ms);
        onWait?.();
      },
    });
    return { insert, waits, created };
  }

  it('sends again through REST only the records a Bulk API job refused for the lock, each created once, and says so', async () => {
    const org = lockedParentOrg({ parent: HUB, heldFor: 1 });
    const { insert, created } = lockedWriter(org);

    const answer = await insert('org', 'Contact', contacts(300, 150), 200);

    expect(org.jobs.map((job) => job.rows.length)).toEqual([300]);
    expect(org.rest.map((call) => call.rows.length)).toEqual([150]);
    expect(answer.successIds).toHaveLength(300);
    expect(answer.errors).toEqual([]);
    expect(answer.rows?.every((row) => row.id !== undefined)).toBe(true);
    expect(org.written).toHaveLength(300);
    expect(new Set(org.written.map((record) => record.row['LastName'])).size).toBe(300);
    expect(new Set(created).size).toBe(300);
    expect(answer.notes).toEqual([
      'Contact: 150 record(s) refused because the target could not lock a record their write ' +
        'needed (UNABLE_TO_LOCK_ROW), sent again up to 3 times, waiting longer each time: ' +
        '150 written.',
    ]);
  });

  it('sends again the records a REST call refused for the lock, after a wait that doubles each time', async () => {
    const org = lockedParentOrg({ parent: HUB, heldFor: 3 });
    const { insert, waits } = lockedWriter(org);

    const answer = await insert('org', 'Contact', contacts(150, 40), 200);

    expect(org.rest.map((call) => call.rows.length)).toEqual([150, 40, 40, 40]);
    expect(answer.successIds).toHaveLength(150);
    expect(answer.errors).toEqual([]);
    expect(org.written).toHaveLength(150);
    expect(waits).toHaveLength(3);
    expect(waits[2]).toBeGreaterThanOrEqual(4_000);
  });

  it('sends again the records an upload of more than 10 000 refused for the lock', async () => {
    const org = lockedParentOrg({ parent: HUB, heldFor: 1 });
    const { insert } = lockedWriter(org);

    const answer = await insert('org', 'Contact', contacts(STREAMING_THRESHOLD + 100, 100), 200);

    expect(org.jobs).toHaveLength(1);
    expect(org.rest.map((call) => call.rows.length)).toEqual([100]);
    expect(answer.successIds).toHaveLength(STREAMING_THRESHOLD + 100);
    expect(answer.errors).toEqual([]);
    expect(org.written).toHaveLength(STREAMING_THRESHOLD + 100);
  });

  it('leaves refused, saying how many times they went, the records the lock still held after their third send', async () => {
    const org = lockedParentOrg({ parent: HUB, heldFor: Infinity });
    const { insert } = lockedWriter(org);

    const answer = await insert('org', 'Contact', contacts(10, 4), 200);

    expect(org.rest.map((call) => call.rows.length)).toEqual([10, 4, 4, 4]);
    expect(answer.successIds).toHaveLength(6);
    expect(answer.errors).toHaveLength(4);
    for (const error of answer.errors) {
      expect(error).toMatch(/^UNABLE_TO_LOCK_ROW: unable to obtain exclusive access/);
      expect(error).toContain('sent again 3 times, waiting longer each time');
    }
    expect(answer.notes?.[0]).toContain('0 written, 4 still refused for the lock');
  });

  it('sends nothing again once the run is cancelled', async () => {
    const org = lockedParentOrg({ parent: HUB, heldFor: Infinity });
    const stop = new AbortController();
    const { insert } = lockedWriter(org, () => stop.abort(), stop.signal);

    const answer = await insert('org', 'Contact', contacts(3), 200);

    expect(org.rest).toHaveLength(1);
    expect(answer.errors).toHaveLength(3);
    expect(answer.errors[0]).not.toContain('sent again');
    expect(answer.notes?.[0]).toContain('3 not sent again: the run was stopped');
  });

  it('sends nothing again of a call the org failed whole, which the retry of calls covers', async () => {
    const org = fakeOrg({ failRest: true });
    const { insert } = writer(org);

    const answer = await insert('org', 'Account', records(3), 200);

    expect(org.restCalls).toHaveLength(1);
    expect(answer.errors).toHaveLength(3);
    expect(answer.notes).toBeUndefined();
  });
});

describe('the write path of a seed, into a target whose trigger passes a Salesforce limit on a large call', () => {
  /** What the org answers each record of a call its trigger refused for the limit. */
  const LIMIT_REFUSAL = {
    statusCode: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
    message: 'Ledger_Trigger: System.LimitException: Too many SOQL queries: 101',
    fields: [],
  };

  /**
   * An org whose trigger runs a query per record, once for the whole call: a
   * call of more than `above` records is refused row by row for the limit,
   * nothing of it written, as a trap org refused 200 and took 100. `ruled`
   * are the objects an active duplicate rule watches, sent through REST
   * however many their records. `hooks.answering` sees each call before it
   * answers; `hooks.throws` makes a call throw, as a connection cut does.
   */
  function limitOrg({ above = 100, ruled = [] as string[] } = {}) {
    const restCalls: number[] = [];
    const written: Array<Record<string, unknown>> = [];
    const hooks: {
      answering?: (rows: number, call: number) => Promise<void> | void;
      throws?: (rows: number, call: number) => boolean;
    } = {};
    let made = 0;
    const conn: SeedInsertConnection = {
      sobject: () => ({
        create: async (sent) => {
          restCalls.push(sent.length);
          await hooks.answering?.(sent.length, restCalls.length);
          if (hooks.throws?.(sent.length, restCalls.length)) {
            throw new Error('socket hang up');
          }
          if (sent.length > above) {
            return sent.map(() => ({ success: false, errors: [LIMIT_REFUSAL] }));
          }
          written.push(...sent);
          // Ids that differ in their first fifteen characters, as a run's file keeps them.
          return sent.map(() => ({
            success: true,
            id: `a00${String(++made).padStart(12, '0')}AAA`,
          }));
        },
      }),
      query: async () => ({ records: ruled.map((SobjectType) => ({ SobjectType })) }),
      bulk2: {
        createJob: () => {
          throw new Error('a seed under the threshold opens no job');
        },
      },
    };
    return { conn, restCalls, written, hooks };
  }

  /** The write path over `org`, with the panel's defaults and what `extra` sets. */
  function limitWriter(org: ReturnType<typeof limitOrg>, extra: Partial<SeedInsertDeps> = {}) {
    const logged: string[] = [];
    const signal = extra.signal ?? new AbortController().signal;
    const insert = seedInsert({
      conn: org.conn,
      bulkThreshold: 200,
      bulkManager: new BulkApiManager(5),
      retry: new RetryableOperation({ retryConfig: { maxRetries: 0 }, signal }),
      signal,
      label: 'seed:execute op-1',
      log: (line) => logged.push(line),
      onProgress: () => {},
      ...extra,
    });
    return { insert, logged };
  }

  it('writes every record a call of 200 was refused for the limit: one on its own, then in calls of 100', async () => {
    const org = limitOrg();
    const { insert, logged } = limitWriter(org);

    const answer = await insert('org', 'Account', records(200), 200);

    expect(org.restCalls).toEqual([200, 1, 100, 99]);
    expect(org.written).toHaveLength(200);
    expect(new Set(org.written.map((record) => record['Name'])).size).toBe(200);
    expect(answer.successIds).toHaveLength(200);
    expect(answer.errors).toEqual([]);
    // Each answer in the place of its record, the held rows' included.
    expect(answer.rows).toHaveLength(200);
    expect(answer.rows?.every((row) => row.id !== undefined)).toBe(true);
    // The object's whole account, apart from what this insert alone says.
    expect(answer.limitNotes).toEqual([
      'Account: Ledger_Trigger hit Too many SOQL queries on a call of 200: sent 100 at a time, ' +
        '3 calls more.',
    ]);
    expect(answer.notes).toBeUndefined();
    expect(logged).toEqual([
      '[WARN] seed:execute op-1: Account: Ledger_Trigger hit Too many SOQL queries on a call of 200',
    ]);
  });

  it('sends the next records of the object at the size the limit called for, from their first call', async () => {
    const org = limitOrg();
    const { insert } = limitWriter(org);

    await insert('org', 'Account', records(200), 200);
    const second = await insert('org', 'Account', records(200), 200);
    const other = await insert('org', 'Asset', records(50), 200);

    expect(org.restCalls).toEqual([200, 1, 100, 99, 100, 100, 50]);
    expect(second.successIds).toHaveLength(200);
    // The calls of the whole run, in place of what the first insert said.
    expect(second.limitNotes).toEqual([
      'Account: Ledger_Trigger hit Too many SOQL queries on a call of 200: sent 100 at a time, ' +
        '4 calls more.',
    ]);
    // An object no limit refused says nothing of it.
    expect(other.limitNotes).toBeUndefined();
  });

  it('keeps each call before it goes and answers it before the next, so a run cut during a smaller call names that call', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'seed-insert-limit-'));
    try {
      const runs = nodeSeedRunCreations(dir);
      const recorder = runs.recorder({ runId: 'op-limit', targetOrgId: 'org-target' });
      const org = limitOrg({ ruled: ['Contact'] });
      const told: string[] = [];
      /** What the run's file named under way as each call went, read before it answered. */
      const underWay: Array<number | undefined> = [];
      org.hooks.answering = async (rows) => {
        // Read as `sandforge seed --remove` reads a run killed now (`inFlight`).
        await vi.waitFor(async () =>
          expect((await runs.get('op-limit'))?.inFlight?.rows).toBe(rows),
        );
        underWay.push((await runs.get('op-limit'))?.inFlight?.rows);
      };
      const { insert } = limitWriter(org, {
        calls: {
          sending: (object, rows) => {
            told.push(`sending ${object} ${rows}`);
            recorder.sending(object, rows);
          },
          answered: (object, ids) => {
            told.push(`answered ${object} ${ids.length}`);
            recorder.answered(object, ids);
          },
        },
      });

      const answer = await insert('org', 'Contact', records(250), 200);

      expect(answer.successIds).toHaveLength(250);
      expect(org.restCalls).toEqual([200, 1, 100, 99, 50]);
      expect(underWay).toEqual([200, 1, 100, 99, 50]);
      expect(told).toEqual([
        'sending Contact 200',
        'answered Contact 0',
        'sending Contact 1',
        'answered Contact 1',
        'sending Contact 100',
        'answered Contact 100',
        'sending Contact 99',
        'answered Contact 99',
        'sending Contact 50',
        'answered Contact 50',
      ]);
      await vi.waitFor(async () => {
        const kept = await runs.get('op-limit');
        expect(kept?.inFlight).toBeUndefined();
        expect(kept?.created.flatMap((object) => object.ids)).toHaveLength(250);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('never sends again, smaller or not, a call that threw once its tries were spent, which may have written: its records stay failed, the others go on', async () => {
    const org = limitOrg({ ruled: ['Account'] });
    // The second of the halves is cut: whatever the org did with it, it goes no more.
    org.hooks.throws = (_rows, call) => call === 4;
    const { insert } = limitWriter(org);

    const answer = await insert('org', 'Account', records(250), 200);

    expect(org.restCalls).toEqual([200, 1, 100, 99, 50]);
    expect(answer.successIds).toHaveLength(151);
    expect(answer.errors).toHaveLength(99);
    const uncertain = `socket hang up — ${MAY_HAVE_BEEN_WRITTEN}`;
    expect(answer.errors.every((error) => error === uncertain)).toBe(true);
    expect(answer.rows?.slice(101, 200).every((row) => row.error === uncertain)).toBe(true);
  });

  it('never splits a call that threw with a limit in its words: nothing says which of its records the org wrote', async () => {
    const org = limitOrg();
    org.conn.sobject = () => ({
      create: async (sent) => {
        org.restCalls.push(sent.length);
        throw new Error(LIMIT_REFUSAL.message);
      },
    });
    const { insert } = limitWriter(org);

    const answer = await insert('org', 'Account', records(150), 200);

    expect(org.restCalls).toEqual([150]);
    expect(answer.errors).toHaveLength(150);
    expect(answer.limitNotes).toBeUndefined();
  });

  it('leaves refused for the limit, and says why, what the requests the org has left allow no smaller call for', async () => {
    const org = limitOrg();
    const { insert, logged } = limitWriter(org, { splitAllowance: 0 });

    const answer = await insert('org', 'Account', records(200), 200);

    expect(org.restCalls).toEqual([200]);
    expect(answer.successIds).toEqual([]);
    expect(answer.errors).toHaveLength(200);
    expect(answer.errors[0]).toContain('Too many SOQL queries');
    expect(answer.limitNotes).toEqual([
      'Account: Ledger_Trigger hit Too many SOQL queries on a call of 200.',
      '200 not sent in smaller calls: what the org has left today allowed the run none.',
    ]);
    // The log says the refusal, and promises no record on its own the
    // allowance does not pay for.
    expect(logged).toEqual([
      '[WARN] seed:execute op-1: Account: Ledger_Trigger hit Too many SOQL queries on a call of 200',
    ]);
  });

  it('leaves the object whole when the records sent on their own are refused for the limit too', async () => {
    // A trigger past the limit for every record, alone or not.
    const org = limitOrg({ above: 0 });
    const { insert } = limitWriter(org);

    const answer = await insert('org', 'Account', records(200), 200);

    expect(org.restCalls).toEqual([200, 1, 1]);
    expect(answer.errors).toHaveLength(200);
    expect(answer.limitNotes?.[0]).toBe(
      'Account: Ledger_Trigger hit Too many SOQL queries on a call of 200, and 2 records sent on ' +
        'their own were refused too: not sent in smaller calls, 2 calls more.',
    );
    expect(answer.limitNotes?.[1]).toMatch(
      /^Not sent in smaller calls: records of the same object/,
    );
  });

  it('stops before its next smaller call once the run is cancelled, the records refused for the limit counted as refused', async () => {
    const org = limitOrg();
    const stop = new AbortController();
    // Cancelled as the first of the halves goes.
    org.hooks.answering = (rows) => {
      if (rows === 100) stop.abort();
    };
    const { insert } = limitWriter(org, { signal: stop.signal });

    const answer = await insert('org', 'Account', records(200), 200);

    expect(org.restCalls).toEqual([200, 1, 100]);
    expect(answer.stopped).toBe(true);
    expect(answer.successIds).toHaveLength(101);
    // The 99 the half not sent held: refused by the call of 200, sent no more.
    expect(answer.errors).toHaveLength(99);
    expect(answer.rows).toHaveLength(200);
    expect(answer.rows?.slice(101).every((row) => row.error?.includes('Too many SOQL'))).toBe(true);
  });
});

describe('the write path of a seed, a Bulk API job whose chunks a trigger refuses for a Salesforce limit', () => {
  /*
   * The words a real target answered: a trigger that ran two queries per
   * record had each chunk of 200 a job handed it refused whole, past the 200
   * queries an asynchronous transaction allows, and a REST call of 100
   * refused past the 100 a synchronous one allows; 50 records went either
   * way. The trigger's name here is not the org's.
   */

  /** A record of a job's chunk the trigger refused, in `sf__Error` as the job wrote it. */
  const JOB_LIMIT_REFUSAL =
    'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY:Ledger_Trigger: System.LimitException: Too many SOQL queries: 201:--';

  /** A record of a REST call the trigger refused. */
  const REST_LIMIT_REFUSAL = {
    statusCode: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
    message: 'Ledger_Trigger: System.LimitException: Too many SOQL queries: 101',
    fields: [] as string[],
  };

  /** A record another transaction holds the parent of, as the org refuses it. */
  const LOCK_REFUSAL = {
    statusCode: 'UNABLE_TO_LOCK_ROW',
    message: `unable to obtain exclusive access to this record or 1 records: 001${'0'.repeat(11)}9AAA`,
  };

  /** Why a job failed whole, naming the limit as a trigger's refusal would. */
  const JOB_FAILED_FOR_THE_LIMIT =
    'Ledger_Trigger: System.LimitException: Too many SOQL queries: 201';

  /**
   * The line an object's result opens with once records a job was refused for
   * a limit went again: no count a later pass of the object could belie.
   */
  function jobLine(object: string, what: string): string {
    return (
      `${object}: records a Bulk API job was refused for a Salesforce limit of the target's ` +
      'automation, 200 at a time as a job hands them to a trigger, go again through REST in ' +
      `smaller calls: ${what}.`
    );
  }

  /** The rows of a Bulk API CSV upload, by its header's columns: no comma or quote in a cell. */
  function rowsOfCsv(csv: string): Array<Record<string, string>> {
    const [header = '', ...lines] = csv.trim().split('\n');
    const columns = header.split(',').map((cell) => cell.replace(/^"|"$/g, ''));
    return lines.map((line) => {
      const cells = line.split(',').map((cell) => cell.replace(/^"|"$/g, ''));
      return Object.fromEntries(columns.map((column, i) => [column, cells[i] ?? '']));
    });
  }

  /**
   * An org whose trigger runs two queries per record, once for each
   * transaction: a Bulk API job hands it its records 200 at a time and refuses
   * a chunk of more than `jobAbove` record by record in its failed results,
   * nothing of it written; a REST call of more than `restAbove` is refused so
   * too. `refused` words a job's refusal of a record otherwise, or refuses a
   * record no limit refused; `failed` fails the job whole with that error,
   * its records `unprocessed`, or with no result at all (`results: false`).
   * The records `locked` names are refused once, by the first REST call the
   * trigger takes them in, because another transaction holds a record their
   * insert needs, and written by the next. The record `heavy` names takes the
   * limit alone, whatever the length of its call or chunk, and none without it
   * is refused.
   * Every record written is kept with the row it came from, so a row written
   * twice shows. `hooks.answering` sees each REST call before it answers.
   */
  function jobLimitOrg({
    jobAbove = 100,
    restAbove = 50,
    refused,
    failed,
    results = true,
    locked = new Set<string>(),
    heavy,
  }: {
    jobAbove?: number;
    restAbove?: number;
    refused?: (chunk: number) => string | undefined;
    failed?: string;
    results?: boolean;
    locked?: ReadonlySet<string>;
    heavy?: string;
  } = {}) {
    /** Of `locked`, the records refused for the lock already: the next call writes them. */
    const letGo = new Set<string>();
    const rest: number[] = [];
    const jobs: number[] = [];
    const written: Array<{ id: string; row: Record<string, unknown> }> = [];
    const hooks: {
      answering?: (rows: number, call: number) => Promise<void> | void;
      throws?: (rows: number, call: number) => Error | undefined;
    } = {};
    let made = 0;
    const past = (rows: ReadonlyArray<Record<string, unknown>>, above: number): boolean =>
      heavy === undefined ? rows.length > above : rows.some((row) => row['Name'] === heavy);
    const save = (row: Record<string, unknown>): string => {
      // Ids that differ in their first fifteen characters, as a run's file keeps them.
      const id = `a00${String(++made).padStart(12, '0')}AAA`;
      written.push({ id, row });
      return id;
    };
    const conn: SeedInsertConnection = {
      sobject: () => ({
        create: async (sent) => {
          rest.push(sent.length);
          await hooks.answering?.(sent.length, rest.length);
          const thrown = hooks.throws?.(sent.length, rest.length);
          if (thrown) throw thrown;
          if (past(sent, restAbove)) {
            return sent.map(() => ({ success: false, errors: [REST_LIMIT_REFUSAL] }));
          }
          return sent.map((row) => {
            const name = String(row['Name']);
            if (locked.has(name) && !letGo.has(name)) {
              letGo.add(name);
              return { success: false, errors: [{ ...LOCK_REFUSAL, fields: [] }] };
            }
            return { success: true, id: save(row) };
          });
        },
      }),
      query: async () => ({ records: [] }),
      bulk2: {
        createJob: () => {
          const number = jobs.length + 1;
          let uploaded: Array<Record<string, string>> = [];
          /** The job's answer, as jsforce's `getAllResults` gives it. */
          let answer = {
            successfulResults: [] as Array<Record<string, unknown>>,
            failedResults: [] as Array<Record<string, unknown>>,
            unprocessedRecords: [] as Array<Record<string, unknown>>,
          };
          const job: BulkJobHandle = {
            id: `750${String(number).padStart(12, '0')}AAA`,
            open: async () => {},
            uploadData: async (csv) => {
              uploaded = rowsOfCsv(csv);
              jobs.push(uploaded.length);
            },
            close: async () => {
              answer = { successfulResults: [], failedResults: [], unprocessedRecords: [] };
              if (failed !== undefined) {
                if (results) answer.unprocessedRecords.push(...uploaded);
                return;
              }
              // The trigger is handed the job's records 200 at a time.
              for (let at = 0; at < uploaded.length; at += 200) {
                const chunk = uploaded.slice(at, at + 200);
                const error =
                  refused?.(chunk.length) ??
                  (past(chunk, jobAbove) ? JOB_LIMIT_REFUSAL : undefined);
                for (const cells of chunk) {
                  if (error !== undefined) {
                    answer.failedResults.push({ sf__Id: '', sf__Error: error, ...cells });
                  } else {
                    answer.successfulResults.push({
                      sf__Id: save(cells),
                      sf__Created: 'true',
                      ...cells,
                    });
                  }
                }
              }
            },
            abort: async () => {},
            check: async () =>
              failed === undefined
                ? { state: 'JobComplete', numberRecordsProcessed: uploaded.length }
                : { state: 'Failed', numberRecordsProcessed: 0, errorMessage: failed },
            getAllResults: async () => answer,
          };
          return job;
        },
      },
    };
    return { conn, rest, jobs, written, hooks };
  }

  /** The write path over `org`, with the panel's defaults and what `extra` sets. */
  function jobWriter(org: ReturnType<typeof jobLimitOrg>, extra: Partial<SeedInsertDeps> = {}) {
    const logged: string[] = [];
    const signal = extra.signal ?? new AbortController().signal;
    const insert = seedInsert({
      conn: org.conn,
      bulkThreshold: 200,
      bulkManager: new BulkApiManager(5),
      retry: new RetryableOperation({ retryConfig: { maxRetries: 0 }, signal }),
      signal,
      label: 'seed:execute op-1',
      log: (line) => logged.push(line),
      onProgress: () => {},
      ...extra,
    });
    return { insert, logged };
  }

  /** Whether each row names the record written from the record at its place, each written once. */
  function eachWrittenOnceAtItsPlace(
    org: ReturnType<typeof jobLimitOrg>,
    sent: ReadonlyArray<Record<string, unknown>>,
    rows: readonly InsertedRow[] | undefined,
  ): boolean {
    const idOf = new Map(org.written.map(({ id, row }) => [row['Name'], id]));
    return (
      rows !== undefined &&
      org.written.length === sent.length &&
      idOf.size === sent.length &&
      rows.length === sent.length &&
      sent.every((record, i) => rows[i].id !== undefined && rows[i].id === idOf.get(record['Name']))
    );
  }

  it('reads the limit a job refused a record for from its one error, in the words of the gate: code, message, no field', () => {
    const rows = bulkRows(
      { outcomes: [{ recordIndex: 0, success: false, error: JOB_LIMIT_REFUSAL }] },
      1,
    );

    expect(rows).toEqual([
      {
        error: JOB_LIMIT_REFUSAL,
        errorDetails: [
          {
            statusCode: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
            message: 'Ledger_Trigger: System.LimitException: Too many SOQL queries: 201',
            fields: [],
          },
        ],
      },
    ]);
  });

  it('writes every record a job was refused for the limit through REST: one on its own, then in halves, never at 200, each at its place', async () => {
    const org = jobLimitOrg();
    const { insert, logged } = jobWriter(org);
    const sent = records(250);

    const answer = await insert('org', 'Account', sent, 200);

    expect(org.jobs).toEqual([250]);
    // The second half, queued at 99, goes at the 50 the first one's refusal
    // called for: a call and a run of the trigger the org would have refused.
    expect(org.rest).toEqual([1, 100, 50, 50, 50, 49]);
    expect(answer.successIds).toHaveLength(250);
    expect(answer.errors).toEqual([]);
    expect(answer.stopped).toBeUndefined();
    expect(eachWrittenOnceAtItsPlace(org, sent, answer.rows)).toBe(true);
    expect(answer.limitNotes).toEqual([
      jobLine('Account', '200 written'),
      'Account: Ledger_Trigger hit Too many SOQL queries on a call of 200: sent 50 at a time, ' +
        '6 calls more.',
    ]);
    expect(answer.notes).toBeUndefined();
    expect(logged).toEqual([
      "[WARN] seed:execute op-1: Account: Ledger_Trigger hit Too many SOQL queries on a Bulk API job's chunk of 200",
    ]);
  });

  /** The records of a second insert of the object, none named as the first's. */
  const others = (count: number): Array<Record<string, unknown>> =>
    records(count).map((r) => ({ Name: `${String(r['Name'])}b` }));

  it('opens no second job for the object: its next records go through REST at the size learnt, each call paid, and the whole object is said once', async () => {
    const org = jobLimitOrg();
    const { insert } = jobWriter(org);

    await insert('org', 'Account', records(250), 200);
    const second = await insert('org', 'Account', others(250), 200);
    // Another object of as many records still goes as a job.
    await insert('org', 'Contact', others(250), 200);

    expect(org.jobs).toEqual([250, 250]);
    expect(org.rest.slice(0, 11)).toEqual([1, 100, 50, 50, 50, 49, 50, 50, 50, 50, 50]);
    expect(second.successIds).toHaveLength(250);
    expect(second.rows).toHaveLength(250);
    expect(second.errors).toEqual([]);
    expect(second.limitNotes).toEqual([
      jobLine('Account', '200 written'),
      'Account: Ledger_Trigger hit Too many SOQL queries on a call of 200: sent 50 at a time, ' +
        '11 calls more.',
    ]);
  });

  it('still opens the job when the smaller calls left do not pay for every record of it', async () => {
    const org = jobLimitOrg();
    // Six for the first insert, and three of the five the second would take.
    const { insert } = jobWriter(org, { splitAllowance: 9 });

    await insert('org', 'Account', records(250), 200);
    const second = await insert('org', 'Account', others(250), 200);

    expect(org.jobs).toEqual([250, 250]);
    expect(org.rest).toEqual([1, 100, 50, 50, 50, 49, 50, 50, 50]);
    expect(second.successIds).toHaveLength(200);
    expect(second.errors).toHaveLength(50);
  });

  it('still opens the job once a record took the limit alone: the chunks without it go through', async () => {
    const org = jobLimitOrg({ heavy: 'Row 150' });
    const { insert } = jobWriter(org);

    const first = await insert('org', 'Account', records(250), 200);
    const calls = org.rest.length;
    const second = await insert('org', 'Account', others(250), 200);

    expect(first.successIds).toHaveLength(249);
    expect(calls).toBeLessThan(20);
    expect(org.jobs).toEqual([250, 250]);
    expect(org.rest).toHaveLength(calls);
    expect(second.successIds).toHaveLength(250);
  });

  it('counts, cancelled in place of a job, the calls it cut and no more', async () => {
    const org = jobLimitOrg();
    const stop = new AbortController();
    const { insert } = jobWriter(org, { signal: stop.signal });
    await insert('org', 'Account', records(250), 200);
    org.hooks.answering = (_rows, call) => {
      if (call === 8) stop.abort();
    };

    const second = await insert('org', 'Account', others(250), 200);

    expect(second.stopped).toBe(true);
    expect(second.successIds).toHaveLength(100);
    expect(org.rest).toEqual([1, 100, 50, 50, 50, 49, 50, 50]);
    // Six before it, the two sent, and the third, cut as the cancel came:
    // not the five the 250 would have taken.
    expect(second.limitNotes?.at(-1)).toContain('sent 50 at a time, 9 calls more.');
  });

  it('sends nothing again when the requests the org has left allow no smaller call: the records stay refused as the job refused them', async () => {
    const org = jobLimitOrg();
    const { insert } = jobWriter(org, { splitAllowance: 0 });

    const answer = await insert('org', 'Account', records(250), 200);

    expect(org.rest).toEqual([]);
    expect(answer.successIds).toHaveLength(50);
    expect(answer.errors).toEqual(Array.from({ length: 200 }, () => JOB_LIMIT_REFUSAL));
    expect(answer.limitNotes).toEqual([
      'Account: Ledger_Trigger hit Too many SOQL queries on a call of 200.',
      '200 not sent in smaller calls: what the org has left today allowed the run none.',
    ]);
  });

  it.each([
    [
      'a validation rule',
      jobLimitOrg({
        refused: () => 'FIELD_CUSTOM_VALIDATION_EXCEPTION:Title is not one we use.:Title --',
      }),
    ],
    [
      "a trigger's recursion, which Salesforce says as a limit",
      jobLimitOrg({
        refused: () =>
          'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY:Ledger_Trigger: System.LimitException: Maximum trigger depth exceeded:--',
      }),
    ],
    [
      'two errors, the first a limit',
      jobLimitOrg({
        refused: () =>
          `${JOB_LIMIT_REFUSAL} FIELD_CUSTOM_VALIDATION_EXCEPTION:Title is not one we use.:Title --`,
      }),
    ],
    [
      'nothing the job processed, its error naming the limit',
      jobLimitOrg({ failed: JOB_FAILED_FOR_THE_LIMIT }),
    ],
    [
      'no result at all, the job failed for the limit',
      jobLimitOrg({ failed: JOB_FAILED_FOR_THE_LIMIT, results: false }),
    ],
  ])(
    'sends no record a job refused for %s again: no limit is read but from a record’s own one error',
    async (_why, org) => {
      const { insert, logged } = jobWriter(org);

      const answer = await insert('org', 'Account', records(201), 200);

      expect(org.rest).toEqual([]);
      expect(answer.successIds).toEqual([]);
      expect(answer.errors).toHaveLength(201);
      expect(answer.limitNotes).toBeUndefined();
      expect(logged).toEqual([]);
    },
  );

  it('counts as written the records a REST call sending again what a job was refused refused for a lock, once a send for the lock wrote them', async () => {
    // Ten records of the first half the trigger takes are refused for a lock once.
    const org = jobLimitOrg({
      locked: new Set(Array.from({ length: 10 }, (_, i) => `Row ${10 + i}`)),
    });
    const { insert } = jobWriter(org, { wait: async () => {} });
    const sent = records(250);

    const answer = await insert('org', 'Account', sent, 200);

    expect(org.rest).toEqual([1, 100, 50, 50, 50, 49, 10]);
    expect(answer.successIds).toHaveLength(250);
    expect(answer.errors).toEqual([]);
    expect(eachWrittenOnceAtItsPlace(org, sent, answer.rows)).toBe(true);
    expect(answer.limitNotes?.[0]).toBe(jobLine('Account', '200 written'));
    expect(answer.notes).toEqual([
      'Account: 10 record(s) refused because the target could not lock a record their write ' +
        'needed (UNABLE_TO_LOCK_ROW), sent again up to 3 times, waiting longer each time: ' +
        '10 written.',
    ]);
  });

  it('sends no more than two records on their own when they are refused for the limit too, the others left as the job refused them, and says it', async () => {
    // A trigger past the limit for every record, alone or not.
    const org = jobLimitOrg({ restAbove: 0 });
    const { insert } = jobWriter(org);

    const answer = await insert('org', 'Account', records(250), 200);

    expect(org.rest).toEqual([1, 1]);
    expect(answer.successIds).toHaveLength(50);
    expect(answer.errors).toHaveLength(200);
    expect(answer.rows?.slice(2, 200).every((row) => row.error === JOB_LIMIT_REFUSAL)).toBe(true);
    // Nothing was written so, and nothing left by a stop: the cost says the rest.
    expect(answer.limitNotes).toEqual([
      'Account: Ledger_Trigger hit Too many SOQL queries on a call of 200, and 2 records sent on ' +
        'their own were refused too: not sent in smaller calls, 2 calls more.',
      GOVERNOR_LIMIT_KEPT_WHOLE,
    ]);
  });

  it('never sends again the records of a call that broke once it was out, and says the org may hold them', async () => {
    const org = jobLimitOrg();
    // The call of 100 is cut once out: whatever the org did with it, it goes no more.
    org.hooks.throws = (rows) =>
      rows === 100
        ? Object.assign(new Error('request to the org failed, reason: ECONNRESET'), {
            name: 'FetchError',
            type: 'system',
            code: 'ECONNRESET',
            errno: 'ECONNRESET',
          })
        : undefined;
    const { insert } = jobWriter(org);

    const answer = await insert('org', 'Account', records(250), 200);

    expect(org.rest).toEqual([1, 100, 99, 50, 49]);
    expect(answer.successIds).toHaveLength(150);
    expect(answer.errors).toHaveLength(100);
    expect(answer.errors.every((error) => error.endsWith(MAY_HAVE_BEEN_WRITTEN))).toBe(true);
    expect(answer.limitNotes?.[0]).toBe(
      jobLine('Account', '100 written, 100 in a call that broke once sent: the org may hold them'),
    );
    expect(answer.limitCost?.jobRowsAgain).toEqual({ written: 100, mayHaveWritten: 100, left: 0 });
  });

  it('stops before its next call once the run is cancelled: the records not sent again keep the job’s refusal, none is lost from the account or written twice', async () => {
    const org = jobLimitOrg();
    const stop = new AbortController();
    // Cancelled as the first of the halves goes.
    org.hooks.answering = (rows) => {
      if (rows === 100) stop.abort();
    };
    const { insert } = jobWriter(org, { signal: stop.signal });

    const answer = await insert('org', 'Account', records(250), 200);

    expect(org.rest).toEqual([1, 100]);
    expect(answer.stopped).toBe(true);
    // The job's 50 and the record sent on its own.
    expect(answer.successIds).toHaveLength(51);
    expect(org.written).toHaveLength(51);
    expect(answer.errors).toHaveLength(199);
    expect(answer.rows).toHaveLength(250);
    // The 100 the refused call held, refused as it answered them; the 99 of
    // the half never sent, as the job refused them.
    expect(
      answer.rows
        ?.slice(1, 101)
        .every((row) =>
          row.error?.startsWith('CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: Ledger_Trigger'),
        ),
    ).toBe(true);
    expect(answer.rows?.slice(101, 200).every((row) => row.error === JOB_LIMIT_REFUSAL)).toBe(true);
    expect(answer.limitNotes?.[0]).toBe(
      jobLine(
        'Account',
        '1 written; the run was stopped before 199 more were written: 99 left as the job ' +
          'refused them, 100 left as a REST call refused them again',
      ),
    );
  });

  it('sends nothing again once the run was cancelled as the job ended, and says the records it refused for the limit were not sent again', async () => {
    const org = jobLimitOrg();
    const stop = new AbortController();
    const { insert } = jobWriter(org, {
      signal: stop.signal,
      // The cancel comes as the job's answer is told.
      calls: {
        sending: () => {},
        answered: () => stop.abort(),
      },
    });

    const answer = await insert('org', 'Account', records(250), 200);

    expect(org.rest).toEqual([]);
    expect(answer.stopped).toBe(true);
    expect(answer.successIds).toHaveLength(50);
    expect(answer.errors).toEqual(Array.from({ length: 200 }, () => JOB_LIMIT_REFUSAL));
    expect(answer.limitNotes).toEqual([
      jobLine(
        'Account',
        '0 written; the run was stopped before 200 were written: 200 left as the job refused them',
      ),
    ]);
    // In figures all the same, no record of the object settled after.
    expect(answer.limitCost).toMatchObject({
      automation: 'Ledger_Trigger',
      from: 200,
      extraCalls: 0,
      jobRowsAgain: { written: 0, mayHaveWritten: 0, left: 200 },
    });
  });

  it('keeps the job and each call that sends its records again before it goes, so a run killed during one names that call, and no job', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'seed-insert-job-limit-'));
    try {
      const runs = nodeSeedRunCreations(dir);
      const recorder = runs.recorder({ runId: 'op-job-limit', targetOrgId: 'org-target' });
      const org = jobLimitOrg();
      const told: string[] = [];
      /** What the run's file named under way as each call went, read before it answered. */
      const underWay: Array<{ rows?: number; job?: string } | undefined> = [];
      /** The records the calls before were answered an id for. */
      let answered = 0;
      org.hooks.answering = async (rows) => {
        let inFlight: { rows?: number; job?: string } | undefined;
        // Read as `sandforge seed --remove` reads a run killed now (`inFlight`),
        // once the file holds what the calls before answered: two calls of 50
        // follow each other, and the first, still in the file, passed for the
        // second, gone from it a read later.
        await vi.waitFor(async () => {
          const kept = await runs.get('op-job-limit');
          expect(kept?.created.flatMap((object) => object.ids) ?? []).toHaveLength(answered);
          expect(kept?.inFlight?.rows).toBe(rows);
          inFlight = kept?.inFlight;
        });
        underWay.push(inFlight && { rows: inFlight.rows, job: inFlight.job });
      };
      const { insert } = jobWriter(org, {
        calls: {
          sending: (object, rows, call) => {
            told.push(`sending ${object} ${rows}${call?.job ? ' job' : ''}`);
            recorder.sending(object, rows, call);
          },
          answered: (object, ids) => {
            told.push(`answered ${object} ${ids.length}`);
            answered += ids.length;
            recorder.answered(object, ids);
          },
        },
      });

      const answer = await insert('org', 'Account', records(250), 200);

      expect(answer.successIds).toHaveLength(250);
      expect(underWay).toEqual([1, 100, 50, 50, 50, 49].map((rows) => ({ rows, job: undefined })));
      expect(told).toEqual([
        'sending Account 250',
        'sending Account 250 job',
        'answered Account 50',
        'sending Account 1',
        'answered Account 1',
        'sending Account 100',
        'answered Account 0',
        'sending Account 50',
        'answered Account 50',
        'sending Account 50',
        'answered Account 50',
        'sending Account 50',
        'answered Account 50',
        'sending Account 49',
        'answered Account 49',
      ]);
      await vi.waitFor(async () => {
        const kept = await runs.get('op-job-limit');
        expect(kept?.inFlight).toBeUndefined();
        expect(new Set(kept?.created.flatMap((object) => object.ids))).toEqual(
          new Set(answer.successIds),
        );
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('leaves in the run’s file, read by a store of its own, the call a run was killed during as it sent again what a job was refused, its job answered and named no more', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'seed-insert-job-killed-'));
    try {
      const recorder = nodeSeedRunCreations(dir).recorder({
        runId: 'op-job-killed',
        targetOrgId: 'org-target',
      });
      const org = jobLimitOrg();
      // The call of 100 goes out and never answers: the run is killed during it.
      org.hooks.answering = (rows) => (rows === 100 ? new Promise<never>(() => {}) : undefined);
      const { insert } = jobWriter(org, {
        calls: {
          sending: (object, rows, call) => recorder.sending(object, rows, call),
          answered: (object, ids) => recorder.answered(object, ids),
        },
      });

      void insert('org', 'Account', records(250), 200);
      await vi.waitFor(() => expect(org.rest).toEqual([1, 100]));

      // Read as the next `sandforge seed --remove` reads it, by another process.
      await vi.waitFor(async () => {
        const kept = await nodeSeedRunCreations(dir).get('op-job-killed');
        expect(kept?.inFlight).toMatchObject({ objectApiName: 'Account', rows: 100 });
        expect(kept?.inFlight?.job).toBeUndefined();
        expect(kept?.jobs).toBeUndefined();
        // The job's 50 and the record sent on its own.
        expect(new Set(kept?.created.flatMap((object) => object.ids))).toEqual(
          new Set(org.written.map(({ id }) => id)),
        );
        expect(org.written).toHaveLength(51);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('sends again the records an upload of more than 10 000 was refused for the limit', async () => {
    // A REST call of 100 taken, so that the halves go as they are queued.
    const org = jobLimitOrg({ restAbove: 100 });
    const { insert } = jobWriter(org);
    const sent = records(STREAMING_THRESHOLD + 100);

    const answer = await insert('org', 'Account', sent, 200);

    expect(org.jobs).toEqual([STREAMING_THRESHOLD + 100]);
    // The job's last chunk of 100 taken; its 50 chunks of 200 refused.
    expect(org.rest).toEqual([1, ...Array.from({ length: 99 }, () => 100), 99]);
    expect(answer.successIds).toHaveLength(STREAMING_THRESHOLD + 100);
    expect(answer.errors).toEqual([]);
    expect(answer.stopped).toBeUndefined();
    expect(new Set(org.written.map(({ row }) => row['Name'])).size).toBe(STREAMING_THRESHOLD + 100);
    expect(answer.limitNotes?.[0]).toBe(jobLine('Account', `${STREAMING_THRESHOLD} written`));
  });
});

describe('the write path of a seed, a REST call that threw', () => {
  /** An error as jsforce's `HttpApiError` carries one: the code on `errorCode` and on `name`. */
  function apiError(errorCode: string): Error {
    return Object.assign(new Error(`${errorCode}: the org refused the call`), {
      name: errorCode,
      errorCode,
    });
  }

  /** A socket error as node-fetch hands it on, with the system error's code. */
  function fetchError(code: string): Error {
    return Object.assign(new Error(`request to the org failed, reason: ${code}`), {
      name: 'FetchError',
      type: 'system',
      code,
      errno: code,
    });
  }

  /**
   * What a call throws, what it left in the org (`whatTheWriteLeft`) and how
   * many times the panel's retry sends it: cut once it was out, sent once;
   * refused by the edge before the org had it, once; refused whole by the
   * org under a code of its own, which wrote nothing, tried again.
   */
  const THROWN: ReadonlyArray<{
    what: string;
    error: Error;
    left: ReturnType<typeof whatTheWriteLeft>;
    sends: number;
  }> = [
    {
      what: 'a reset once out',
      error: fetchError('ECONNRESET'),
      left: 'may-have-written',
      sends: 1,
    },
    {
      what: 'a socket hang up',
      error: new Error('socket hang up'),
      left: 'may-have-written',
      sends: 1,
    },
    {
      what: 'a timeout',
      error: Object.assign(new Error('The user aborted a request.'), { name: 'AbortError' }),
      left: 'may-have-written',
      sends: 1,
    },
    { what: 'a 502', error: apiError('ERROR_HTTP_502'), left: 'may-have-written', sends: 1 },
    { what: 'a 504', error: apiError('ERROR_HTTP_504'), left: 'may-have-written', sends: 1 },
    { what: 'a 503', error: apiError('ERROR_HTTP_503'), left: 'not-received', sends: 1 },
    { what: 'unavailable', error: apiError('SERVER_UNAVAILABLE'), left: 'not-written', sends: 4 },
    {
      what: 'running too long',
      error: apiError('REQUEST_RUNNING_TOO_LONG'),
      left: 'not-written',
      sends: 4,
    },
    { what: 'a session', error: apiError('INVALID_SESSION_ID'), left: 'not-written', sends: 4 },
    { what: 'a lock', error: apiError('UNABLE_TO_LOCK_ROW'), left: 'not-written', sends: 4 },
    {
      what: 'the day spent',
      error: apiError('REQUEST_LIMIT_EXCEEDED'),
      left: 'request-limit',
      sends: 4,
    },
  ];

  /** An org whose every REST call throws `error`, with what it was told of each call. */
  function throwingOrg(error: Error) {
    const sent: number[] = [];
    const told: string[] = [];
    const conn: SeedInsertConnection = {
      sobject: () => ({
        create: async (records) => {
          sent.push(records.length);
          throw error;
        },
      }),
      query: async () => ({ records: [] }),
      bulk2: {
        createJob: () => {
          throw new Error('a seed under the threshold opens no job');
        },
      },
    };
    const insert = seedInsert({
      conn,
      bulkThreshold: 200,
      bulkManager: new BulkApiManager(5),
      // Tried again as the panel tries a call, its waits made short.
      retry: new RetryableOperation({
        retryConfig: { maxRetries: 3, initialDelay: 1, maxDelay: 1, jitter: false },
      }),
      signal: new AbortController().signal,
      label: 'seed:execute op-1',
      log: () => {},
      onProgress: () => {},
      calls: {
        sending: (object, rows) => {
          told.push(`sending ${object} ${rows}`);
        },
        answered: (object, ids) => told.push(`answered ${object} ${ids.length}`),
      },
    });
    return { insert, sent, told };
  }

  it('sends once a call that broke where it may have written, whatever the retry; one the org refused whole may go again', async () => {
    for (const { what, error, left, sends } of THROWN) {
      const org = throwingOrg(error);

      const answer = await org.insert('org', 'Account', records(3), 200);

      expect(whatTheWriteLeft(error), what).toBe(left);
      expect(org.sent, what).toEqual(Array.from({ length: sends }, () => 3));
      expect(answer.successIds, what).toEqual([]);
      expect(answer.errors, what).toHaveLength(3);
    }
    // What may have written is never sent twice.
    expect(THROWN.filter(({ left, sends }) => left === 'may-have-written' && sends !== 1)).toEqual(
      [],
    );
  });

  it('leaves a call that may have written under way, its records saying the org may hold them; one refused whole is answered with nothing created', async () => {
    const cut = throwingOrg(fetchError('ECONNRESET'));
    const refused = throwingOrg(apiError('UNABLE_TO_LOCK_ROW'));

    const uncertain = await cut.insert('org', 'Account', records(3), 200);
    await refused.insert('org', 'Account', records(3), 200);

    expect(cut.told).toEqual(['sending Account 3']);
    expect(uncertain.errors).toEqual(
      Array.from(
        { length: 3 },
        () => `request to the org failed, reason: ECONNRESET — ${MAY_HAVE_BEEN_WRITTEN}`,
      ),
    );
    // Refused whole, it went four times, each said before it went.
    expect(refused.told).toEqual([
      'sending Account 3',
      'sending Account 3',
      'sending Account 3',
      'sending Account 3',
      'answered Account 0',
    ]);
  });

  it('says why the org refused a call whole in the words the author of its rule wrote', async () => {
    const message = RULE_WORDS_SAID;
    const refusal = Object.assign(new Error(message), { data: { errorCode: 'X', message } });

    const { errors } = await throwingOrg(refusal).insert('org', 'Account', records(1), 200);

    expect(errors).toEqual([RULE_WORDS]);
  });

  it('says a call again before each try after its wait: a run killed during a later try names the call as of that try', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'seed-insert-again-'));
    try {
      const runs = nodeSeedRunCreations(dir);
      const recorder = runs.recorder({ runId: 'op-again', targetOrgId: 'org-target' });
      let tries = 0;
      const insert = seedInsert({
        conn: {
          sobject: () => ({
            create: async () => {
              tries++;
              // The first try is refused whole for the day's requests; the
              // second goes out after the wait and never answers: the run
              // is killed during it.
              if (tries === 1) throw apiError('REQUEST_LIMIT_EXCEEDED');
              return new Promise<never>(() => {});
            },
          }),
          query: async () => ({ records: [] }),
          bulk2: {
            createJob: () => {
              throw new Error('a seed under the threshold opens no job');
            },
          },
        },
        bulkThreshold: 200,
        bulkManager: new BulkApiManager(5),
        retry: new RetryableOperation({
          retryConfig: { maxRetries: 1, initialDelay: 300, maxDelay: 300, jitter: false },
        }),
        signal: new AbortController().signal,
        label: 'seed:execute op-1',
        log: () => {},
        onProgress: () => {},
        calls: {
          sending: (object, rows) => recorder.sending(object, rows),
          answered: (object, ids) => recorder.answered(object, ids),
        },
      });

      void insert('org', 'Contact', records(3), 200);
      await vi.waitFor(() => expect(tries).toBe(2));

      // Read as `sandforge seed --remove` reads the run: the call under way
      // is dated when it last went, and so is the run's last write, where
      // the window its sweep looks through ends a minute later.
      const text = await vi.waitFor(() => {
        const read = readFileSync(join(dir, SEED_RUNS_DIR, 'op-again.ndjson'), 'utf8');
        expect(read.match(/"sending"/g)).toHaveLength(2);
        return read;
      });
      const sent = text
        .split('\n')
        .filter((line) => line.includes('"sending"'))
        .map((line) => (JSON.parse(line) as { sending: { at: string } }).sending.at);
      expect(Date.parse(sent[1]) - Date.parse(sent[0])).toBeGreaterThanOrEqual(250);
      const kept = await runs.get('op-again');
      expect(kept?.inFlight).toEqual({ objectApiName: 'Contact', rows: 3, at: sent[1] });
      expect(kept?.lastWriteAt).toBe(sent[1]);
      expect(kept?.firstWrittenAt).toBe(sent[0]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('names in the run’s file a call that may have written, as a run cut short after it, until a sweep settles it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'seed-insert-cut-'));
    try {
      const runs = nodeSeedRunCreations(dir);
      const recorder = runs.recorder({ runId: 'op-cut', targetOrgId: 'org-target' });
      let calls = 0;
      const insert = seedInsert({
        conn: {
          sobject: () => ({
            create: async (rows) => {
              calls++;
              // The first call goes; the second breaks once out.
              if (calls > 1) throw fetchError('ECONNRESET');
              return rows.map((_, i) => ({
                success: true,
                id: `001${String(i + 1).padStart(12, '0')}AAA`,
              }));
            },
          }),
          query: async () => ({ records: [] }),
          bulk2: {
            createJob: () => {
              throw new Error('a seed under the threshold opens no job');
            },
          },
        },
        bulkThreshold: 200,
        bulkManager: new BulkApiManager(5),
        retry: new RetryableOperation({ retryConfig: { maxRetries: 0 } }),
        signal: new AbortController().signal,
        label: 'seed:execute op-1',
        log: () => {},
        onProgress: () => {},
        calls: {
          sending: (object, rows) => recorder.sending(object, rows),
          answered: (object, ids) => recorder.answered(object, ids),
        },
      });

      await insert('org', 'Account', records(2), 200);
      await insert('org', 'Contact', records(7), 200);

      // Read as `sandforge seed --remove` reads the run, no end to it.
      await vi.waitFor(async () => {
        const kept = await runs.get('op-cut');
        expect(kept?.inFlight).toMatchObject({ objectApiName: 'Contact', rows: 7 });
        expect(kept?.created.map((object) => object.objectApiName)).toEqual(['Account']);
      });
      // A sweep that looked through its window settles it, as for a call a
      // killed run was making.
      const call = (await runs.get('op-cut'))!.inFlight!;
      await nodeSyncRunCreations(dir, SEED_RUNS_DIR).settleInFlight(
        'op-cut',
        call,
        'sweep-list',
        new Date().toISOString(),
      );
      expect((await runs.get('op-cut'))?.inFlight).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
