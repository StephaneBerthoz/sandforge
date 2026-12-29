/**
 * A restore or a masking run from a terminal by the org's alias, then the
 * removal of a clone that wrote beside it. The commands are the real ones, on
 * a fake org: what each keeps of its run is what the removal's sweep reads.
 * Run on a scratch org, a restore ended a quarter of an hour after a clone, one
 * still running and one killed were each seen by no removal: `--sweep-late`
 * deleted the task a person had made by hand meanwhile, and said success.
 *
 * A run that never ends is a write the org never answers, its `main` left
 * waiting: an exception would run the `finally` a SIGKILL skips. Its own
 * file, as a run left waiting keeps its Ctrl-C listeners.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Connection } from 'jsforce';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
// Nothing fires in the org on what a restore, a masking or a removal writes.
vi.mock('../src/modules/forge/TargetAutomationReader.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/modules/forge/TargetAutomationReader.js')>()),
  TargetAutomationReader: class {
    read(_orgId: string, objects: readonly string[]) {
      return Promise.resolve({
        objectsRead: [...objects],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 0,
      });
    }
  },
}));
vi.mock('./sfSession.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./sfSession.js')>()),
  loadOrg: vi.fn(async (alias: string) => ({
    alias,
    username: 'user@example.com',
    instanceUrl: 'https://org.example.com',
    accessToken: 'token',
  })),
  makeConn: vi.fn(),
}));
vi.mock('../src/core/connection/AuthProvider.js', () => ({
  AuthProvider: class {
    validateConnection = async () => ({
      userId: '005000000000001AAA',
      username: 'user@example.com',
      displayName: 'User',
      orgId: '00D000000000001AAA',
      orgName: 'Example',
      orgType: 'Developer Edition',
      isSandbox: false,
    });
  },
}));
vi.mock('../src/core/connection/ConnectionHelper.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/core/connection/ConnectionHelper.js')>()),
  getJsforceConnection: vi.fn(),
}));

import { getJsforceConnection } from '../src/core/connection/ConnectionHelper.js';
import {
  appendDiskAuditEntry,
  auditTrailFileOf,
  diskAuditTrail,
} from '../src/modules/audit/diskAuditTrail.js';
import { noteStorageSaid, uncountedWritesOf } from '../src/modules/forge/storageWritten.js';
import { memoryPermissionOrg } from '../src/test/memoryPermissionOrg.js';
import { tiedTargetOrg, type TiedRow, type TiedTargetOrg } from '../src/test/tiedTargetOrg.js';
import { main as backupMain } from './sandforge-backup.js';
import { main as cloneMain } from './sandforge-clone.js';
import { main as dataopsMain } from './sandforge-dataops.js';
import { makeConn } from './sfSession.js';

/** Thrown in place of `process.exit`, with its code. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ORG_ID = '00D000000000001AAA';
const USER = fakeId('005', 1);
const ACCOUNT = fakeId('001', 1);
const CASE = fakeId('500', 1);
/** The task a person made by hand under the clone's account, three minutes after it. */
const BY_HAND = fakeId('00T', 1);
/** A task made as the clone wrote, tied to none of its records. */
const LOOSE = fakeId('00T', 2);

const at = (time: string): Date => new Date(`2026-10-01T${time}Z`);
const orgDate = (time: string): string => `2026-10-01T${time}.000+0000`;

/** The fields of a contact the GDPR template masks, and its title. */
const CONTACT_FIELDS = [
  'Id',
  'FirstName',
  'LastName',
  'Email',
  'Phone',
  'MailingStreet',
  'MailingCity',
  'MailingPostalCode',
  'Title',
  'CreatedDate',
];

/** Three contacts, long there. */
const contacts = (): Array<Record<string, unknown>> =>
  [1, 2, 3].map((n) => ({
    Id: fakeId('003', n),
    FirstName: `First${n}`,
    LastName: `Last${n}`,
    Email: `person${n}@example.com`,
    Phone: `+33 1 00 00 0${n}`,
    MailingStreet: `${n} rue Example`,
    MailingCity: 'Example City',
    MailingPostalCode: '75000',
    Title: 'Original',
    CreatedDate: '2026-01-05T09:00:00.000+0000',
  }));

/**
 * The org as the DataOps commands reach it: contacts read and written as
 * Salesforce does, those of `bin` deleted until they are brought back. Each
 * write is handed to `written` first, which may never answer.
 */
function dataOpsOrg(
  rows: Array<Record<string, unknown>>,
  bin: Set<string>,
  written: () => Promise<void>,
) {
  const rowsOf = (soql: string): Array<Record<string, unknown>> => {
    const after = /\bId > '(\w+)'/.exec(soql)?.[1];
    const ids = /\bId IN \(([^)]*)\)/
      .exec(soql)?.[1]
      ?.split(',')
      .map((id) => id.trim().replace(/'/g, ''));
    const deleted = soql.includes('IsDeleted = true');
    return rows.filter(
      (row) =>
        bin.has(String(row.Id)) === deleted &&
        (after === undefined || String(row.Id) > after) &&
        (ids === undefined || ids.includes(String(row.Id))),
    );
  };
  const write = async (batch: Array<Record<string, unknown>>) => {
    await written();
    return batch.map((sent) => {
      Object.assign(rows.find((row) => row.Id === sent.Id) ?? {}, sent);
      return { success: true, id: sent.Id };
    });
  };
  const describe = {
    name: 'Contact',
    label: 'Contact',
    createable: true,
    updateable: true,
    deletable: true,
    queryable: true,
    fields: CONTACT_FIELDS.map((name) => {
      const written = name !== 'Id' && name !== 'CreatedDate';
      return {
        name,
        label: name,
        type: name === 'Id' ? 'id' : 'string',
        createable: written,
        updateable: written,
        permissionable: written,
      };
    }),
    recordTypeInfos: [],
    childRelationships: [],
  };
  vi.mocked(getJsforceConnection).mockResolvedValue({
    query: async (soql: string) => {
      if (soql === 'SELECT Id FROM Organization') {
        return { records: [{ Id: ORG_ID }], done: true, totalSize: 1 };
      }
      if (soql === 'SELECT PermissionsViewAllData FROM UserPermissionAccess') {
        return { records: [{ PermissionsViewAllData: true }], done: true, totalSize: 1 };
      }
      const found = rowsOf(soql);
      if (soql.startsWith('SELECT COUNT() ')) {
        return { records: [], done: true, totalSize: found.length };
      }
      const fields = /^SELECT (.+?) FROM /.exec(soql)?.[1].split(', ') ?? [];
      const records = found.map((row) => Object.fromEntries(fields.map((f) => [f, row[f]])));
      return { records, done: true, totalSize: records.length };
    },
    queryMore: vi.fn(),
    describe: async () => describe,
    sobject: () => ({ upsert: write, update: write, describe: async () => describe }),
    soap: {
      undelete: async (ids: string[]) => {
        await written();
        return ids.map((id) => ({ id, success: bin.delete(id) }));
      },
    },
  } as never);
}

/** The objects the permission org answers for. */
const PERMISSION_OBJECTS =
  /\bFROM\s+(UserPermissionAccess|PermissionSetAssignment|SetupEntityAccess|ObjectPermissions|CustomPermission|PermissionSet)\b/i;

const made = (id: string, when: string, lookups: Record<string, string> = {}): TiedRow => ({
  Id: id,
  Name: id,
  CreatedById: USER,
  CreatedDate: orgDate(when),
  LastModifiedDate: orgDate(when),
  LastModifiedById: USER,
  SystemModstamp: orgDate(when),
  ...lookups,
});

/** The org as the removal reaches it: what the clone created, and the two tasks. */
function clonedOrg(): TiedTargetOrg {
  const org = tiedTargetOrg(USER);
  org.shape('Account', {
    children: [
      { childSObject: 'Case', field: 'AccountId', cascadeDelete: true },
      { childSObject: 'Task', field: 'WhatId' },
    ],
  });
  org.shape('Case', { references: { AccountId: ['Account'] } });
  org.shape('Task', { references: { WhatId: ['Account'] } });
  org.add('Account', made(ACCOUNT, '10:00:02'));
  org.add('Case', made(CASE, '10:00:02', { AccountId: ACCOUNT }));
  org.add('Task', made(BY_HAND, '10:03:30', { WhatId: ACCOUNT }));
  org.add('Task', made(LOOSE, '10:00:02'));
  const permissions = memoryPermissionOrg({ userId: USER, organizationId: ORG_ID, sets: [] });
  vi.mocked(makeConn).mockReturnValue({
    ...org.conn,
    identity: permissions.connection.identity,
    query: async (soql: string, options?: { scanAll?: boolean }) => {
      if (soql.startsWith('SELECT Id, IsSandbox')) {
        return { records: [{ Id: ORG_ID, IsSandbox: true }] };
      }
      if (/\bFROM\s+Organization\b/i.test(soql) || PERMISSION_OBJECTS.test(soql)) {
        return permissions.connection.query(soql);
      }
      return org.conn.query(soql, options);
    },
  } as unknown as Connection);
  return org;
}

/** The clone's summary: what `--json` printed, as its removal reads it. */
const CLONE = {
  tool: 'sandforge-clone',
  version: 1,
  source: 'SRC',
  target: 'TGT',
  targetOrgId: ORG_ID,
  record: fakeId('001', 901),
  dryRun: false,
  upsert: false,
  expandOrphans: false,
  files: false,
  graph: { nodes: 2, edges: 1, waves: 2, cycles: 0, truncated: false },
  result: {
    successCount: 2,
    updatedCount: 0,
    linkedCount: 0,
    wouldInsertCount: 0,
    failedCount: 0,
    skippedCount: 0,
    remapCount: 2,
    existingRecords: [],
    errors: [],
    remapTable: { [fakeId('001', 901)]: ACCOUNT, [fakeId('500', 901)]: CASE },
    existingSourceIds: [],
    updatedSourceIds: [],
    createdByObject: [
      { objectApiName: 'Account', sourceIds: [fakeId('001', 901)] },
      { objectApiName: 'Case', sourceIds: [fakeId('500', 901)] },
    ],
    writtenBetween: { first: '2026-10-01T10:00:00.000Z', last: '2026-10-01T10:00:05.000Z' },
    runUserId: USER,
    readByObject: [],
    failedReads: [],
  },
  elapsedMs: 5_000,
  finishedAt: '2026-10-01T10:00:05.000Z',
};

describe('a restore or a masking run by the org’s alias beside a clone', () => {
  let dir: string;
  let store: string;
  let summary: string;
  let rows: Array<Record<string, unknown>>;
  let bin: Set<string>;
  let org: TiedTargetOrg;
  let stdout: string;
  let stderr: string;
  /** What the org does as it takes a write. */
  let onWrite: () => Promise<void>;

  /** One of the commands, to its end: its exit code, undefined when it ended well. */
  async function play(
    main: (argv: string[]) => Promise<void>,
    ...args: string[]
  ): Promise<number | undefined> {
    stdout = '';
    stderr = '';
    process.exitCode = undefined;
    try {
      await main(['node', 'sandforge.ts', ...args]);
    } catch (err: unknown) {
      if (err instanceof ExitCalled) return err.code;
      throw err;
    }
    return typeof process.exitCode === 'number' ? process.exitCode : undefined;
  }

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-restore-beside-'));
    store = join(dir, 'store');
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(dir, 'journal'));
    vi.stubEnv('SANDFORGE_MUTE_LEASES_DIR', join(dir, 'leases'));
    summary = join(dir, 'clone.json');
    writeFileSync(summary, JSON.stringify(CLONE));
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new ExitCalled(code);
    }) as never);
    for (const [stream, add] of [
      [process.stdout, (text: string) => (stdout += text)],
      [process.stderr, (text: string) => (stderr += text)],
    ] as const) {
      vi.spyOn(stream, 'write').mockImplementation(((chunk: string) => {
        add(String(chunk));
        return true;
      }) as never);
    }
    vi.spyOn(console, 'log').mockImplementation((line?: unknown) => {
      stdout += `${String(line)}\n`;
    });
    vi.spyOn(console, 'error').mockImplementation((line?: unknown) => {
      stderr += `${String(line)}\n`;
    });
    rows = contacts();
    bin = new Set();
    onWrite = () => Promise.resolve();
    dataOpsOrg(rows, bin, () => onWrite());
    org = clonedOrg();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    process.exitCode = undefined;
    rmSync(dir, { recursive: true, force: true });
  });

  /** A snapshot of the contacts an hour before the clone, each changed since. */
  async function snapshot(): Promise<string> {
    vi.setSystemTime(at('09:00:00'));
    await play(backupMain, ...['--org', 'TGT', '--object', 'Contact', '--store', store, '--json']);
    const { posted } = JSON.parse(stdout) as {
      posted: Array<{ type: string; payload: { operationId: string } }>;
    };
    for (const row of rows) row.Title = 'Changed since';
    return posted.find(({ type }) => type === 'dataops:backup:response')!.payload.operationId;
  }

  const MASKING = [
    ...['anonymize', '--org', 'TGT', '--object', 'Contact'],
    ...['--template', 'tpl-gdpr-standard', '--yes'],
  ];

  /** Each command that writes over records, and its line. */
  const RUNS = [
    {
      name: 'sandforge backup --restore',
      action: 'backup_restore',
      main: backupMain,
      line: async () => ['--org', 'TGT', '--restore', await snapshot(), '--yes', '--store', store],
    },
    {
      name: 'sandforge dataops anonymize --restore',
      action: 'backup_restore',
      main: dataopsMain,
      line: async () => [
        ...['anonymize', '--org', 'TGT', '--restore', await snapshot()],
        ...['--yes', '--store', store],
      ],
    },
    {
      name: 'sandforge dataops anonymize',
      action: 'anonymize_execute',
      main: dataopsMain,
      line: async () => [...MASKING, '--store', store],
    },
  ] as const;

  /** Begin a run, three seconds into the clone unless told, its first write never answered. */
  async function leftWriting(
    main: (argv: string[]) => Promise<void>,
    line: readonly string[],
    time = '10:00:03',
  ): Promise<void> {
    vi.setSystemTime(at(time));
    await new Promise<void>((resolve) => {
      onWrite = () => {
        resolve();
        return new Promise<never>(() => undefined);
      };
      void main(['node', 'sandforge.ts', ...line]).catch(() => undefined);
    });
  }

  /** Have the runs left writing read as killed: their notes name a process that has ended. */
  function killed(): void {
    const { pid } = spawnSync(process.execPath, ['--version']);
    const notes = join(dir, 'journal', 'storage-written', `${ORG_ID.slice(0, 15)}.ndjson`);
    const text = readFileSync(notes, 'utf8');
    expect(text).toContain(`"pid":${process.pid},`);
    writeFileSync(notes, text.replaceAll(`"pid":${process.pid},`, `"pid":${pid},`));
  }

  const remove = (...flags: string[]): Promise<number | undefined> =>
    play(
      cloneMain,
      ...['--remove', summary, '--target', 'TGT', '--accept-automation', '--sweep', ...flags],
    );

  /** What the removal says and takes beside a run in its window. */
  async function removalLeavesWhatMayBeTheirs(action: string): Promise<void> {
    if (action === 'anonymize_execute') {
      // A masking creates nothing: what came late is not its. It wrote in the
      // window all the same, and what is tied to nothing may be of its rows.
      expect(await remove('--sweep-late', '--sweep-untied')).toBe(3);
      expect(stdout).toContain('--sweep-untied is refused: Another run of this machine wrote');
      expect(org.ids('Task')).toEqual([LOOSE]);
      return;
    }
    expect(await remove('--sweep-late', '--sweep-untied')).toBe(3);
    expect(stdout).toContain('--sweep-late is refused: A run of this machine whose records');
    expect(stdout).toContain('--sweep-untied is refused: Another run of this machine wrote');
    expect(org.ids('Task')).toEqual([BY_HAND, LOOSE]);
  }

  describe.each(RUNS)('$name', ({ action, main, line }) => {
    it('is seen by the removal of the clone once it ended an hour after it', async () => {
      const args = await line();
      vi.setSystemTime(at('10:00:03'));
      onWrite = async () => {
        vi.setSystemTime(at('11:00:00'));
      };
      expect(await play(main, ...args), `${stdout}${stderr}`).toBeUndefined();

      await removalLeavesWhatMayBeTheirs(action);
    });

    it('is seen by the removal of the clone while it is still running', async () => {
      await leftWriting(main, await line());
      vi.setSystemTime(at('10:20:00'));

      await removalLeavesWhatMayBeTheirs(action);
    });

    it('is seen by the removal of the clone, hours after it was killed', async () => {
      await leftWriting(main, await line());
      vi.setSystemTime(at('19:00:00'));

      await removalLeavesWhatMayBeTheirs(action);
    });

    it('is no run of the clone’s window, killed before it began and seen gone as it did', async () => {
      await leftWriting(main, await line(), '09:20:00');
      killed();
      // What the clone's storage check notes before it writes.
      noteStorageSaid(ORG_ID, 100, { now: at('09:59:55') });
      vi.setSystemTime(at('10:20:00'));

      expect(await remove('--sweep-late', '--sweep-untied'), stdout).toBeUndefined();

      expect(org.ids('Task')).toEqual([]);
    });

    it('is named, with up to when it counts, by the removal that first sees it was killed', async () => {
      await leftWriting(main, await line(), '09:20:00');
      killed();
      vi.setSystemTime(at('10:20:00'));

      await removalLeavesWhatMayBeTheirs(action);

      expect(stdout).toContain(
        `A ${action === 'anonymize_execute' ? 'masking' : 'restore'} begun at 2026-10-01 09:20 UTC ` +
          'was stopped before it said it had ended: it counts up to 2026-10-01 10:18 UTC',
      );
      expect(stdout).toContain('Delete by hand, of what is left, what is this run’s.');
    });

    it('is kept under the org’s own id, its alias beside it', async () => {
      const args = await line();
      vi.setSystemTime(at('10:00:03'));
      await play(main, ...args);

      const [entry] = diskAuditTrail(join(dir, 'journal', 'audit'), () => undefined).read();
      expect(entry).toMatchObject({ action, orgId: ORG_ID, orgAlias: 'TGT' });
      // What `storageWritten` says of a run it is given no id for.
      expect(`${stdout}${stderr}`).not.toContain('is not an Organization Id');
    });
  });

  it('is seen by the removal when 1.95 filed it under the alias, given to this org since another', async () => {
    // A scratch org made again under the alias, its backup in a folder of its
    // own: what this machine last saw the alias name is the org before it.
    const line = await RUNS[0].line();
    vi.setSystemTime(at('10:00:03'));
    expect(await play(backupMain, ...line), `${stdout}${stderr}`).toBeUndefined();
    const audit = join(dir, 'journal', 'audit');
    const [filed] = diskAuditTrail(audit, () => undefined).read();
    // As 1.95 left it: the alias in the trail, and no note as it began.
    rmSync(auditTrailFileOf(audit));
    rmSync(join(dir, 'journal', 'storage-written'), { recursive: true });
    const seeded = { ...filed, id: 'seed-1', action: 'seed_execute', module: 'seed' } as const;
    const before = { orgId: '00D000000000009AAA', timestamp: '2026-09-15T08:00:00.000Z' };
    appendDiskAuditEntry(audit, { ...seeded, ...before, details: {} }, 'cli');
    appendDiskAuditEntry(audit, { ...filed, orgId: 'TGT', details: {} }, 'cli');
    expect(readFileSync(auditTrailFileOf(audit), 'utf8')).toContain('"orgId":"TGT"');
    vi.setSystemTime(at('11:20:00'));

    await removalLeavesWhatMayBeTheirs('backup_restore');
  });

  it('has the storage check of the org take off the records it brings back from the recycle bin', async () => {
    const line = await RUNS[0].line();
    vi.setSystemTime(at('10:00:03'));
    bin.add(String(rows[0].Id));
    bin.add(String(rows[1].Id));
    await play(backupMain, ...line);

    expect(uncountedWritesOf(ORG_ID, 100, (_object, records) => records * 2048)).toEqual({
      mb: (2 * 2) / 1024,
      runs: 1,
      minutes: 1,
    });
  });

  it('takes what came late and what is tied to nothing once no run wrote beside the clone', async () => {
    vi.setSystemTime(at('10:20:00'));

    expect(await remove('--sweep-late', '--sweep-untied')).toBeUndefined();

    expect(org.ids('Task')).toEqual([]);
  });
});
