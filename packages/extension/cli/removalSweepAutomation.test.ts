import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { Connection } from 'jsforce';
import type { AuditAction, ForgeTargetAutomation, ForgeTargetFlow } from '@sandforge/shared';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', async (original) => ({
  ...(await original<typeof import('./sfSession.js')>()),
  loadOrg: vi.fn(async (alias: string) => ({ alias })),
  makeConn: vi.fn(),
}));

import { loadOrg, makeConn } from './sfSession.js';
import { TargetAutomationReader } from '../src/modules/forge/TargetAutomationReader.js';
import { memoryPermissionOrg } from '../src/test/memoryPermissionOrg.js';
import { tiedTargetOrg, type TiedRow, type TiedTargetOrg } from '../src/test/tiedTargetOrg.js';
import { keepStagingMark } from '../src/modules/checkpoint/stagingMarks.js';
import { nodeRunJournal } from '../src/modules/forge/ForgeRunJournal.js';
import { noteRunBegun, noteRunWritten } from '../src/modules/audit/auditTrail.js';
import { noteRunsAs } from '../src/modules/forge/storageWritten.js';
import { auditCliRun } from './auditTrail.js';
import { main as cloneMain } from './sandforge-clone.js';
import { main as seedMain } from './sandforge-seed.js';
import { main as syncMain } from './sandforge-sync.js';

/**
 * What a removal's command line does of what its sweep deletes, on a fake org
 * that refuses what the real one refused: the sweep and the removal are the
 * real ones, on an org where a Flow with a bypass refuses the delete of an
 * asset the run never wrote, unless the user holds that bypass. A real org
 * answered `FIELD_CUSTOM_VALIDATION_EXCEPTION` after the removal had said that
 * nothing fired on its objects and that its mute found nothing to mute.
 */

/** Thrown in place of `process.exit`, with its code. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ORG_ID = '00D000000000001AAA';
const USER = fakeId('005', 1);
const ACCOUNT = fakeId('001', 1);
const CASE = fakeId('500', 1);
const ASSET = fakeId('02i', 1);

const WRITTEN = '2026-10-01T10:00:00.000Z';
/** Two seconds into the run, as the org writes a date. */
const SAVED = '2026-10-01T10:00:02.000+0000';
const WRITTEN_OVER = '2026-10-01T10:00:05.000Z';

/** What refuses the delete, keeps quiet for the holder of `Load_Data`. */
const ASSET_FLOW = {
  apiName: 'Asset_Guard',
  label: 'Asset guard',
  timing: 'beforeSave',
  startsOn: 'delete',
  condition: 'read',
  permissions: [{ name: 'Load_Data', bypass: true }],
} as unknown as ForgeTargetFlow;

/** What the org runs, read on `objects` as the real reader reads: an object not asked for is not said. */
function automationOn(objects: readonly string[]): ForgeTargetAutomation {
  return {
    objectsRead: [...objects],
    objects: objects.includes('Asset')
      ? [{ objectApiName: 'Asset', flows: [ASSET_FLOW], triggers: [] }]
      : [],
    bypassGrants: [
      {
        permission: 'Load_Data',
        permissionSets: [{ name: 'Data_Load', label: 'Data load', grants: 1 }],
      },
    ],
    unread: [],
  } as unknown as ForgeTargetAutomation;
}

/** The objects the permission org answers for: a mute's reads of the permission sets. */
const PERMISSION_OBJECTS =
  /\bFROM\s+(UserPermissionAccess|PermissionSetAssignment|SetupEntityAccess|ObjectPermissions|CustomPermission|PermissionSet)\b/i;

const rec = (id: string, name: string, lookups: Record<string, string> = {}): TiedRow => ({
  Id: id,
  Name: name,
  CreatedById: USER,
  CreatedDate: SAVED,
  LastModifiedDate: SAVED,
  LastModifiedById: USER,
  SystemModstamp: SAVED,
  ...lookups,
});

/** The org after the run: its account and its case, and the asset a Flow made and named on the case. */
function targetOrg(): TiedTargetOrg {
  const org = tiedTargetOrg(USER);
  org.shape('Account', {
    children: [{ childSObject: 'Case', field: 'AccountId', cascadeDelete: true }],
  });
  org.shape('Case', { references: { AccountId: ['Account'], AssetId: ['Asset'] } });
  org.shape('Asset', {
    children: [{ childSObject: 'Case', field: 'AssetId', restrictedDelete: true }],
  });
  org.add('Account', rec(ACCOUNT, 'Cloned account'));
  org.add('Case', rec(CASE, 'Cloned case', { AccountId: ACCOUNT, AssetId: ASSET }));
  org.add('Asset', rec(ASSET, 'Insured risk'));
  return org;
}

/** A clone's summary: what `--json` printed, as the removal reads it. */
const cloneSummary = (): unknown => ({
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
    writtenBetween: { first: WRITTEN, last: WRITTEN_OVER },
    runUserId: USER,
    readByObject: [],
    failedReads: [],
  },
  elapsedMs: 5_000,
  finishedAt: WRITTEN_OVER,
});

/** A Sync run's summary, the records it created beside it. */
const syncSummary = (): unknown => ({
  tool: 'sandforge-sync',
  source: 'SRC',
  target: 'TGT',
  targetOrgId: ORG_ID,
  dryRun: false,
  startedAt: WRITTEN,
  finishedAt: WRITTEN_OVER,
  result: { status: 'success', objectResults: [], runUserId: USER },
  created: {
    runId: 'sandforge-sync-1',
    firstWrittenAt: WRITTEN,
    lastWrittenAt: WRITTEN_OVER,
    objects: [
      { objectApiName: 'Account', ids: [ACCOUNT] },
      { objectApiName: 'Case', ids: [CASE] },
    ],
  },
  elapsedMs: 5_000,
});

/** A seed's summary. */
const seedSummary = (): unknown => ({
  tool: 'sandforge-seed',
  target: 'TGT',
  targetOrgId: ORG_ID,
  dryRun: false,
  seed: 1234,
  startedAt: WRITTEN,
  finishedAt: WRITTEN_OVER,
  result: {
    templateId: 'cli-1',
    operationId: 'cli-run-1',
    status: 'success',
    runUserId: USER,
    objectResults: [
      {
        objectApiName: 'Account',
        recordsCreated: 1,
        recordsFailed: 0,
        createdIds: [ACCOUNT],
        errors: [],
      },
      {
        objectApiName: 'Case',
        recordsCreated: 1,
        recordsFailed: 0,
        createdIds: [CASE],
        errors: [],
      },
    ],
  },
  elapsedMs: 5_000,
});

const COMMANDS = [
  { name: 'sandforge-clone', main: cloneMain, summary: cloneSummary },
  { name: 'sandforge-sync', main: syncMain, summary: syncSummary },
  { name: 'sandforge-seed', main: seedMain, summary: seedSummary },
] as const;

describe.each(COMMANDS)('$name --remove --sweep', ({ name, main, summary }) => {
  let dir: string;
  let file: string;
  let org: TiedTargetOrg;
  let permissions: ReturnType<typeof memoryPermissionOrg>;
  let read: ReturnType<typeof vi.spyOn>;
  /** What the org was told, in order: the sweep's question, each read of what fires, each lease. */
  let steps: string[];
  let stdout: string;
  let stderr: string;

  /** The command with `args` after what names the run: its exit code, undefined when it ended. */
  async function remove(...args: string[]): Promise<number | undefined> {
    stdout = '';
    stderr = '';
    try {
      await main(['node', `${name}.ts`, '--remove', file, '--target', 'TGT', ...args]);
      return undefined;
    } catch (err: unknown) {
      if (err instanceof ExitCalled) return err.code;
      throw err;
    }
  }

  /** A run noted as the extension, or as another terminal, runs it. */
  function begunIn(
    side: 'extension' | 'terminal',
    action: AuditAction,
    began: string,
    ended?: string,
    named: { operationId: string; keptAs?: string } = { operationId: `beside-${action}` },
  ): void {
    const run = { action, orgId: ORG_ID, ...named };
    noteRunsAs(side);
    try {
      noteRunBegun(run, 0, new Date(began));
      if (ended !== undefined) noteRunWritten({ ...run, objects: [] }, new Date(ended));
    } finally {
      noteRunsAs('terminal');
    }
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-sweep-automation-'));
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(dir, 'journal'));
    vi.stubEnv('SANDFORGE_MUTE_LEASES_DIR', join(dir, 'leases'));
    file = join(dir, 'run.json');
    writeFileSync(file, JSON.stringify(summary()));
    org = targetOrg();
    steps = [];
    permissions = memoryPermissionOrg({
      userId: USER,
      organizationId: ORG_ID,
      sets: [{ id: '0PS000000000001AAA', name: 'Data_Load' }],
      beforeWrite: (write) => {
        steps.push(write.kind === 'insert' ? 'lease' : 'release');
      },
    });
    const conn = {
      ...org.conn,
      identity: permissions.connection.identity,
      query: async (soql: string, options?: { scanAll?: boolean }) => {
        if (soql.startsWith('SELECT Id, IsSandbox')) {
          return { records: [{ Id: ORG_ID, IsSandbox: true }] };
        }
        if (/\bFROM\s+Organization\b/i.test(soql)) return permissions.connection.query(soql);
        if (PERMISSION_OBJECTS.test(soql)) return permissions.connection.query(soql);
        return org.conn.query(soql, options);
      },
      // The Flow on the asset refuses its delete, unless the user holds the bypass.
      sobject: (object: string) => {
        if (object === 'PermissionSetAssignment') return permissions.connection.sobject(object);
        const records = org.conn.sobject(object);
        if (object !== 'Asset') return records;
        return {
          ...records,
          destroy: async (ids: string[]) =>
            permissions.assignments().length > 0
              ? records.destroy(ids)
              : ids.map((id) => ({
                  id,
                  success: false,
                  errors: [
                    {
                      statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
                      message: 'An asset cannot be deleted without the bypass.',
                    },
                  ],
                })),
        };
      },
    };
    vi.mocked(makeConn).mockReturnValue(conn as unknown as Connection);
    read = vi
      .spyOn(TargetAutomationReader.prototype, 'read')
      .mockImplementation(async (_org, objects) => {
        steps.push(`read ${[...objects].sort().join(' ')}`);
        return automationOn(objects);
      });
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new ExitCalled(code);
    }) as never);
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      stdout += chunk;
      return true;
    }) as never);
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
      stderr += chunk;
      return true;
    }) as never);
    vi.spyOn(console, 'log').mockImplementation((line?: unknown) => {
      stdout += `${String(line)}\n`;
    });
    vi.spyOn(console, 'error').mockImplementation((line?: unknown) => {
      stderr += `${String(line)}\n`;
    });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    process.exitCode = undefined;
  });

  it('asks about what fires on what the sweep deletes, and deletes nothing unaccepted', async () => {
    expect(await remove('--sweep')).toBe(1);

    expect(stderr).toContain('Asset: flow "Asset guard"');
    expect(stderr).toContain('--accept-automation');
    expect(org.deletes).toEqual([]);
    expect(org.ids('Asset')).toEqual([ASSET]);
    expect(org.ids('Case')).toEqual([CASE]);
    // Read once, on what both delete: the sweep's own read of what the run's
    // objects fire comes before it, and tells nothing of the asset. Each run
    // here kept its user: its removal takes the sets the target's duplicate
    // rules made of its records, read with the rest — a seed and a sync as a
    // clone does.
    expect(steps.at(-1)).toBe('read Account Asset Case DuplicateRecordSet');
  });

  it('names the set that keeps it quiet, which --mute-automation assigns, and no command with the user’s name', async () => {
    // Run on the trap org, the refusal gave `sf org assign permset ...
    // --on-behalf-of <username>`, the name in clear: run, it assigned the set
    // past the removal, outside the lease another run held.
    vi.mocked(loadOrg).mockImplementation(async (alias: string) => ({
      alias,
      username: 'loader@example.com.dev',
      instanceUrl: 'https://tgt.example.com',
      accessToken: 'token',
    }));

    expect(await remove('--sweep')).toBe(1);

    expect(stderr).toContain(
      'With --mute-automation, the removal assigns Data_Load to the user it writes as for the ' +
        'removal alone, under a lease, and what it keeps quiet does not fire.',
    );
    expect(`${stdout}${stderr}`).not.toContain('sf org assign permset');
    expect(`${stdout}${stderr}`).not.toContain('loader@example.com.dev');
    expect(org.deletes).toEqual([]);
  });

  it('offers no mute to the reader of an environment, which never mutes a removal', async () => {
    // Relayed by sandforge-env, the refusal said "With --mute-automation, the
    // removal assigns ...", a flag neither its destroy nor its file takes.
    vi.stubEnv('SANDFORGE_RELAYED_BY', 'sandforge env');
    try {
      expect(await remove('--sweep')).toBe(1);

      expect(stderr).toContain('refused (AUTOMATION_NOT_ACCEPTED): ');
      expect(stderr).not.toContain('--mute-automation');
      expect(org.deletes).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  describe('in a sandbox the editor marks Staging', () => {
    beforeEach(() => keepStagingMark(ORG_ID, true));

    /** The removal with its question answered at a terminal by `typedIn`. */
    async function answered(typedIn: string): Promise<number | undefined> {
      const terminal = Object.assign(new PassThrough(), { isTTY: true });
      terminal.write(`${typedIn}\n`);
      vi.spyOn(process, 'stdin', 'get').mockReturnValue(terminal as never);
      return remove();
    }

    it('is refused where nobody can answer, exit 1, before anything is deleted or assigned', async () => {
      expect(await remove('--mute-automation', '--json')).toBe(1);

      expect(stderr).toContain(
        'refused (STAGING_UNCONFIRMED): TGT is a sandbox marked Staging, which may hold real data. ' +
          'SandForge asks before a removal deletes records there, or gives back more than 10,000. ' +
          'Removal refused; give --accept-staging to remove what the run created all the same.',
      );
      expect(JSON.parse(stdout)).toMatchObject({
        action: 'remove',
        refused: { code: 'STAGING_UNCONFIRMED' },
      });
      expect(org.deletes).toEqual([]);
      expect(steps).not.toContain('lease');
    });

    it('is refused so once its preview said it would be, exit 1 too, and goes once --accept-staging answers', async () => {
      await remove('--preview', '--json');
      expect(process.exitCode).toBe(1);
      expect(JSON.parse(stdout)).toMatchObject({ refusalCodes: ['STAGING_UNCONFIRMED'] });

      process.exitCode = undefined;
      await remove('--preview', '--json', '--accept-staging');
      expect(process.exitCode ?? 0).toBe(0);
      expect(JSON.parse(stdout)).toMatchObject({ refusalCodes: [] });
      expect(org.deletes).toEqual([]);

      await remove('--accept-staging');
      expect(org.ids('Case')).toEqual([]);
      expect(org.ids('Account')).toEqual([]);
    });

    it('asks at a terminal for the alias, and deletes nothing on anything else', async () => {
      expect(await answered('yes')).toBe(1);
      expect(stderr).toContain(
        'TGT is a sandbox marked Staging, which may hold real data. Type TGT to take the run back:',
      );
      expect(stderr).toContain('refused (DECLINED): Nothing was deleted.');
      expect(org.deletes).toEqual([]);

      await answered('TGT');
      expect(org.ids('Case')).toEqual([]);
    });

    it('lists what a sweep would take without a word of it', async () => {
      await remove('--sweep-list');

      expect(stderr).not.toContain('STAGING_UNCONFIRMED');
      expect(org.deletes).toEqual([]);
    });
  });

  it('says which records its user may not delete before it assigns anything, and assigns nothing once it stops there', async () => {
    // Taken before the question, the lease held the sets assigned while it
    // stayed open, for nothing once it was answered no.
    const conn = vi.mocked(makeConn)({} as never) as unknown as {
      describe: (object: string) => Promise<Record<string, unknown>>;
    };
    const describe = conn.describe.bind(conn);
    conn.describe = async (object: string) => ({
      ...(await describe(object)),
      deletable: object !== 'Case',
    });

    expect(await remove('--sweep', '--mute-automation')).toBe(1);

    expect(stderr).toContain('may not delete the records of Case');
    expect(steps).not.toContain('lease');
    expect(permissions.assignments()).toEqual([]);
    expect(org.deletes).toEqual([]);
  });

  it('takes the lease once told to leave what its user may not delete, before its first delete', async () => {
    const conn = vi.mocked(makeConn)({} as never) as unknown as {
      describe: (object: string) => Promise<Record<string, unknown>>;
    };
    const describe = conn.describe.bind(conn);
    let asked = -1;
    conn.describe = async (object: string) => ({
      ...(await describe(object)),
      deletable: object !== 'Case',
    });
    const write = vi.mocked(process.stderr.write).getMockImplementation();
    vi.mocked(process.stderr.write).mockImplementation(((chunk: string) => {
      if (String(chunk).includes('may not delete the records of Case')) asked = steps.length;
      return write?.(chunk) ?? true;
    }) as never);

    await remove('--sweep', '--mute-automation', '--leave-undeletable');

    expect(asked).toBeGreaterThan(-1);
    expect(steps.slice(0, asked)).not.toContain('lease');
    expect(steps.indexOf('lease')).toBeGreaterThanOrEqual(asked);
    expect(org.deletes.length).toBeGreaterThan(0);
  });

  it('has the swept delete refused without the bypass, as the org refused it, automation accepted or not', async () => {
    expect(await remove('--sweep', '--accept-automation', '--json')).toBe(3);

    expect(JSON.parse(stdout)).toMatchObject({
      result: {
        // Exit 3 said it, and the status of the removal did not.
        status: 'partial',
        sweep: {
          status: 'failure',
          objects: [
            {
              objectApiName: 'Asset',
              refused: 1,
              reasons: [expect.stringContaining('FIELD_CUSTOM_VALIDATION_EXCEPTION')],
            },
          ],
        },
      },
    });
    expect(org.ids('Asset')).toEqual([ASSET]);
    expect(org.ids('Case')).toEqual([]);
  });

  it('says it without --json too', async () => {
    expect(await remove('--sweep', '--accept-automation')).toBe(3);

    expect(stdout).toContain('removal: PARTIAL');
    expect(stdout).toContain('sweep: FAILURE');
  });

  it('mutes what fires on what the sweep deletes, under a lease taken after the question, and says it under --json', async () => {
    expect(await remove('--sweep', '--mute-automation', '--json')).toBeUndefined();

    expect(org.ids('Asset')).toEqual([]);
    expect(org.ids('Case')).toEqual([]);
    expect(permissions.assignments()).toEqual([]);
    expect(steps.filter((step) => step === 'lease')).toHaveLength(1);
    expect(steps.indexOf('read Account Asset Case')).toBeLessThan(steps.indexOf('lease'));
    expect(steps.indexOf('lease')).toBeLessThan(steps.indexOf('release'));
    expect(JSON.parse(stdout)).toMatchObject({
      result: {
        status: 'success',
        mutedAutomation: { state: 'muted', assigned: ['Data_Load'], released: true },
      },
    });
  });

  it.runIf(name === 'sandforge-clone')(
    'keeps the asset the automation made that a colleague changed while the run was still writing, and says so',
    async () => {
      Object.assign(org.row('Asset', ASSET) ?? {}, {
        LastModifiedById: fakeId('005', 2),
        LastModifiedDate: '2026-10-01T10:00:05.000+0000',
      });

      expect(await remove('--sweep', '--mute-automation')).toBe(3);

      expect(org.ids('Asset')).toEqual([ASSET]);
      expect(stdout).toContain(
        '  Asset: 1 kept, changed by someone else while the run was still writing of 1',
      );

      expect(await remove('--sweep', '--mute-automation', '--include-changed')).toBeUndefined();
      expect(org.ids('Asset')).toEqual([]);
    },
  );

  describe.runIf(name === 'sandforge-clone')(
    'that asset changed, once the run had ended, by an integration that wrote to all the run’s records',
    () => {
      const integration = fakeId('005', 3);
      const said =
        /^ {6}1 last changed as the run wrote, or within 10 s of being created once it had ended, by Data Integration, who changed nearly all/m;

      beforeEach(() => {
        const read = summary() as { result: { writtenBetween: object } };
        Object.assign(read.result.writtenBetween, {
          lastModified: [
            {
              objectApiName: 'Case',
              records: 9,
              by: [{ userId: integration, records: 9, soon: 9 }],
            },
          ],
        });
        writeFileSync(file, JSON.stringify(read));
        org.add('User', { ...rec(integration, 'Data Integration'), UserType: 'Standard' });
        Object.assign(org.row('Asset', ASSET) ?? {}, {
          LastModifiedById: integration,
          LastModifiedDate: '2026-10-01T10:00:07.000+0000',
        });
      });

      it('takes it, and names that user before and after', async () => {
        await remove('--sweep', '--preview');
        expect(stdout).toMatch(said);
        expect(org.ids('Asset')).toEqual([ASSET]);
        await remove('--sweep-list', '--json');
        expect(JSON.parse(stdout)).toMatchObject({
          listing: {
            found: [
              {
                objectApiName: 'Asset',
                classes: {
                  redatedByAutomation: { made: { count: 1, users: [integration], afterRun: 1 } },
                },
              },
            ],
            userNames: { [integration]: 'Data Integration' },
          },
        });

        expect(await remove('--sweep', '--mute-automation')).toBeUndefined();
        expect(stdout.slice(stdout.indexOf('sweep: SUCCESS'))).toMatch(said);
        expect(org.ids('Asset')).toEqual([]);
      });

      it('keeps it once a field of it was changed again, as its list says to', async () => {
        await remove('--sweep-list');
        expect(stdout).toContain(
          "to keep a record read as the target's automation's, change any field of it before the " +
            'removal: a record changed since the run stays, whoever changed it\n',
        );

        Object.assign(org.row('Asset', ASSET) ?? {}, {
          LastModifiedById: USER,
          LastModifiedDate: '2026-10-01T10:05:00.000+0000',
        });

        expect(await remove('--sweep', '--mute-automation')).toBe(3);
        expect(stdout).toContain('  Asset: 1 kept, changed since the run of 1');
        expect(org.ids('Asset')).toEqual([ASSET]);
      });
    },
  );

  describe.runIf(name === 'sandforge-clone')(
    'five assets the automation made, the run having counted nothing',
    () => {
      const [integration, colleague] = [3, 2].map((n) => fakeId('005', n));
      const ASSETS = [1, 2, 3, 4, 5].map((n) => fakeId('02i', n));

      beforeEach(() => {
        const read = summary() as {
          result: { remapTable: Record<string, string>; createdByObject: unknown };
        };
        for (const [n, asset] of ASSETS.entries()) {
          if (n > 0) {
            const made = fakeId('500', n + 1);
            org.add('Asset', rec(asset, 'Insured risk'));
            org.add('Case', rec(made, 'Cloned', { AccountId: ACCOUNT, AssetId: asset }));
            read.result.remapTable[fakeId('500', 901 + n)] = made;
          }
          Object.assign(org.row('Asset', asset) ?? {}, {
            LastModifiedById: integration,
            LastModifiedDate: '2026-10-01T10:00:05.000+0000',
          });
        }
        read.result.createdByObject = [
          { objectApiName: 'Account', sourceIds: [fakeId('001', 901)] },
          { objectApiName: 'Case', sourceIds: ASSETS.map((_, n) => fakeId('500', 901 + n)) },
        ];
        writeFileSync(file, JSON.stringify(read));
        for (const by of [integration, colleague]) {
          org.add('User', { ...rec(by, 'Someone'), UserType: 'Standard' });
        }
      });

      it('goes at the sweep that mutes the flow, an integration having changed them all, the one before refused', async () => {
        expect(await remove('--sweep', '--accept-automation')).toBe(3);
        expect(org.ids('Case')).toEqual([]);
        expect(org.ids('Asset')).toEqual(ASSETS);

        expect(await remove('--sweep', '--mute-automation')).toBeUndefined();

        expect(org.ids('Asset')).toEqual([]);
      });

      it('keeps again those a colleague changed, two of the five, and takes the rest', async () => {
        for (const asset of ASSETS.slice(0, 2)) {
          Object.assign(org.row('Asset', asset) ?? {}, { LastModifiedById: colleague });
        }
        for (const asset of ASSETS.slice(2)) {
          Object.assign(org.row('Asset', asset) ?? {}, { LastModifiedById: USER });
        }
        expect(await remove('--sweep', '--accept-automation')).toBe(3);
        expect(org.ids('Asset')).toEqual(ASSETS);

        for (let again = 0; again < 2; again++) {
          expect(await remove('--sweep', '--mute-automation')).toBe(3);
          expect(org.ids('Asset')).toEqual(ASSETS.slice(0, 2));
        }
      });
    },
  );

  describe('that leaves a task tied to nothing of the run', () => {
    beforeEach(() => {
      org.add('Task', rec(fakeId('00T', 1), 'Loose task'));
    });

    it('says at the end what it found and left and what takes it, its status a success all the same', async () => {
      expect(await remove('--sweep', '--mute-automation')).toBeUndefined();

      expect(org.ids('Task')).toHaveLength(1);
      const lines = stdout.split('\n');
      const left = '  left, tied to nothing of the run: Task: 1 (--sweep-untied deletes them)';
      expect(lines).toContain(left);
      expect(lines).toContain('sweep: SUCCESS');
      expect(lines.indexOf(left)).toBeGreaterThan(lines.indexOf('sweep: SUCCESS'));
    });

    it('gives it under --json, by class, with the option', async () => {
      expect(await remove('--sweep', '--mute-automation', '--json')).toBeUndefined();

      expect(JSON.parse(stdout)).toMatchObject({
        result: {
          status: 'success',
          sweep: {
            status: 'success',
            left: [
              {
                class: 'untied',
                objects: [{ objectApiName: 'Task', count: 1 }],
                option: '--sweep-untied',
              },
            ],
          },
        },
      });
    });

    it('says nothing of it left once it is taken', async () => {
      expect(await remove('--sweep', '--sweep-untied', '--mute-automation')).toBeUndefined();

      expect(org.ids('Task')).toEqual([]);
      expect(stdout).not.toContain('left, ');
    });
  });

  describe('that another run of this machine wrote beside', () => {
    /** Three contacts a seed of this machine put under the run's account, `minute` past ten. */
    function seedUnderTheAccount(minute: string): string[] {
      org.shape('Account', {
        children: [
          { childSObject: 'Case', field: 'AccountId', cascadeDelete: true },
          { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
        ],
      });
      org.shape('Contact', { references: { AccountId: ['Account'] } });
      const contacts = [1, 2, 3].map((n) => fakeId('003', n));
      for (const id of contacts) {
        org.add('Contact', {
          ...rec(id, `Seeded ${id}`, { AccountId: ACCOUNT }),
          CreatedDate: `2026-10-01T10:${minute}:02.000+0000`,
          LastModifiedDate: `2026-10-01T10:${minute}:02.000+0000`,
          SystemModstamp: `2026-10-01T10:${minute}:02.000+0000`,
        });
      }
      const folder = join(dir, 'journal', 'seed-runs');
      mkdirSync(folder, { recursive: true });
      const lines = [
        {
          run: {
            runId: 'seed-beside',
            configId: 'sandforge-seed',
            configName: 'seed-beside',
            sourceOrgId: 'SRC',
            targetOrgId: 'TGT',
            startedAt: `2026-10-01T10:${minute}:00.000Z`,
            targetOrganizationId: ORG_ID,
          },
        },
        ...contacts.map((id) => ({
          object: 'Contact',
          created: [id],
          at: `2026-10-01T10:${minute}:00.000Z`,
        })),
        { end: { at: `2026-10-01T10:${minute}:10.000Z`, status: 'success' } },
      ];
      writeFileSync(
        join(folder, 'seed-beside.ndjson'),
        `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`,
      );
      return contacts;
    }

    it('leaves what that run put under this one’s records minutes later, though what came late is asked for', async () => {
      const contacts = seedUnderTheAccount('05');

      expect(await remove('--sweep', '--sweep-late', '--mute-automation')).toBe(3);

      expect(org.ids('Contact')).toEqual(contacts);
      // The account they hang from stays with them.
      expect(org.ids('Account')).toEqual([ACCOUNT]);
    });

    it('takes what is tied to nothing all the same when that run began past the window', async () => {
      seedUnderTheAccount('05');
      org.add('Task', rec(fakeId('00T', 1), 'Loose task'));

      await remove('--sweep', '--sweep-untied', '--mute-automation');

      expect(org.ids('Task')).toEqual([]);
      expect(org.ids('Contact')).toHaveLength(3);
    });
  });

  describe('told to take what came late beside a run the audit trail names without its records', () => {
    /** A run of this machine that ended four minutes after this one, as its audit entry says it. */
    function audited(
      action: 'autopilot_execute' | 'anonymize_execute' | 'checkpoint_replay',
    ): void {
      auditCliRun(
        {
          action,
          module:
            action === 'autopilot_execute'
              ? 'autopilot'
              : action === 'checkpoint_replay'
                ? 'checkpoint'
                : 'anonymize',
          operationId: 'beside-1',
          orgId: ORG_ID,
          outcome: 'success',
          objects: [],
        },
        new Map([[ORG_ID, { alias: 'TGT', username: '' }]]),
        new Date('2026-10-01T10:04:00.000Z'),
      );
    }

    beforeEach(() => {
      org.shape('Account', {
        children: [
          { childSObject: 'Case', field: 'AccountId', cascadeDelete: true },
          { childSObject: 'Task', field: 'WhatId' },
        ],
      });
      org.shape('Task', { references: { WhatId: ['Account'] } });
      const late = '2026-10-01T10:03:30.000+0000';
      org.add('Task', {
        ...rec(fakeId('00T', 1), 'Three minutes on', { WhatId: ACCOUNT }),
        CreatedDate: late,
        LastModifiedDate: late,
        SystemModstamp: late,
      });
    });

    it('takes none beside an Autopilot run, which may have written it, and says why', async () => {
      audited('autopilot_execute');

      expect(await remove('--sweep', '--sweep-late', '--mute-automation')).toBe(3);

      expect(org.ids('Task')).toHaveLength(1);
      expect(stdout).toContain('--sweep-late is refused: A run of this machine whose records');
    });

    it('takes none beside a replay of a checkpoint, whose records its own folder names', async () => {
      audited('checkpoint_replay');

      expect(await remove('--sweep', '--sweep-late', '--mute-automation')).toBe(3);

      expect(org.ids('Task')).toHaveLength(1);
      expect(stdout).toContain('--sweep-late is refused: A run of this machine whose records');
      expect(stdout).toContain('a replay of a checkpoint');
    });

    it('takes it beside a masking, which creates nothing', async () => {
      audited('anonymize_execute');

      expect(await remove('--sweep', '--sweep-late', '--mute-automation')).toBeUndefined();

      expect(org.ids('Task')).toEqual([]);
    });

    it('takes none beside a Frozen load begun minutes after this run, however late it ended, and still takes what is tied to nothing', async () => {
      org.add('Task', rec(fakeId('00T', 2), 'Loose task'));
      auditCliRun(
        {
          action: 'frozen_load',
          module: 'frozen',
          operationId: 'beside-2',
          orgId: ORG_ID,
          outcome: 'success',
          objects: [],
          details: { startedAt: '2026-10-01T10:02:00.000Z' },
        },
        new Map([[ORG_ID, { alias: 'TGT', username: '' }]]),
        new Date('2026-10-01T10:40:00.000Z'),
      );

      const flags = ['--sweep', '--sweep-late', '--sweep-untied', '--mute-automation'];
      expect(await remove(...flags)).toBe(3);

      expect(org.ids('Task')).toEqual([fakeId('00T', 1)]);
      expect(stdout).toContain('--sweep-late is refused: A run of this machine whose records');
      expect(stdout).not.toContain('--sweep-untied is refused');
    });

    it('takes none beside a restore begun as this run wrote and ended an hour after it', async () => {
      // Dated by its end alone, it was seen by no one: what came late went,
      // some of it brought back by the restore.
      const run = {
        action: 'backup_restore',
        module: 'dataops',
        operationId: 'beside-3',
        orgId: ORG_ID,
        outcome: 'success',
        objects: [],
      } as const;
      noteRunBegun(run, 0, new Date('2026-10-01T10:00:03.000Z'));
      noteRunWritten(run);
      auditCliRun(
        run,
        new Map([[ORG_ID, { alias: 'TGT', username: '' }]]),
        new Date('2026-10-01T11:00:00.000Z'),
      );

      expect(await remove('--sweep', '--sweep-late', '--mute-automation')).toBe(3);

      expect(org.ids('Task')).toHaveLength(1);
      expect(stdout).toContain('--sweep-late is refused: A run of this machine whose records');
    });

    const lateToo = () => remove('--sweep', '--sweep-late', '--mute-automation');

    it.each(['autopilot_execute', 'backup_restore', 'checkpoint_rewind', 'frozen_load'] as const)(
      'takes none beside a run another terminal began as this run wrote and is still running, or that was killed (%s)',
      async (action) => {
        // No entry of the audit trail names it yet, or ever.
        begunIn('terminal', action, '2026-10-01T10:00:03.000Z');

        expect(await lateToo()).toBe(3);

        expect(org.ids('Task')).toHaveLength(1);
        expect(stdout).toContain('--sweep-late is refused: A run of this machine whose records');
      },
    );

    it.each([
      'autopilot_execute',
      'backup_restore',
      'frozen_load',
      'forge_execute',
      'sync_execute',
      'seed_csv_import',
      'realtime_sync',
    ] as const)(
      'takes none beside a run of the extension, whose files and trail no terminal reads (%s)',
      async (action) => {
        begunIn('extension', action, '2026-10-01T10:08:00.000Z', '2026-10-01T10:09:00.000Z');

        expect(await lateToo()).toBe(3);

        expect(org.ids('Task')).toHaveLength(1);
      },
    );

    it('takes none beside a Real-Time session of the extension still writing', async () => {
      begunIn('extension', 'realtime_sync', '2026-10-01T08:00:00.000Z');

      expect(await lateToo()).toBe(3);

      expect(org.ids('Task')).toHaveLength(1);
      expect(stdout).toContain('--sweep-late is refused: A run of this machine whose records');
    });

    it('takes it all the same beside one that ended before this run, and one of a terminal its files or trail name', async () => {
      begunIn('extension', 'sync_execute', '2026-10-01T08:00:00.000Z', '2026-10-01T08:10:00.000Z');
      begunIn('terminal', 'seed_execute', '2026-10-01T10:00:03.000Z');
      begunIn('terminal', 'backup_restore', '2026-10-01T10:00:03.000Z', '2026-10-01T10:00:09.000Z');

      expect(await lateToo()).toBeUndefined();

      expect(org.ids('Task')).toEqual([]);
    });

    describe('the run removed one the extension ran', () => {
      const SPAN = ['2026-10-01T09:59:50.000Z', '2026-10-01T10:01:00.000Z'] as const;
      let action: AuditAction;

      beforeEach(async () => {
        if (name !== 'sandforge-clone') {
          action = name === 'sandforge-sync' ? 'sync_execute' : 'seed_execute';
          // A seed's file has an id of its own, a Sync's the id of its operation.
          const named =
            name === 'sandforge-sync'
              ? { operationId: 'sandforge-sync-1' }
              : { operationId: 'seed-execute-1', keptAs: 'cli-run-1' };
          begunIn('extension', action, ...SPAN, named);
          return;
        }
        // A clone, by its journal in the editor's storage.
        action = 'forge_execute';
        const journals = nodeRunJournal(join(dir, 'editor'));
        await journals.begin('forge-run-1', ORG_ID, new Date(WRITTEN), undefined, USER);
        const store = journals.open('forge-run-1');
        store.beginPart(new Date(WRITTEN));
        store.setMapping('created', fakeId('001', 901), ACCOUNT, 'Account');
        store.setMapping('created', fakeId('500', 901), CASE, 'Case');
        store.close();
        file = journals.pathOf('forge-run-1');
        const end = { status: 'success', forgeId: 'forge-1', at: WRITTEN_OVER };
        writeFileSync(file.replace(/\.ndjson$/, '.end.json'), `${JSON.stringify({ end })}\n`);
        begunIn('extension', action, ...SPAN, {
          operationId: 'forge-execute-1',
          keptAs: 'forge-run-1',
        });
      });

      it('takes it, the run beside itself being none', async () => {
        expect(await lateToo()).toBeUndefined();

        expect(org.ids('Task')).toEqual([]);
      });

      it('takes none beside another of its kind that wrote all along', async () => {
        begunIn('extension', action, ...SPAN);

        expect(await lateToo()).toBe(3);

        expect(org.ids('Task')).toHaveLength(1);
      });
    });
  });

  describe('told to take what is tied to nothing while another run of this machine wrote in its window', () => {
    /** A clone that wrote over a record of the target and created none. */
    async function upsertAlone(over: string): Promise<void> {
      const journals = nodeRunJournal(join(dir, 'journal'));
      await journals.begin('upserts', ORG_ID, new Date('2026-10-01T10:00:01.000Z'));
      const store = journals.open('upserts');
      store.beginPart(new Date('2026-10-01T10:00:01.000Z'));
      store.setMapping('updated', fakeId('001', 950), over, 'Account');
      store.close();
      const end = { status: 'success', forgeId: 'upserts#0', at: '2026-10-01T10:00:06.000Z' };
      writeFileSync(
        journals.pathOf('upserts').replace(/\.ndjson$/, '.end.json'),
        `${JSON.stringify({ end })}\n`,
      );
    }

    beforeEach(() => {
      org.add('Task', rec(fakeId('00T', 1), 'Its task'));
    });

    it('takes none beside a clone that only wrote over records, a record of the run among them', async () => {
      await upsertAlone(ACCOUNT);

      expect(await remove('--sweep', '--sweep-untied', '--mute-automation')).toBe(3);

      expect(org.ids('Task')).toHaveLength(1);
    });

    it.each([
      ['forge_execute', '2026-10-01T09:30:00.000Z', '2026-10-01T10:30:00.000Z'],
      ['forge_execute', '2026-10-01T10:00:02.000Z', '2026-10-01T10:00:04.000Z'],
      ['sync_execute', '2026-10-01T09:30:00.000Z', '2026-10-01T10:30:00.000Z'],
      ['seed_execute', '2026-10-01T09:30:00.000Z', '2026-10-01T10:30:00.000Z'],
      ['realtime_sync', '2026-10-01T09:30:00.000Z', '2026-10-01T10:30:00.000Z'],
      // Still under way.
      ['realtime_sync', '2026-10-01T09:30:00.000Z', undefined],
    ] as const)(
      'takes none beside a run of the extension (%s, from %s to %s)',
      async (action, began, ended) => {
        begunIn('extension', action, began, ended);

        expect(await remove('--sweep', '--sweep-untied', '--mute-automation')).toBe(3);

        expect(org.ids('Task')).toHaveLength(1);
        expect(stdout).toContain('--sweep-untied is refused');
      },
    );

    it('takes none beside a run the audit trail alone names, an Autopilot run', async () => {
      auditCliRun(
        {
          action: 'autopilot_execute',
          module: 'autopilot',
          operationId: 'autopilot-1',
          orgId: ORG_ID,
          outcome: 'success',
          objects: [],
        },
        new Map([[ORG_ID, { alias: 'TGT', username: '' }]]),
        new Date('2026-10-01T10:00:04.000Z'),
      );

      expect(await remove('--sweep', '--sweep-untied', '--mute-automation')).toBe(3);

      expect(org.ids('Task')).toHaveLength(1);
    });
  });

  it('asks and mutes for a sweep that goes alone, nothing of the run left', async () => {
    // The run's records go; the asset the org refused stays, found made for the run.
    expect(await remove('--sweep', '--accept-automation', '--json')).toBe(3);
    expect(org.ids('Case')).toEqual([]);
    steps.length = 0;
    read.mockClear();

    expect(await remove('--sweep')).toBe(1);
    expect(stderr).toContain('Asset: flow "Asset guard"');
    expect(org.ids('Asset')).toEqual([ASSET]);
    expect(steps.at(-1)).toBe('read Asset');

    steps.length = 0;
    expect(await remove('--sweep', '--mute-automation', '--json')).toBeUndefined();

    expect(org.ids('Asset')).toEqual([]);
    expect(permissions.assignments()).toEqual([]);
    expect(steps.indexOf('read Asset')).toBeLessThan(steps.indexOf('lease'));
    expect(steps.at(-1)).toBe('release');
    expect(JSON.parse(stdout)).toMatchObject({
      result: {
        sweep: { status: 'success', objects: [{ objectApiName: 'Asset', deleted: 1 }] },
        mutedAutomation: { state: 'muted', assigned: ['Data_Load'], released: true },
      },
    });
  });
});
