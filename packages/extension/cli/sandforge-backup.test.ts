import { describe, it, expect, vi, afterEach, onTestFinished } from 'vitest';
import {
  forgetRefusedSessions,
  noteRefusedSession,
} from '../src/core/connection/refusedSession.js';
import { keepStagingMark } from '../src/modules/checkpoint/stagingMarks.js';
import { sessionRenewedWords } from './sfFailure.js';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

/** What the org runs on the objects a test's restore writes: nothing, unless the test says. */
const orgRuns = vi.hoisted(() => ({
  objects: [] as unknown[],
  /** Whether the org stops taking the session as it is asked what it runs. */
  sessionEnds: false,
}));

/** What the org answers a call whose session it has ended. */
const SESSION_ENDED = 'INVALID_SESSION_ID: Session expired or invalid';

// What the org runs as a restore writes its records: nothing, as an org
// without flows or triggers on them answers, unless a test gives what it
// runs. The gate reads it before every write.
vi.mock('../src/modules/forge/TargetAutomationReader.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/modules/forge/TargetAutomationReader.js')>()),
  TargetAutomationReader: class {
    read(_orgId: string, objects: readonly string[]) {
      if (orgRuns.sessionEnds) {
        noteRefusedSession({ org: 'ORG', alias: 'ORG', renewal: sessionRenewedWords('ORG') });
      }
      return Promise.resolve({
        objectsRead: [...objects],
        objects: orgRuns.objects,
        unread: orgRuns.sessionEnds ? [{ part: 'flows', reason: SESSION_ENDED }] : [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 0,
      });
    }
  },
}));

// The org is reached through these three, and through nothing else: the
// session the sf CLI hands over, the query the extension types an org with,
// and the connection the handler opens.
vi.mock('./sfSession.js', () => ({ loadOrg: vi.fn() }));
vi.mock('../src/core/connection/AuthProvider.js', () => ({
  AuthProvider: class {
    validateConnection = validateConnection;
  },
}));
vi.mock('../src/core/connection/ConnectionHelper.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/core/connection/ConnectionHelper.js')>()),
  getJsforceConnection: vi.fn(),
}));

const validateConnection = vi.hoisted(() => vi.fn());

import { keepPageSyncRun } from '../src/test/pageSyncRun.js';
import { stoppedMasking } from '../src/test/openMasking.js';
import { loadOrg } from './sfSession.js';
import { getJsforceConnection } from '../src/core/connection/ConnectionHelper.js';
import { main, parseArgs, snapshotListing, snapshotTaken } from './sandforge-backup.js';
import { fileConfigStore } from './fileConfigStore.js';
import { countsLine } from './sandforge-audit.js';
import { commandOf, typedWord } from './invocation.js';
import { auditTrailFolderOf, diskAuditTrail } from '../src/modules/audit/diskAuditTrail.js';
import { BackupSetStore } from '../src/modules/dataops/slices/backupSet.js';
import { openMasking } from '../src/test/openMasking.js';

/** One day, in milliseconds. */
const DAY = 24 * 60 * 60_000;

/** A command line, as `process.argv` hands it over. */
function argv(...args: string[]): string[] {
  return ['node', 'sandforge-backup.ts', ...args];
}

afterEach(() => {
  vi.restoreAllMocks();
  orgRuns.sessionEnds = false;
  process.exitCode = undefined;
});

/** Run a parse that is meant to be refused, and report the exit. */
function refuse(...args: string[]): { code: number | undefined; message: string } {
  let code: number | undefined;
  let message = '';
  vi.spyOn(process, 'exit').mockImplementation(((c?: number) => {
    code = c;
    throw new Error('exit');
  }) as never);
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
    message += chunk;
    return true;
  }) as never);
  try {
    parseArgs(argv(...args));
  } catch {
    // `process.exit` is stubbed to throw so the parse stops where it would.
  }
  return { code, message };
}

describe('parseArgs', () => {
  it('reads the objects to snapshot', () => {
    const args = parseArgs(argv('--org', 'TGT', '--object', 'Account', '--object', 'Contact'));
    expect(args.org).toBe('TGT');
    expect(args.objects).toEqual(['Account', 'Contact']);
  });

  it('reads a listing', () => {
    expect(parseArgs(argv('--org', 'T', '--list')).list).toBe(true);
  });

  it('reads a restore', () => {
    expect(parseArgs(argv('--org', 'T', '--restore', 'op-1')).restoreId).toBe('op-1');
  });

  it('refuses a second org, or a second backup to put back, where it wrote to the first alone', () => {
    const orgs = refuse('--org', 'UAT', '--org', 'DEV', '--restore', 'op-1');
    expect(orgs.code).toBe(2);
    expect(orgs.message).toContain('--org is given twice, with two values');
    expect(refuse('--org', 'T', '--restore', 'op-1', '--restore', 'op-2').message).toContain(
      '--restore is given twice, with two values',
    );
  });

  it('refuses a line with nothing to do', () => {
    expect(refuse('--org', 'T').code).toBe(2);
  });

  it('refuses two things to do at once', () => {
    // Three answers to "what should this run do" is two too many.
    const { code, message } = refuse('--org', 'T', '--list', '--object', 'Account');
    expect(code).toBe(2);
    expect(message).toContain('one of');
  });

  it('refuses an object name that is not one', () => {
    expect(refuse('--org', 'T', '--object', 'Account; DROP').code).toBe(2);
  });

  it('refuses a line with no org', () => {
    expect(refuse('--object', 'Account').code).toBe(2);
    expect(refuse('--restore', 'op-1').code).toBe(2);
  });

  it("reads a listing without an org, of every org's snapshots, and one of the org named", () => {
    // It asked for an org, then listed every org's snapshots all the same.
    const every = parseArgs(argv('--list'));
    expect(every.list).toBe(true);
    expect(every.org).toBeUndefined();
    expect(parseArgs(argv('--org', 'T', '--list'))).toMatchObject({ list: true, org: 'T' });
  });

  it('reads the cap of records per object a snapshot reads, and leaves it to the default otherwise', () => {
    expect(
      parseArgs(argv('--org', 'T', '--object', 'Contact', '--max-records', '700')).maxRecords,
    ).toBe(700);
    expect(parseArgs(argv('--org', 'T', '--object', 'Contact')).maxRecords).toBeUndefined();
  });

  it('refuses a cap that is not a number of records', () => {
    const { code, message } = refuse('--org', 'T', '--object', 'Contact', '--max-records', 'all');
    expect(code).toBe(2);
    expect(message).toContain('Not a number of records');
  });

  it('does not write without being told to, unless --yes says so', () => {
    expect(parseArgs(argv('--org', 'T', '--restore', 'op-1')).yes).toBe(false);
    expect(parseArgs(argv('--org', 'T', '--restore', 'op-1', '--yes')).yes).toBe(true);
  });

  it('writes only what differs unless --rewrite-all asks for every row', () => {
    expect(parseArgs(argv('--org', 'T', '--restore', 'op-1')).rewriteAll).toBe(false);
    expect(parseArgs(argv('--org', 'T', '--restore', 'op-1', '--rewrite-all')).rewriteAll).toBe(
      true,
    );
  });

  it('refuses --rewrite-all without a restore', () => {
    const { code, message } = refuse('--org', 'T', '--object', 'Contact', '--rewrite-all');
    expect(code).toBe(2);
    expect(message).toContain('--rewrite-all goes with --restore');
  });

  it('puts back the records changed since a Sync run only when --include-changed says so, with a restore', () => {
    expect(parseArgs(argv('--org', 'T', '--restore', 'op-1')).includeChanged).toBe(false);
    expect(
      parseArgs(argv('--org', 'T', '--restore', 'op-1', '--include-changed')).includeChanged,
    ).toBe(true);
    const { code, message } = refuse('--org', 'T', '--object', 'Contact', '--include-changed');
    expect(code).toBe(2);
    expect(message).toContain('--include-changed goes with --restore');
  });

  it('reads the retention in days, 0 keeping every snapshot, and refuses one that is not a number', () => {
    expect(parseArgs(argv('--org', 'T', '--list')).maxAgeDays).toBeUndefined();
    expect(parseArgs(argv('--org', 'T', '--list', '--max-age-days', '0')).maxAgeDays).toBe(0);
    expect(parseArgs(argv('--org', 'T', '--list', '--max-age-days', '90')).maxAgeDays).toBe(90);
    const { code, message } = refuse('--org', 'T', '--list', '--max-age-days', '30d');
    expect(code).toBe(2);
    expect(message).toContain('Not a number of days: "30d"');
  });
});

/** `count` contacts with a title each. */
function contactsOf(count: number): Array<Record<string, unknown>> {
  return Array.from({ length: count }, (_, i) => ({
    Id: `003${String(i + 1).padStart(12, '0')}`,
    LastName: `Contact${i + 1}`,
    Title: 'Original',
  }));
}

/**
 * An org of contacts, read and written the way Salesforce does: every field a
 * statement names, the rows of `bin` in its recycle bin until they are brought
 * back, an upsert on Id that changes the rows.
 */
function orgOf(
  rows: Array<Record<string, unknown>>,
  organization: { id: string; viewAllData?: boolean } = { id: '00D000000000001AAA' },
  bin: Array<Record<string, unknown>> = [],
) {
  const query = vi.fn(async (soql: string) => {
    if (soql === 'SELECT Id FROM Organization') {
      return { records: [{ Id: organization.id }], done: true, totalSize: 1 };
    }
    // Its user holds View All Data unless told, as UserPermissionAccess answers it.
    if (soql === 'SELECT PermissionsViewAllData FROM UserPermissionAccess') {
      const held = organization.viewAllData ?? true;
      return { records: [{ PermissionsViewAllData: held }], done: true, totalSize: 1 };
    }
    if (soql.includes('IsDeleted = true')) {
      const records = bin.map((r) => ({ Id: r.Id }));
      return { records, done: true, totalSize: records.length };
    }
    if (soql.startsWith('SELECT COUNT() '))
      return { records: [], done: true, totalSize: rows.length };
    const fields = /^SELECT (.+?) FROM /.exec(soql)?.[1].split(', ') ?? [];
    const records = rows.map((r) => Object.fromEntries(fields.map((f) => [f, r[f]])));
    return { records, done: true, totalSize: records.length };
  });
  const upsert = vi.fn(async (batch: Array<Record<string, unknown>>) =>
    batch.map((sent) => {
      Object.assign(rows.find((r) => r.Id === sent.Id) ?? {}, sent);
      return { success: true, id: sent.Id };
    }),
  );
  const describe = {
    name: 'Contact',
    label: 'Contact',
    createable: true,
    updateable: true,
    deletable: true,
    queryable: true,
    fields: ['Id', 'LastName', 'Title'].map((name) => ({
      name,
      label: name,
      type: name === 'Id' ? 'id' : 'string',
      createable: name !== 'Id',
      updateable: name !== 'Id',
      permissionable: name !== 'Id',
    })),
    recordTypeInfos: [],
    childRelationships: [],
  };
  vi.mocked(getJsforceConnection).mockResolvedValue({
    query,
    queryMore: vi.fn(),
    describe: vi.fn().mockResolvedValue(describe),
    sobject: vi.fn(() => ({ upsert, describe: vi.fn().mockResolvedValue(describe) })),
    soap: {
      undelete: vi.fn(async (ids: string[]) => {
        for (const id of ids) {
          const at = bin.findIndex((r) => r.Id === id);
          rows.push(...bin.splice(at, 1));
        }
        return ids.map((id) => ({ id, success: true }));
      }),
    },
  } as never);
  return { upsert };
}

/** What the org says it is, as the extension's typing query reads it. */
function orgIs(edition: string, sandbox = false): void {
  validateConnection.mockResolvedValue({
    userId: '005000000000001AAA',
    username: 'user@example.com',
    displayName: 'User',
    orgId: '00D000000000001AAA',
    orgName: 'Example',
    orgType: edition,
    isSandbox: sandbox,
  });
}

describe('against an org', () => {
  /** Run the command with `--json`: the messages it printed, and the exit code it ended on. */
  async function run(
    store: string,
    ...args: string[]
  ): Promise<{
    code: number | undefined;
    posted: Array<Record<string, unknown>>;
    refused?: { code: string; message: string };
    alsoRefused?: Array<{ code: string }>;
  }> {
    let out = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      out += String(chunk);
      return true;
    });
    process.exitCode = undefined;
    await main(argv(...args, '--store', store, '--json'));
    const code = typeof process.exitCode === 'number' ? process.exitCode : undefined;
    vi.mocked(process.stdout.write).mockRestore();
    return { code, ...(JSON.parse(out) as { posted: Array<Record<string, unknown>> }) };
  }

  /** The snapshot a backup run answered with. */
  const snapshotOf = (posted: Array<Record<string, unknown>>): string =>
    String(
      (posted.find((m) => m.type === 'dataops:backup:response')?.payload as { operationId: string })
        .operationId,
    );

  async function inStore(test: (store: string) => Promise<void>): Promise<void> {
    const store = mkdtempSync(join(tmpdir(), 'sandforge-backup-test-'));
    vi.mocked(loadOrg).mockResolvedValue({
      alias: 'ORG',
      username: 'user@example.com',
      instanceUrl: 'https://org.example.com',
      accessToken: 'token',
    });
    try {
      await test(store);
    } finally {
      rmSync(store, { recursive: true, force: true });
    }
  }

  it('restores a snapshot into a Developer Edition org, typed as the extension types it', async () => {
    // Handed no type nor edition, the guard took the scratch org of a real
    // restore for a production one: GUARD_DECLINED, nothing written, exit 0.
    await inStore(async (store) => {
      orgIs('Developer Edition');
      const rows = contactsOf(3);
      const { upsert } = orgOf(rows);
      const backup = await run(store, '--org', 'ORG', '--object', 'Contact');
      expect(backup.code).toBeUndefined();

      rows[0].Title = 'Changed after the backup';
      const restore = await run(
        store,
        '--org',
        'ORG',
        '--restore',
        snapshotOf(backup.posted),
        '--yes',
      );

      expect(restore.code).toBeUndefined();
      expect(upsert).toHaveBeenCalledTimes(1);
      expect(rows.map((r) => r.Title)).toEqual(['Original', 'Original', 'Original']);
      expect(restore.posted.some((m) => m.type === 'dataops:rollback:response')).toBe(true);
    });
  });

  it('tells a masking left open in another folder of the values a restore gives back once --masking-store names it', async () => {
    await inStore(async (store) => {
      orgIs('Developer Edition');
      const rows = contactsOf(2);
      orgOf(rows);
      const backup = await run(store, '--org', 'ORG', '--object', 'Contact');
      rows[1].Title = 'Changed after the backup';
      const folder = join(store, 'other');
      mkdirSync(folder);
      const { listed } = openMasking(fileConfigStore(join(folder, 'snapshots.json')), folder, {
        orgId: 'ORG',
        objectApiName: 'Contact',
        field: 'Title',
        lastId: '003zzzzzzzzzzzz',
        lastActivityAt: new Date(Date.now() + 60_000).toISOString(),
      });
      const line = ['--org', 'ORG', '--restore', snapshotOf(backup.posted), '--yes'];

      const restore = await run(store, ...line, '--masking-store', folder);

      expect(await listed()).toEqual([rows[1].Id]);
      expect(restore).toMatchObject({ maskingStores: [store, folder] });
      expect(await run(store, ...line)).toMatchObject({ maskingStores: [store] });
    });
  });

  it('restores a snapshot into a sandbox', async () => {
    await inStore(async (store) => {
      orgIs('Unlimited Edition', true);
      const rows = contactsOf(2);
      const { upsert } = orgOf(rows);
      const backup = await run(store, '--org', 'ORG', '--object', 'Contact');
      rows[1].Title = 'Changed after the backup';
      const restore = await run(
        store,
        '--org',
        'ORG',
        '--restore',
        snapshotOf(backup.posted),
        '--yes',
      );

      expect(restore.code).toBeUndefined();
      expect(upsert).toHaveBeenCalledTimes(1);
    });
  });

  it('refuses a restore whose update flow fires as it writes the values back, without --accept-automation', async () => {
    await inStore(async (store) => {
      orgIs('Developer Edition');
      const rows = contactsOf(2);
      const { upsert } = orgOf(rows);
      const backup = await run(store, '--org', 'ORG', '--object', 'Contact');
      rows[1].Title = 'Changed after the backup';
      orgRuns.objects = [
        {
          objectApiName: 'Contact',
          flows: [
            {
              apiName: 'Notify_Owner',
              label: 'Notify Owner',
              timing: 'afterSave',
              startsOn: 'update',
              condition: 'read',
              permissions: [],
            },
          ],
          triggers: [],
        },
      ];
      try {
        const id = snapshotOf(backup.posted);
        const refused = await run(store, '--org', 'ORG', '--restore', id, '--yes');

        expect(refused.code).toBe(1);
        expect(upsert).not.toHaveBeenCalled();
        expect(
          (
            refused.posted.find((m) => m.type === 'dataops:automation:response')?.payload as {
              refusals: Array<{ code: string }>;
            }
          ).refusals.map((r) => r.code),
        ).toEqual(['AUTOMATION_NOT_ACCEPTED']);
        expect(refused.refused?.code).toBe('AUTOMATION_NOT_ACCEPTED');
        expect(refused).not.toHaveProperty('alsoRefused');

        const accepted = await run(
          store,
          '--org',
          'ORG',
          '--restore',
          id,
          '--yes',
          '--accept-automation',
        );
        expect(accepted.code).toBeUndefined();
        expect(upsert).toHaveBeenCalledTimes(1);
      } finally {
        orgRuns.objects = [];
      }
    });
  });

  it('refuses to write back more than 10,000 records into a sandbox marked Staging without --accept-staging, as the panel asks', async () => {
    await inStore(async (store) => {
      orgIs('Unlimited Edition', true);
      const rows = contactsOf(10_001);
      const { upsert } = orgOf(rows);
      const backup = await run(
        store,
        ...['--org', 'ORG', '--object', 'Contact', '--max-records', '20000'],
      );
      rows[0].Title = 'Changed after the backup';
      const restore = ['--org', 'ORG', '--restore', snapshotOf(backup.posted), '--yes'];
      await keepStagingMark('00D000000000001AAA', true);
      try {
        const refused = await run(store, ...restore);
        expect(refused.code).toBe(1);
        expect(refused.refused).toEqual({
          code: 'STAGING_UNCONFIRMED',
          message:
            'ORG is a sandbox marked Staging, which may hold real data. SandForge asks before a ' +
            'restore writes over more than 10,000 records there. Restore refused; give ' +
            '--accept-staging to put them back all the same. No record was written.',
        });
        expect(upsert).not.toHaveBeenCalled();

        expect((await run(store, ...restore, '--accept-staging')).code).toBeUndefined();
        expect(upsert).toHaveBeenCalledTimes(1);
      } finally {
        await keepStagingMark('00D000000000001AAA', false);
      }
    });
  });

  it.each([
    { read: 'names it before what the org could not be asked about', answered: true },
    { read: 'names it when the org did not answer at all', answered: false },
  ])('of a restore whose session ends before it writes, $read', async ({ answered }) => {
    await inStore(async (store) => {
      onTestFinished(forgetRefusedSessions);
      orgIs('Developer Edition');
      const rows = contactsOf(2);
      const { upsert } = orgOf(rows);
      const backup = await run(store, '--org', 'ORG', '--object', 'Contact');
      const id = snapshotOf(backup.posted);
      rows[1].Title = 'Changed after the backup';
      if (answered) {
        orgRuns.sessionEnds = true;
      } else {
        vi.mocked(getJsforceConnection).mockImplementationOnce(() => {
          noteRefusedSession({ org: 'ORG', alias: 'ORG', renewal: sessionRenewedWords('ORG') });
          return Promise.reject(new Error(SESSION_ENDED));
        });
      }

      const refused = await run(store, '--org', 'ORG', '--restore', id, '--yes');

      expect(refused.code).toBe(1);
      expect(upsert).not.toHaveBeenCalled();
      expect(refused.refused?.code).toBe('SESSION_REFUSED');
      expect(refused.refused?.message).toContain('sf org login web --alias ORG');
      expect(refused.alsoRefused?.map(({ code }) => code)).toEqual(
        answered ? ['AUTOMATION_NOT_ACCEPTED', 'EMAILS_NOT_ACCEPTED'] : undefined,
      );
      expect(refused.posted.length).toBeGreaterThan(0);
    });
  });

  it('refuses to restore a snapshot whose records are gone, before the org is reached, and the line it names takes it off the list', async () => {
    // It asked its question, read the org, wrote nothing and ended on "completed", exit 3.
    await inStore(async (store) => {
      orgIs('Developer Edition');
      const { upsert } = orgOf(contactsOf(2));
      const backup = await run(store, '--org', 'ORG', '--object', 'Contact');
      const id = snapshotOf(backup.posted);
      rmSync(join(store, 'backups', `${id}__Contact.ndjson`));
      vi.mocked(loadOrg).mockClear();
      let said = '';
      const stderr = vi
        .spyOn(process.stderr, 'write')
        .mockImplementation((chunk: string | Uint8Array) => {
          said += String(chunk);
          return true;
        });

      const refused = await run(store, '--org', 'ORG', '--restore', id, '--yes');

      stderr.mockRestore();
      const line = `${commandOf('backup')} --delete ${id} --store ${typedWord(store)}`;
      expect(refused.code).toBe(1);
      expect(said).toContain('refused (BACKUP_RECORDS_GONE)');
      expect(refused.refused?.code).toBe('BACKUP_RECORDS_GONE');
      expect(said).toContain(`${line} takes it off the list`);
      expect(loadOrg).not.toHaveBeenCalled();
      expect(upsert).not.toHaveBeenCalled();

      expect((await run(store, '--delete', id)).code).toBeUndefined();
      const list = fileConfigStore(join(store, 'snapshots.json'));
      expect(list.get(`backup:${id}`)).toBeUndefined();
    });
  });

  it('refuses to delete the snapshot a masking that stopped reads to go on, with the line that carries it on, until it is accepted', async () => {
    await inStore(async (store) => {
      const file = join(store, 'snapshots.json');
      const takenAt = new Date(Date.now() - 40 * DAY).toISOString();
      const kept = fileConfigStore(file);
      const id = stoppedMasking(kept, { orgId: 'ORG', id: 'mask-1', takenAt });
      // The retention has been in force here for a year: it leaves this one, and says so.
      kept.set('backupRetention:since', new Date(Date.now() - 365 * DAY).toISOString());
      let said = '';
      const stderr = vi
        .spyOn(process.stderr, 'write')
        .mockImplementation((chunk: string | Uint8Array) => {
          said += String(chunk);
          return true;
        });

      const refused = await run(store, '--delete', id);

      expect(refused.code).toBe(1);
      expect(refused.posted).toMatchObject([
        { type: 'dataops:error', payload: { code: 'BACKUP_AWAITED' } },
      ]);
      expect(said).toContain(
        `snapshot ${id}, taken ${takenAt}, is past the retention of 30 day(s)`,
      );
      const carriedOn =
        `${commandOf('dataops')} anonymize --org ORG --template tpl-gdpr-standard ` +
        `--object Contact --store ${typedWord(store)} --resume`;
      // Once for the retention, once for the refusal.
      expect(said.split(carriedOn)).toHaveLength(3);
      expect(said).toContain('delete all the same with --accept-waiting-masking');
      expect(said).not.toContain(`deleted ${id}`);
      expect(fileConfigStore(file).get(`backup:${id}`)).toBeDefined();

      const accepted = await run(store, '--delete', id, '--accept-waiting-masking');

      stderr.mockRestore();
      expect(accepted.code).toBeUndefined();
      expect(fileConfigStore(file).get(`backup:${id}`)).toBeUndefined();
      expect(loadOrg).not.toHaveBeenCalled();
    });
  });

  it('writes back only the rows changed since the snapshot, and says how many it found unchanged', async () => {
    await inStore(async (store) => {
      orgIs('Developer Edition');
      const rows = contactsOf(5);
      const { upsert } = orgOf(rows);
      const backup = await run(store, '--org', 'ORG', '--object', 'Contact');
      rows[1].Title = 'Changed after the backup';
      rows[3].Title = 'Changed after the backup';

      const restore = await run(
        store,
        '--org',
        'ORG',
        '--restore',
        snapshotOf(backup.posted),
        '--yes',
      );

      expect(upsert).toHaveBeenCalledTimes(1);
      expect(upsert.mock.calls[0][0].map((row: Record<string, unknown>) => row.Id)).toEqual([
        rows[1].Id,
        rows[3].Id,
      ]);
      expect(rows.map((r) => r.Title)).toEqual(Array(5).fill('Original'));
      expect(
        restore.posted.find((m) => m.type === 'dataops:rollback:response')?.payload,
      ).toMatchObject({
        status: 'success',
        totalRestored: 2,
        totalUnchanged: 3,
        message:
          "Rollback completed: 2 records restored; 3 already held the backup's values and were " +
          'not written',
      });
    });
  });

  it('counts the records it brings back from the recycle bin, when that is all there was to restore', async () => {
    // Eight hundred contacts deleted, and a restore that brought every one
    // back: it said "0 records restored", and `sandforge audit` nothing at all.
    await inStore(async (store) => {
      orgIs('Developer Edition');
      const rows = contactsOf(5);
      const bin: Array<Record<string, unknown>> = [];
      const { upsert } = orgOf(rows, { id: '00D000000000001AAA' }, bin);
      const backup = await run(store, '--org', 'ORG', '--object', 'Contact');
      bin.push(...rows.splice(0, 4));

      const restore = await run(
        store,
        ...['--org', 'ORG', '--restore', snapshotOf(backup.posted), '--yes'],
      );

      expect(restore.code).toBeUndefined();
      expect(rows).toHaveLength(5);
      expect(upsert).not.toHaveBeenCalled();
      expect(
        restore.posted.find((m) => m.type === 'dataops:rollback:response')?.payload,
      ).toMatchObject({
        status: 'success',
        totalRestored: 0,
        totalBroughtBack: 4,
        totalUnchanged: 5,
        message:
          'Rollback completed: 4 records brought back from the recycle bin; 5 already held the ' +
          "backup's values and were not written, 4 of them brought back",
      });
      // `sandforge audit` lists the restores of this file's other tests with it.
      const trail = diskAuditTrail(auditTrailFolderOf(), () => undefined).read();
      expect(trail.filter((e) => e.action === 'backup_restore').map(countsLine)).toContain(
        '4 brought back from the recycle bin, 1 object(s)',
      );
    });
  });

  it('writes every row back with --rewrite-all, the unchanged ones too', async () => {
    await inStore(async (store) => {
      orgIs('Developer Edition');
      const rows = contactsOf(3);
      const { upsert } = orgOf(rows);
      const backup = await run(store, '--org', 'ORG', '--object', 'Contact');

      const restore = await run(
        store,
        '--org',
        'ORG',
        '--restore',
        snapshotOf(backup.posted),
        '--rewrite-all',
        '--yes',
      );

      expect(upsert).toHaveBeenCalledTimes(1);
      expect(upsert.mock.calls[0][0]).toHaveLength(3);
      expect(
        restore.posted.find((m) => m.type === 'dataops:rollback:response')?.payload,
      ).toMatchObject({
        totalRestored: 3,
        totalUnchanged: 0,
        rewriteAll: true,
        message: 'Rollback completed: 3 records restored',
      });
    });
  });

  it('says on stderr each snapshot its retention removes, the one of a Sync run named, and keeps them with --max-age-days 0', async () => {
    await inStore(async (store) => {
      orgIs('Developer Edition');
      orgOf(contactsOf(1));
      const kept = fileConfigStore(join(store, 'snapshots.json'));
      // The retention has been in force here for a year; the run's snapshot is forty days old.
      kept.set('backupRetention:since', new Date(Date.now() - 365 * DAY).toISOString());
      const taken = new Date(Date.now() - 40 * DAY).toISOString();
      kept.set(
        'backup:sync-before-run-7',
        {
          operationId: 'sync-before-run-7',
          orgId: 'ORG',
          objects: [{ objectApiName: 'Account', recordCount: 1, truncated: false }],
          totalRecords: 1,
          timestamp: taken,
          origin: 'sync',
          runId: 'run-7',
        },
        'backups',
      );
      let err = '';
      vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
        err += String(chunk);
        return true;
      });

      await run(store, '--org', 'ORG', '--object', 'Contact', '--max-age-days', '0');
      expect(err).not.toContain('removed snapshot');
      expect(
        fileConfigStore(join(store, 'snapshots.json')).get('backup:sync-before-run-7'),
      ).toBeDefined();

      await run(store, '--org', 'ORG', '--object', 'Contact');
      expect(err).toContain(
        `deleted snapshot sync-before-run-7, taken ${taken}: past the retention of 30 day(s) ` +
          '(--max-age-days, 0 keeps them all). It held what the Sync run run-7 wrote over: the ' +
          'removal of that run with sandforge sync --remove no longer puts those values back',
      );
      expect(
        fileConfigStore(join(store, 'snapshots.json')).get('backup:sync-before-run-7'),
      ).toBeUndefined();
    });
  });

  it('reads the Sync run a snapshot is of beside the store it is given, not in its own folder alone', async () => {
    await inStore(async (home) => {
      const store = join(home, 'backups');
      orgIs('Developer Edition');
      const rows = contactsOf(1);
      orgOf(rows);
      const backup = await run(store, '--org', 'ORG', '--object', 'Contact');
      const id = snapshotOf(backup.posted);
      const listed = fileConfigStore(join(store, 'snapshots.json'));
      const meta = listed.get<Record<string, unknown>>(`backup:${id}`);
      listed.set(`backup:${id}`, { ...meta, origin: 'sync', runId: 'run-1' }, 'backups');
      const restored = async (): Promise<string> => {
        const { posted } = await run(store, '--org', 'ORG', '--restore', id, '--yes');
        const answer = posted.find((m) => m.type === 'dataops:rollback:response');
        return String((answer?.payload as { message?: unknown } | undefined)?.message);
      };
      // Not kept anywhere, when it last wrote is unknown.
      expect(await restored()).toContain('the run is no longer kept here');

      await keepPageSyncRun(home, {
        runId: 'run-1',
        sourceOrgId: '00D000000000009AAA',
        targetOrgId: '00D000000000001AAA',
        before: { Contact: [{ Id: rows[0].Id }] },
      });
      const said = await restored();
      expect(said).toContain('Rollback');
      expect(said).not.toContain('no longer kept');
    });
  });

  it('hands --include-changed to the restore, which says it put back the changed records too', async () => {
    await inStore(async (store) => {
      orgIs('Developer Edition');
      const rows = contactsOf(2);
      orgOf(rows);
      const backup = await run(store, '--org', 'ORG', '--object', 'Contact');
      rows[0].Title = 'Changed after the backup';

      const restore = await run(
        store,
        '--org',
        'ORG',
        '--restore',
        snapshotOf(backup.posted),
        '--include-changed',
        '--yes',
      );

      expect(
        restore.posted.find((m) => m.type === 'dataops:rollback:response')?.payload,
      ).toMatchObject({ includeChanged: true, totalRestored: 1 });
    });
  });

  it('says that --yes counts as no for a restore into the org a refresh put behind the alias, and to run it in a terminal', async () => {
    await inStore(async (store) => {
      orgIs('Developer Edition', true);
      const rows = contactsOf(2);
      const organization = { id: '00D000000000001AAA' };
      const { upsert } = orgOf(rows, organization);
      const backup = await run(store, '--org', 'ORG', '--object', 'Contact');
      // Refreshed since: the alias reaches another org.
      organization.id = '00D000000000009AAA';
      let said = '';
      vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
        said += String(chunk);
        return true;
      });

      const restore = await run(
        store,
        '--org',
        'ORG',
        '--restore',
        snapshotOf(backup.posted),
        '--yes',
      );

      expect(restore.code).toBe(1);
      expect(upsert).not.toHaveBeenCalled();
      expect(said).toContain(
        'answers as org 00D000000000009AAA now: a sandbox refreshed since, or another org. ' +
          "--yes does not answer whether to write the snapshot's values into the org it is now, " +
          'and counts as no: nothing is written. Run the restore again without --yes, in a ' +
          'terminal, to answer it.',
      );
    });
  });

  it('refuses a restore into a production org, writes nothing and exits 1', async () => {
    await inStore(async (store) => {
      orgIs('Enterprise Edition');
      const rows = contactsOf(2);
      const { upsert } = orgOf(rows);
      const backup = await run(store, '--org', 'ORG', '--object', 'Contact');
      const restore = await run(
        store,
        '--org',
        'ORG',
        '--restore',
        snapshotOf(backup.posted),
        '--yes',
      );

      expect(restore.code).toBe(1);
      expect(upsert).not.toHaveBeenCalled();
      expect(restore.posted.find((m) => m.type === 'dataops:error')?.payload).toMatchObject({
        code: 'GUARD_DECLINED',
      });
    });
  });

  it('stops a restore asked without --yes and with no terminal to answer: exit 2, nothing written', async () => {
    // Its question waited for a terminal a CI step does not have: the job
    // hung until its timeout, or exited 0 having written nothing.
    await inStore(async (store) => {
      orgIs('Developer Edition');
      const rows = contactsOf(2);
      const { upsert } = orgOf(rows);
      const backup = await run(store, '--org', 'ORG', '--object', 'Contact');
      let stderr = '';
      vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
        stderr += chunk;
        return true;
      }) as never);
      vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`exit ${code}`);
      }) as never);
      const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

      await expect(
        main(argv('--org', 'ORG', '--restore', snapshotOf(backup.posted), '--store', store)),
      ).rejects.toThrow('exit 2');

      expect(upsert).not.toHaveBeenCalled();
      expect(stderr).toContain('no terminal to answer: give --yes');
      // The question goes to stderr, never ahead of what stdout carries.
      expect(stdout.mock.calls.join('')).not.toContain('Upsert snapshot');
    });
  });

  it('names where a snapshot it does not find may be: --list of this store, or another --store', async () => {
    await inStore(async (store) => {
      orgIs('Developer Edition');
      const { upsert } = orgOf(contactsOf(2));
      // A folder with a space in its name: the line printed is typed as it reads.
      const spaced = join(store, 'kept snapshots');
      let stderr = '';
      vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
        stderr += chunk;
        return true;
      }) as never);
      vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`exit ${code}`);
      }) as never);
      vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

      await expect(
        main(argv('--org', 'ORG', '--restore', 'op-404', '--store', spaced, '--yes')),
      ).rejects.toThrow('exit 1');

      expect(upsert).not.toHaveBeenCalled();
      expect(stderr).toBe(
        `No snapshot "op-404" in ${spaced}. "pnpm exec tsx packages/extension/cli/` +
          `sandforge-backup.ts --list --org ORG --store ${typedWord(spaced)}" names those it ` +
          'keeps; a snapshot taken with another --store, or with SANDFORGE_JOURNAL_DIR set ' +
          'otherwise, is restored with that --store. Nothing was written.\n',
      );
    });
  });

  it('names the --list of its store, typed as it reads, for an id it has nothing of to delete', async () => {
    await inStore(async (store) => {
      const spaced = join(store, 'kept snapshots');
      let stderr = '';
      vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
        stderr += chunk;
        return true;
      }) as never);
      vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

      await main(argv('--org', 'ORG', '--delete', 'op-404', '--store', spaced));

      expect(process.exitCode).toBe(1);
      process.exitCode = undefined;
      expect(stderr).toContain(
        `No snapshot or set op-404 of ORG in ${spaced}: nothing deleted for it. ` +
          '"pnpm exec tsx packages/extension/cli/sandforge-backup.ts --list --org ORG ' +
          `--store ${typedWord(spaced)}" names those it keeps.\n`,
      );
    });
  });

  it('lists the snapshots as JSON with --json, where it printed nothing', async () => {
    await inStore(async (store) => {
      orgIs('Developer Edition');
      orgOf(contactsOf(2));
      const backup = await run(store, '--org', 'ORG', '--object', 'Contact');
      let out = '';
      vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
        out += String(chunk);
        return true;
      });
      vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

      await main(argv('--org', 'ORG', '--list', '--store', store, '--json'));

      expect(JSON.parse(out)).toMatchObject({
        tool: 'sandforge-backup',
        snapshots: [
          {
            operationId: snapshotOf(backup.posted),
            totalRecords: 2,
            objects: [{ objectApiName: 'Contact', recordCount: 2 }],
          },
        ],
      });
    });
  });

  it('lists a snapshot taken as a user without View All Data, and a set of slices kept so, as holding what that user could see, in words and in --json', async () => {
    await inStore(async (store) => {
      orgIs('Developer Edition');
      orgOf(contactsOf(2), { id: '00D000000000001AAA', viewAllData: false });
      const backup = await run(store, '--org', 'ORG', '--object', 'Contact');
      const taken = snapshotOf(backup.posted);
      expect(
        backup.posted.find((m) => m.type === 'dataops:backup:response')?.payload,
      ).toMatchObject({ readAs: { viewAllData: false } });
      new BackupSetStore(fileConfigStore(join(store, 'snapshots.json'))).save({
        setId: 'set-1',
        kind: 'backup',
        orgId: 'ORG',
        size: 100,
        state: 'done',
        startedAt: '2026-10-22T08:00:00.000Z',
        lastActivityAt: '2026-10-22T08:00:00.000Z',
        requestsSpent: 3,
        readAs: { unread: 'REQUEST_LIMIT_EXCEEDED' },
        objects: [{ objectApiName: 'Contact', done: true, slices: [] }],
      });
      vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      const listed = async (...args: string[]): Promise<string> => {
        let out = '';
        const stdout = vi
          .spyOn(process.stdout, 'write')
          .mockImplementation((chunk: string | Uint8Array) => {
            out += String(chunk);
            return true;
          });
        await main(argv('--org', 'ORG', '--list', '--store', store, ...args));
        stdout.mockRestore();
        return out;
      };

      const words = (await listed()).split('\n');
      expect(words.find((line) => line.startsWith(taken))).toMatch(
        /\s{2}read as a user without View All Data: it holds what that user could see$/,
      );
      expect(words.find((line) => line.trim().startsWith('set-1'))).toMatch(
        /\s{2}permissions not read \(REQUEST_LIMIT_EXCEEDED\): it holds what the user it was read as could see$/,
      );
      expect(JSON.parse(await listed('--json'))).toMatchObject({
        snapshots: [{ operationId: taken, readAs: { viewAllData: false } }],
        sets: [{ setId: 'set-1', readAs: { unread: 'REQUEST_LIMIT_EXCEEDED' } }],
      });
    });
  });

  it('says of a snapshot, and of a slice of a set, that its records are no longer on this machine, in words and in --json', async () => {
    await inStore(async (store) => {
      orgIs('Developer Edition');
      orgOf(contactsOf(2));
      const whole = snapshotOf((await run(store, '--org', 'ORG', '--object', 'Contact')).posted);
      const lost = snapshotOf((await run(store, '--org', 'ORG', '--object', 'Contact')).posted);
      rmSync(join(store, 'backups', `${lost}__Contact.ndjson`));
      const list = fileConfigStore(join(store, 'snapshots.json'));
      list.set(
        'backup:set-1-s0002',
        {
          operationId: 'set-1-s0002',
          orgId: 'ORG',
          origin: 'slice',
          objects: [{ objectApiName: 'Contact', recordCount: 5 }],
        },
        'backups',
      );
      new BackupSetStore(list).save({
        setId: 'set-1',
        kind: 'backup',
        orgId: 'ORG',
        size: 100,
        state: 'done',
        startedAt: '2026-10-22T08:00:00.000Z',
        lastActivityAt: '2026-10-22T08:00:00.000Z',
        requestsSpent: 3,
        objects: [
          {
            objectApiName: 'Contact',
            done: true,
            slices: [
              {
                index: 2,
                rows: 5,
                snapshotId: 'set-1-s0002',
                state: 'snapshotted',
                masked: 0,
                refused: 0,
                deletedSince: 0,
                nothingToMask: 0,
                sizeUsed: 100,
              },
            ],
          },
        ],
      });
      vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      const listed = async (...args: string[]): Promise<string> => {
        let out = '';
        const stdout = vi
          .spyOn(process.stdout, 'write')
          .mockImplementation((chunk: string | Uint8Array) => {
            out += String(chunk);
            return true;
          });
        await main(argv('--org', 'ORG', '--list', '--store', store, ...args));
        stdout.mockRestore();
        return out;
      };

      const words = (await listed()).split('\n');
      const lineOf = (id: string): string => words.find((l) => l.trim().startsWith(id)) ?? '';
      expect(lineOf(whole)).not.toContain('no longer on this machine');
      expect(lineOf(lost)).toMatch(/no longer on this machine: Contact, nothing to put back$/);
      expect(lineOf('set-1')).toMatch(
        /no longer on this machine: slice\(s\) 2, nothing to put back$/,
      );
      expect(words).toContain('--delete <id> takes off the list one with nothing to put back.');
      const json = JSON.parse(await listed('--json')) as {
        snapshots: Array<{ operationId: string; recordsGone?: string[] }>;
      };
      expect(json.snapshots.find((s) => s.operationId === lost)?.recordsGone).toEqual(['Contact']);
      expect(json.snapshots.find((s) => s.operationId === whole)).not.toHaveProperty('recordsGone');
      expect(json).toMatchObject({
        sets: [{ setId: 'set-1', slicesGone: [2], nothingLeft: true }],
      });
    });
  });

  it('has removed the backup an eleventh pushes out, its file too, by the time it ends', async () => {
    // The process leaves as soon as the command resolves: what it had not
    // removed by then stayed, listed, though the log said it was pruned.
    await inStore(async (store) => {
      orgIs('Developer Edition');
      orgOf(contactsOf(2));
      const list = fileConfigStore(join(store, 'snapshots.json'));
      mkdirSync(join(store, 'backups'), { recursive: true });
      for (let day = 10; day < 20; day += 1) {
        list.set(
          `backup:old-${day}`,
          {
            operationId: `old-${day}`,
            orgId: 'ORG',
            timestamp: `2026-10-${day}T08:00:00.000Z`,
            totalRecords: 1,
            objects: [{ objectApiName: 'Contact', recordCount: 1 }],
          },
          'backups',
        );
        writeFileSync(join(store, 'backups', `old-${day}__Contact.ndjson`), '{"Id":"003"}\n');
      }

      const taken = snapshotOf((await run(store, '--org', 'ORG', '--object', 'Contact')).posted);

      const listed = fileConfigStore(join(store, 'snapshots.json')).getKeysByPrefix('backup:');
      const files = readdirSync(join(store, 'backups'));
      expect(listed).toHaveLength(10);
      expect(listed).toContain(`backup:${taken}`);
      expect(listed).not.toContain('backup:old-10');
      expect(files).toHaveLength(10);
      expect(files).not.toContain('old-10__Contact.ndjson');
    });
  });

  it('never advises deleting a snapshot, or a set, that still holds the records of one object', async () => {
    await inStore(async (store) => {
      const list = fileConfigStore(join(store, 'snapshots.json'));
      const snapshot = (operationId: string, origin?: string): void =>
        list.set(
          `backup:${operationId}`,
          {
            operationId,
            orgId: 'ORG',
            timestamp: '2026-10-22T08:00:00.000Z',
            totalRecords: 3,
            ...(origin !== undefined ? { origin } : {}),
            objects: [
              { objectApiName: 'Account', recordCount: 1 },
              { objectApiName: 'Contact', recordCount: 2 },
            ],
          },
          'backups',
        );
      snapshot('partly');
      snapshot('set-1-s0001', 'slice');
      snapshot('set-1-s0002', 'slice');
      new BackupSetStore(list).save({
        setId: 'set-1',
        kind: 'backup',
        orgId: 'ORG',
        size: 100,
        state: 'done',
        startedAt: '2026-10-22T08:00:00.000Z',
        lastActivityAt: '2026-10-23T08:00:00.000Z',
        requestsSpent: 3,
        objects: [
          {
            objectApiName: 'Contact',
            done: true,
            slices: [1, 2].map((index) => ({
              index,
              rows: 2,
              snapshotId: `set-1-s000${index}`,
              state: 'snapshotted' as const,
              masked: 0,
              refused: 0,
              deletedSince: 0,
              nothingToMask: 0,
              sizeUsed: 100,
            })),
          },
        ],
      });
      mkdirSync(join(store, 'backups'), { recursive: true });
      for (const name of ['partly__Contact', 'set-1-s0002__Account', 'set-1-s0002__Contact']) {
        writeFileSync(join(store, 'backups', `${name}.ndjson`), '{"Id":"003000000000001"}\n');
      }
      let said = '';
      const keep = (chunk: string | Uint8Array): boolean => {
        said += String(chunk);
        return true;
      };
      vi.spyOn(process.stdout, 'write').mockImplementation(keep);
      vi.spyOn(process.stderr, 'write').mockImplementation(keep);

      await main(argv('--org', 'ORG', '--list', '--store', store));

      expect(said).toMatch(
        /partly .*no longer on this machine: Account; a restore puts back the rest\n/,
      );
      expect(said).toMatch(
        /set-1 .*no longer on this machine: slice\(s\) 1; a restore puts back the rest\n/,
      );
      expect(said).not.toContain('--delete');
    });
  });

  it("lists from the store alone, contacting no org: every org's snapshots without --org, and with it the org's, those of its Organization Id under another alias included", async () => {
    await inStore(async (store) => {
      const kept = fileConfigStore(join(store, 'snapshots.json'));
      const snapshot = (operationId: string, orgId: string, organizationId?: string): void =>
        kept.set(
          `backup:${operationId}`,
          {
            operationId,
            orgId,
            ...(organizationId !== undefined ? { organizationId } : {}),
            objects: [{ objectApiName: 'Contact', recordCount: 1, truncated: false }],
            totalRecords: 1,
            timestamp: '2026-10-22T08:00:00.000Z',
          },
          'backups',
        );
      snapshot('op-1', 'ORG', '00D000000000001AAA');
      snapshot('op-2', 'OTHER', '00D000000000002AAA');
      // The same org, taken under the alias it had before, its id in 15 characters.
      snapshot('op-3', 'RENAMED', '00D000000000001');
      // Taken before the Organization Id was recorded: its alias alone says whose it is.
      snapshot('op-4', 'OTHER');
      vi.mocked(loadOrg).mockClear();
      validateConnection.mockClear();
      vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      const listed = async (...args: string[]): Promise<string> => {
        let out = '';
        const stdout = vi
          .spyOn(process.stdout, 'write')
          .mockImplementation((chunk: string | Uint8Array) => {
            out += String(chunk);
            return true;
          });
        await main(argv(...args, '--list', '--store', store));
        stdout.mockRestore();
        return out;
      };
      const ids = async (...args: string[]): Promise<string[]> =>
        (
          JSON.parse(await listed(...args, '--json')) as {
            snapshots: Array<{ operationId: string }>;
          }
        ).snapshots.map((meta) => meta.operationId);

      expect(await ids()).toEqual(['op-1', 'op-2', 'op-3', 'op-4']);
      expect(await ids('--org', 'ORG')).toEqual(['op-1', 'op-3']);
      expect(await ids('--org', 'OTHER')).toEqual(['op-2', 'op-4']);
      expect(await ids('--org', 'NONE')).toEqual([]);
      // Each names the org it was taken of, which a listing of every org needs.
      const [first] = (JSON.parse(await listed('--json')) as { snapshots: unknown[] }).snapshots;
      expect(first).toMatchObject({
        operationId: 'op-1',
        orgId: 'ORG',
        organizationId: '00D000000000001AAA',
      });
      expect(await listed()).toContain(
        'op-2  2026-10-22T08:00:00.000Z  OTHER  1 record(s)  Contact:1',
      );
      expect(await listed('--org', 'NONE')).toContain('No snapshot of NONE in this store.');
      expect(loadOrg).not.toHaveBeenCalled();
      expect(validateConnection).not.toHaveBeenCalled();
    });
  });

  it('names the snapshot it took, and exits 3 for one cut at --max-records', async () => {
    // Cut at the cap, it said only the type of its last message, exited 0,
    // and a restore of it put back part of the records.
    await inStore(async (store) => {
      orgIs('Developer Edition');
      orgOf(contactsOf(150));
      const whole = await run(store, '--org', 'ORG', '--object', 'Contact');
      expect(whole.code).toBeUndefined();

      const cut = await run(store, '--org', 'ORG', '--object', 'Contact', '--max-records', '100');

      expect(cut.code).toBe(3);
      expect(cut.posted.find((m) => m.type === 'dataops:backup:response')?.payload).toMatchObject({
        partial: true,
      });
    });
  });

  it('refuses --yes=true, which it dropped, before any org is reached', () => {
    vi.mocked(loadOrg).mockClear();
    expect(refuse('--org', 'T', '--restore', 'op-1', '--yes=true').code).toBe(2);
    expect(loadOrg).not.toHaveBeenCalled();
  });
});

describe('what a snapshot taken says', () => {
  it('names its id and the restore that takes it, or what it holds short of the org', () => {
    expect(
      snapshotTaken({
        operationId: 'op-1',
        totalRecords: 4,
        objects: [{ objectApiName: 'Contact', recordCount: 4, truncated: false }],
      }),
    ).toEqual({ line: 'snapshot op-1: 4 record(s) (--restore op-1 puts them back)', exitCode: 0 });
    // What that restore will leave out, before the day it is needed.
    const cases = { objectApiName: 'Case', recordCount: 4, truncated: false };
    expect(
      snapshotTaken({
        operationId: 'op-1',
        totalRecords: 4,
        objects: [{ ...cases, notWritable: ['ClosedDate'] }],
      }),
    ).toEqual({
      line: expect.stringMatching(
        /^snapshot op-1: 4 record.*puts them back\)\. Case: ClosedDate kept, and a restore leaves them/,
      ),
      exitCode: 0,
    });
    expect(
      snapshotTaken({
        operationId: 'op-2',
        totalRecords: 100,
        partial: true,
        objects: [
          {
            objectApiName: 'Contact',
            recordCount: 100,
            truncated: true,
            orgCount: 150,
            stoppedAt: 'cap',
          },
        ],
      }),
    ).toEqual({
      line:
        'snapshot op-2: 100 record(s) (partial: Contact 100 of 150 (cap)). --max-records 150 ' +
        'takes Contact whole, or --slices takes it in slices of --max-records records, listed ' +
        'and restored as one set',
      exitCode: 3,
    });
  });

  it('names the encrypted fields a snapshot, or a set of slices, did not keep, and exits 0: every record is held', () => {
    const objects = [{ objectApiName: 'Contact', recordCount: 2, notKept: ['SSN__c'] }];
    const slices = { setId: 'set-1', size: 100, state: 'done', objects: [] } as never;
    for (const taken of [
      snapshotTaken({ operationId: 'op-1', totalRecords: 2, objects }),
      snapshotTaken({ objects, slices }),
    ]) {
      expect(taken.line).toContain('. Contact: SSN__c not kept, encrypted fields');
      expect(taken.line).toContain('View Encrypted Data');
      expect(taken.exitCode).toBe(0);
    }
  });

  it('says how many of the tasks it holds the org has archived, a snapshot and a set of slices alike', () => {
    const objects = [{ objectApiName: 'Task', recordCount: 3, archived: 1 }];
    expect(snapshotTaken({ operationId: 'op-1', totalRecords: 3, objects })).toEqual({
      line:
        'snapshot op-1: 3 record(s) (--restore op-1 puts them back). Task: 1 archived record(s) ' +
        'among them',
      exitCode: 0,
    });
    const slices = { setId: 'set-1', size: 100, state: 'done', objects: [] } as never;
    expect(snapshotTaken({ objects, slices }).line).toMatch(
      /^set set-1: .*\. Task: 1 archived record\(s\) among them$/,
    );
  });

  it('says that no snapshot holds an object past a million records, and that --slices takes it whole, where it sent the user out to Data Export', () => {
    expect(
      snapshotTaken({
        operationId: 'op-3',
        totalRecords: 1_000_000,
        partial: true,
        objects: [
          {
            objectApiName: 'EmailMessage',
            recordCount: 1_000_000,
            truncated: true,
            orgCount: 2_400_000,
            stoppedAt: 'cap',
          },
          {
            objectApiName: 'Case',
            recordCount: 0,
            truncated: true,
            stoppedAt: 'not_reached',
          },
        ],
      }).line,
    ).toBe(
      'snapshot op-3: 1000000 record(s) (partial: EmailMessage 1000000 of 2400000 (cap), Case 0 of ? ' +
        '(not_reached)). No snapshot holds more than 1000000 records of one object: EmailMessage is not ' +
        'whole, and a restore puts back only what it holds. --slices takes it whole, in slices of ' +
        '--max-records records, each a snapshot of its own, listed and restored as one set. Run it ' +
        'again for an object not reached',
    );
  });

  it('lists each snapshot with what it holds', () => {
    expect(
      snapshotListing([
        {
          operationId: 'op-1',
          timestamp: '2026-10-22T08:00:00.000Z',
          totalRecords: 2,
          objects: [{ objectApiName: 'Contact', recordCount: 2 }],
        },
      ]),
    ).toEqual({
      tool: 'sandforge-backup',
      snapshots: [
        {
          operationId: 'op-1',
          timestamp: '2026-10-22T08:00:00.000Z',
          totalRecords: 2,
          objects: [{ objectApiName: 'Contact', recordCount: 2 }],
        },
      ],
    });
  });
});
