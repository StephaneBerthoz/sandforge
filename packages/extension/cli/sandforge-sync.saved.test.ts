import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import type { SyncConfig, SyncExecutionResult } from '@sandforge/shared';
import type { SyncOrchestratorDeps } from '../src/modules/sync/SyncOrchestrator.js';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', () => ({
  loadOrg: vi.fn(async (alias: string) => ({ alias })),
  makeConn: vi.fn(),
}));

/** What each run handed the engine, and what the engine does with it. */
const engine = vi.hoisted(() => ({
  deps: [] as SyncOrchestratorDeps[],
  run: undefined as
    | undefined
    | ((deps: SyncOrchestratorDeps, config: SyncConfig) => Promise<SyncExecutionResult>),
}));
vi.mock('../src/modules/sync/SyncOrchestrator.js', () => ({
  SyncOrchestrator: vi.fn(function (this: unknown, deps: SyncOrchestratorDeps) {
    engine.deps.push(deps);
    return {
      execute: (config: SyncConfig) => {
        if (!engine.run) throw new Error('no engine run set');
        return engine.run(deps, config);
      },
    };
  }),
}));

import { loadOrg, makeConn } from './sfSession.js';
import { main, savedConfigStore } from './sandforge-sync.js';

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const argv = (...args: string[]): string[] => ['node', 'sandforge-sync.ts', ...args];

/** A delta configuration of accounts that copies their files, as the panel saves one. */
const SAVED = {
  id: 'cfg-accounts',
  name: 'Accounts',
  description: '',
  sourceOrgId: '00D000000000001AAA',
  targetOrgId: '00D000000000002AAA',
  direction: 'source_to_target',
  mode: 'delta',
  objects: [
    {
      objectApiName: 'Account',
      operation: 'upsert',
      externalIdField: 'Ext_Id__c',
      fieldMappings: [],
      transformRules: [],
      excludedFields: [],
      addOnFields: [],
      insertOrder: 0,
    },
  ],
  conflictStrategy: 'source_wins',
  enableRollback: false,
  files: { maxFileSizeMB: 10, maxRunMB: 100 },
};

/** A run that wrote one account, as the engine answers it. */
function answered(config: SyncConfig): SyncExecutionResult {
  return {
    configId: config.id,
    operationId: 'op-1',
    status: 'success',
    objectResults: [],
    totalProcessed: 1,
    totalSuccess: 1,
    totalFailed: 0,
    totalSkipped: 0,
    duration: 10,
    timestamp: new Date().toISOString(),
  };
}

describe('sandforge-sync --config-file', () => {
  let dir: string;
  let file: string;
  let store: string;
  let stdout: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-saved-'));
    file = join(dir, 'accounts.json');
    store = join(dir, 'state');
    writeFileSync(file, JSON.stringify(SAVED));
    engine.deps = [];
    vi.mocked(makeConn).mockClear();
    vi.mocked(makeConn).mockReturnValue({
      query: vi.fn(async () => ({
        records: [{ Id: '00D000000000002AAA', IsSandbox: true }],
        totalSize: 1,
      })),
      queryMore: vi.fn(),
    } as unknown as Connection);
    stdout = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      stdout += chunk;
      return true;
    }) as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  const run = (): Promise<void> =>
    main(
      argv('--config-file', file, '--store', store, '--source', 'SRC', '--target', 'TGT', '--json'),
    );

  it('keeps the watermarks and copied files of a run in the store, where the next run reads them', async () => {
    const watermark = {
      sourceOrgId: 'SRC',
      targetOrgId: 'TGT',
      objectApiName: 'Account',
      watermark: '2026-10-14T08:00:00.000Z',
      fingerprint: 'a'.repeat(64),
      recordedAt: '2026-10-14T08:01:00.000Z',
    };
    const file1 = {
      sourceOrgId: 'SRC',
      targetOrgId: 'TGT',
      objectApiName: 'Account',
      kind: 'document' as const,
      sourceId: fakeId('069', 1),
      targetId: fakeId('069', 9),
      linked: [fakeId('001', 9)],
      copiedAt: '2026-10-14T08:01:00.000Z',
    };
    const seen: unknown[] = [];
    engine.run = async (deps, config) => {
      // What the engine finds of the configuration's earlier runs.
      seen.push({
        delta: deps.deltaStore?.load(config.id),
        files: deps.files?.store.load(config.id),
        reads: deps.deltaReads !== undefined,
      });
      deps.deltaStore?.record(config.id, watermark);
      deps.files?.store.record(config.id, file1);
      deps.creations?.note('Account', [fakeId('001', 9)]);
      return answered(config);
    };

    await run();
    expect(JSON.parse(stdout)).toMatchObject({
      configId: 'cfg-accounts',
      created: { objects: [{ objectApiName: 'Account', ids: [fakeId('001', 9)] }] },
    });

    stdout = '';
    await run();

    // Beside the alias, the id the target says: another alias of it finds them too.
    const target = { targetOrganizationId: '00D000000000002AAA' };
    expect(seen).toEqual([
      { delta: { kind: 'none' }, files: { kind: 'none' }, reads: true },
      {
        delta: { kind: 'stored', state: { version: 1, entries: [{ ...watermark, ...target }] } },
        files: { kind: 'stored', map: { version: 1, entries: [{ ...file1, ...target }] } },
        reads: true,
      },
    ]);
    // Kept as the panel keeps a saved configuration, between the orgs of the line.
    expect(savedConfigStore(store).load('cfg-accounts')).toMatchObject({
      sourceOrgId: 'SRC',
      targetOrgId: 'TGT',
      mode: 'delta',
    });
  });

  it('tells the engine who the run writes as, which a run settled by date holds the changes of its target to', async () => {
    const identity = vi.fn(async () => ({ user_id: fakeId('005', 1) }));
    Object.assign(vi.mocked(makeConn)('any' as never), { identity });
    let said: string | undefined;
    engine.run = async (deps, config) => {
      said = await deps.runUser?.();
      return answered(config);
    };

    await run();

    expect(said).toBe(fakeId('005', 1));
    // The one read its file takes it from.
    expect(identity).toHaveBeenCalledTimes(1);
  });

  /** Both connections, the target saying what it is, as `typeTarget` asks it. */
  function orgSays(org: { IsSandbox: boolean; OrganizationType?: string }) {
    const destroy = vi.fn(async (ids: string[]) => ids.map((id) => ({ id, success: true })));
    const sobject = vi.fn(() => ({ destroy }));
    vi.mocked(makeConn).mockReturnValue({
      query: vi.fn(async (soql: string) => ({
        records: [
          soql.includes('OrganizationType')
            ? { OrganizationType: org.OrganizationType }
            : { Id: '00D000000000002AAA', IsSandbox: org.IsSandbox },
        ],
        totalSize: 1,
      })),
      queryMore: vi.fn(),
      sobject,
    } as unknown as Connection);
    return { destroy, sobject };
  }

  it('replaces a changed attachment on a sandbox, deleting its earlier copy as the panel does', async () => {
    const { destroy, sobject } = orgSays({ IsSandbox: true });
    engine.run = async (_deps, config) => answered(config);

    await run();

    const deleteFromTarget = engine.deps[0].files?.deleteFromTarget;
    expect(deleteFromTarget).toBeDefined();
    await expect(deleteFromTarget?.('Attachment', [fakeId('00P', 1)])).resolves.toEqual([
      { id: fakeId('00P', 1), success: true, errors: [] },
    ]);
    expect(sobject).toHaveBeenCalledWith('Attachment');
    expect(destroy).toHaveBeenCalledWith([fakeId('00P', 1)]);
  });

  it('replaces a changed attachment in a Developer Edition, which holds nobody’s business, as on a sandbox', async () => {
    orgSays({ IsSandbox: false, OrganizationType: 'Developer Edition' });
    engine.run = async (_deps, config) => answered(config);

    await run();

    expect(engine.deps[0].files?.deleteFromTarget).toBeDefined();
  });

  it('writes nothing to a production org, refused before its run reaches the engine, as the clone is', async () => {
    // The gate's policy for a command line never read the type it was
    // handed: a production target took the run's inserts and updates, and
    // --remove, which refuses such an org, could not take them back.
    orgSays({ IsSandbox: false, OrganizationType: 'Enterprise Edition' });
    engine.run = async (_deps, config) => answered(config);
    let stderr = '';
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
      stderr += chunk;
      return true;
    }) as never);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);

    await expect(run()).rejects.toThrow('exit 1');

    expect(engine.deps).toEqual([]);
    expect(stderr).toContain(
      'TGT is a production org (its Organization record says IsSandbox false, edition ' +
        'Enterprise Edition): sandforge sync writes to sandboxes and Developer Edition orgs only. ' +
        'Nothing was written',
    );
    expect(stdout).toBe('');
  });

  it("lists a French target's validation rules with their field by its API name, as the panel does", async () => {
    const tooling = vi.fn(async (soql: string) => ({
      done: true,
      totalSize: 1,
      records: soql.includes('FROM FieldDefinition')
        ? [{ QualifiedApiName: 'Email', Label: 'Adresse e-mail' }]
        : [
            {
              ValidationName: 'Email_Required',
              ErrorMessage: 'Un e-mail est requis.',
              // As a French org answers it: the field's label.
              ErrorDisplayField: 'Adresse e-mail',
              EntityDefinition: { QualifiedApiName: 'Contact' },
            },
          ],
    }));
    vi.mocked(makeConn).mockReturnValue({
      query: vi.fn(async () => ({
        records: [{ Id: '00D000000000002AAA', IsSandbox: true }],
        totalSize: 1,
      })),
      queryMore: vi.fn(),
      tooling: { query: tooling, queryMore: vi.fn() },
    } as unknown as Connection);
    engine.run = async (_deps, config) => answered(config);

    await run();

    await expect(engine.deps[0].readValidationRules?.(['Contact'])).resolves.toEqual([
      {
        objectApiName: 'Contact',
        name: 'Email_Required',
        message: 'Un e-mail est requis.',
        field: 'Email',
      },
    ]);
  });

  it('reads each rule formula on the target, and marks a rule that refuses only a change', async () => {
    vi.mocked(makeConn).mockReturnValue({
      query: vi.fn(async () => ({
        records: [{ Id: '00D000000000002AAA', IsSandbox: true }],
        totalSize: 1,
      })),
      queryMore: vi.fn(),
      version: '66.0',
      request: vi.fn(async () => ({
        compositeResponse: [
          {
            referenceId: 'q0',
            httpStatusCode: 200,
            body: {
              records: [
                { Metadata: { errorConditionFormula: 'AND(NOT(ISNEW()), ISBLANK(Email))' } },
              ],
            },
          },
        ],
      })),
      tooling: {
        query: vi.fn(async (soql: string) => ({
          done: true,
          totalSize: 1,
          records: soql.includes('FROM FieldDefinition')
            ? []
            : [
                {
                  Id: '03d000000000001AAA',
                  ValidationName: 'Locked_Once_Created',
                  ErrorMessage: 'Locked.',
                  EntityDefinition: { QualifiedApiName: 'Contact' },
                },
              ],
        })),
        queryMore: vi.fn(),
      },
    } as unknown as Connection);
    engine.run = async (_deps, config) => answered(config);

    await run();

    // With the fields its formula reads, which name a rule that reads an
    // email or a phone the run writes unreachable.
    await expect(engine.deps[0].readValidationRules?.(['Contact'])).resolves.toEqual([
      {
        objectApiName: 'Contact',
        name: 'Locked_Once_Created',
        message: 'Locked.',
        onChangeOnly: true,
        reads: ['Email'],
      },
    ]);
  });

  it('lists no rule a custom permission of the user it writes as lifts, as the panel does', async () => {
    vi.mocked(makeConn).mockReturnValue({
      query: vi.fn(async (soql: string) => ({
        done: true,
        records: soql.includes('FROM UserSetupEntityAccess')
          ? [{ DeveloperName: 'Skip_Rules', NamespacePrefix: null }]
          : [{ Id: '00D000000000002AAA', IsSandbox: true }],
        totalSize: 1,
      })),
      queryMore: vi.fn(),
      version: '66.0',
      request: vi.fn(async () => ({
        compositeResponse: [
          {
            referenceId: 'q0',
            httpStatusCode: 200,
            body: {
              records: [
                {
                  Metadata: {
                    errorConditionFormula: 'AND(NOT($Permission.Skip_Rules), ISBLANK(Email))',
                  },
                },
              ],
            },
          },
        ],
      })),
      tooling: {
        query: vi.fn(async (soql: string) => ({
          done: true,
          totalSize: 1,
          records: soql.includes('FROM FieldDefinition')
            ? []
            : [
                {
                  Id: '03d000000000001AAA',
                  ValidationName: 'Email_Required',
                  ErrorMessage: 'Give an email.',
                  EntityDefinition: { QualifiedApiName: 'Contact' },
                },
              ],
        })),
        queryMore: vi.fn(),
      },
    } as unknown as Connection);
    engine.run = async (_deps, config) => answered(config);

    await run();

    await expect(engine.deps[0].readValidationRules?.(['Contact'])).resolves.toEqual([]);
  });

  it('keeps in the store which record of the target each record a run wrote became, for the next run', async () => {
    const orgs = { sourceOrgId: 'SRC', targetOrgId: 'TGT' };
    const seen: Array<ReadonlyMap<string, string> | null | undefined> = [];
    engine.run = async (deps, config) => {
      seen.push(await deps.idMap?.load(config.id, orgs));
      await deps.idMap?.record(config.id, orgs, 'Account', [[fakeId('001', 1), fakeId('001', 9)]]);
      return answered(config);
    };

    await run();
    await run();

    expect(seen).toEqual([new Map(), new Map([[fakeId('001', 1).slice(0, 15), fakeId('001', 9)]])]);
  });

  it('says, of a second run, linked the records an earlier run linked to those the target held, and copied those it copied', async () => {
    // Live, a second run said "1 already copied by an earlier run" of an
    // account the first had linked to one the target held.
    engine.run = async (_deps, config) => ({
      ...answered(config),
      objectResults: [
        {
          objectApiName: 'Account',
          operation: 'upsert',
          processed: 0,
          success: 0,
          failed: 0,
          skipped: 3,
          conflictCount: 0,
          errors: [],
          alreadyCopied: 2,
          alreadyLinked: 1,
        },
      ],
    });

    await main(argv('--config-file', file, '--store', store, '--source', 'SRC', '--target', 'TGT'));

    expect(stdout).toContain(
      '      2 already copied by an earlier run of this configuration, left as they are\n' +
        '      1 already linked by an earlier run of this configuration to records the target ' +
        'held, left as they are\n',
    );
  });

  it('says, of a run that anonymizes, that the records an earlier run copied were not', async () => {
    const copied = {
      objectApiName: 'Account',
      operation: 'upsert' as const,
      processed: 0,
      success: 0,
      failed: 0,
      skipped: 2,
      conflictCount: 0,
      errors: [],
      alreadyCopied: 2,
    };
    engine.run = async (_deps, config) => ({ ...answered(config), objectResults: [copied] });
    const again = ['--config-file', file, '--store', store, '--source', 'SRC', '--target', 'TGT'];
    const left =
      '      2 already copied by an earlier run of this configuration, left as they are\n      ' +
      "not anonymized by this run: if that earlier run did not anonymize, they keep the source's " +
      'personal data, and if it ran in SandForge 1.95 or earlier, what a name such as an ' +
      "opportunity's holds of it; delete what that run created and run this again, or mask " +
      'them in the target with Data operations\n';

    await main(argv(...again));
    expect(stdout).not.toContain('not anonymized by this run');

    vi.stubEnv('SANDFORGE_FROZEN_SALT', 'a-salt-of-thirty-two-characters-or-more');
    await main(argv(...again, '--anonymize-everything'));
    expect(stdout).toContain(left);
  });

  it('says the texts an earlier run left out and this one read past, with what writes them', async () => {
    engine.run = async (_deps, config) => ({
      ...answered(config),
      objectResults: [
        {
          objectApiName: 'Account',
          operation: 'upsert',
          processed: 0,
          success: 0,
          failed: 0,
          skipped: 0,
          conflictCount: 0,
          errors: [],
          delta: {
            read: 'delta',
            changed: 0,
            deletionsChecked: false,
            deleted: 0,
            deleteFailed: 0,
            textsOwed: { since: '2026-10-14T08:01:00.000Z', names: ['Contact'] },
          },
        },
      ],
    });

    await main(argv('--config-file', file, '--store', store, '--source', 'SRC', '--target', 'TGT'));

    expect(stdout).toContain(
      '\n  texts of Account that may say a name of Contact are not written since ' +
        '2026-10-14T08:01:00.000Z',
    );
    expect(stdout).toContain('or its mode set to full\n');
  });

  it('dates in its summary when the run first wrote, an update before its first creation included', async () => {
    // The sweep of its removal starts there: the tasks the target's flows
    // opened on what it updated first were left out of a window that began
    // at its first creation.
    const ACCOUNT = fakeId('001', 1);
    const CONTACT = fakeId('003', 1);
    vi.mocked(makeConn).mockReturnValue({
      query: vi.fn(async () => ({
        records: [{ Id: '00D000000000002AAA', IsSandbox: true }],
        totalSize: 1,
      })),
      queryMore: vi.fn(),
      sobject: () => ({
        update: vi.fn(async (rows: Array<{ Id: string }>) =>
          rows.map((row) => ({ id: row.Id, success: true, errors: [] })),
        ),
      }),
    } as unknown as Connection);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      engine.run = async (deps, config) => {
        vi.setSystemTime(new Date('2026-10-14T08:00:02.000Z'));
        // The writer's first call: an update of a record the target held.
        await deps.dataSync.setLookups(
          { objectApiName: 'Account', batchSize: 200 },
          [{ id: ACCOUNT, field: 'ParentId', parent: fakeId('001', 2) }],
          {
            targetOf: () => fakeId('001', 3),
            refusedObjectOf: () => undefined,
          } as unknown as Parameters<typeof deps.dataSync.setLookups>[2],
          false,
        );
        vi.setSystemTime(new Date('2026-10-14T08:00:09.000Z'));
        deps.creations?.note('Contact', [CONTACT]);
        return answered(config);
      };

      await main(argv('--source', 'SRC', '--target', 'TGT', '--object', 'Account', '--json'));
    } finally {
      vi.useRealTimers();
    }

    expect(JSON.parse(stdout).created).toMatchObject({
      firstWrittenAt: '2026-10-14T08:00:02.000Z',
      lastWrittenAt: '2026-10-14T08:00:09.000Z',
      objects: [{ objectApiName: 'Contact', ids: [CONTACT] }],
    });
  });

  it('keeps nothing for a run of the objects of the line, which is never run again', async () => {
    engine.run = async (_deps, config) => answered(config);

    await main(argv('--source', 'SRC', '--target', 'TGT', '--object', 'Account', '--json'));

    expect(engine.deps[0].deltaStore).toBeUndefined();
    expect(engine.deps[0].deltaReads).toBeUndefined();
    expect(engine.deps[0].idMap).toBeUndefined();
    expect(JSON.parse(stdout).configId).toBeUndefined();
  });

  it('refuses a configuration the panel would refuse, before any org is contacted', async () => {
    writeFileSync(file, JSON.stringify({ ...SAVED, conflictStrategy: 'manual' }));
    let stderr = '';
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
      stderr += chunk;
      return true;
    }) as never);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);

    await expect(run()).rejects.toThrow('exit 2');

    expect(stderr).toContain('conflictStrategy: Manual conflict review is not available');
    expect(makeConn).not.toHaveBeenCalled();
  });

  it('refuses a file whose match key its checks refuse, exit 2, the exit its help gives a file that does not hold', async () => {
    const [account] = SAVED.objects;
    writeFileSync(
      file,
      JSON.stringify({ ...SAVED, objects: [{ ...account, matchKey: ['Name'] }] }),
    );
    let stderr = '';
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
      stderr += chunk;
      return true;
    }) as never);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    vi.mocked(loadOrg).mockClear();

    await expect(run()).rejects.toThrow('exit 2');

    expect(stderr).toContain('keep one key or the other');
    expect(loadOrg).not.toHaveBeenCalled();

    stdout = '';
    await expect(main(argv('--help'))).rejects.toThrow('exit 0');
    const exits = stdout.slice(stdout.indexOf('Exit codes')).replace(/\s+/g, ' ');
    expect(exits).toContain(
      '2 a bad command line, a --config-file that cannot be read or holds no configuration ' +
        'a run takes',
    );
    expect(stdout.replace(/\s+/g, ' ')).toContain(
      'A file that cannot be read, or that these checks refuse, is refused before any org is ' +
        'reached, exit 2.',
    );
  });

  it('refuses a transform rule that names no field, exit 1, before any org is contacted', async () => {
    // Run on every field, an Uppercase with no field upper-cased the records'
    // RecordTypeId with their names.
    const [account] = SAVED.objects;
    writeFileSync(
      file,
      JSON.stringify({
        ...SAVED,
        objects: [{ ...account, transformRules: [{ type: 'uppercase', config: {} }] }],
      }),
    );
    let stderr = '';
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
      stderr += chunk;
      return true;
    }) as never);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    engine.run = async (_deps, config) => answered(config);
    vi.mocked(loadOrg).mockClear();

    await expect(run()).rejects.toThrow('exit 1');

    expect(stderr).toBe(
      `--config-file ${file}: The rule Uppercase on Account names no field: open the ` +
        'configuration and pick its field. Without one it would change every field of every ' +
        'record, record types and lookups among them. Nothing was read or written.\n',
    );
    expect(loadOrg).not.toHaveBeenCalled();
    expect(makeConn).not.toHaveBeenCalled();
    expect(engine.deps).toEqual([]);
    // Not kept in its store either: nothing of it runs.
    expect(savedConfigStore(store).load('cfg-accounts')).toBeUndefined();
  });

  it('refuses a Regex replace whose pattern is no regular expression, exit 2, naming it, before any org is contacted', async () => {
    // Run, it threw JavaScript's own SyntaxError at the first record.
    const [account] = SAVED.objects;
    writeFileSync(
      file,
      JSON.stringify({
        ...SAVED,
        objects: [
          {
            ...account,
            transformRules: [{ type: 'regex_replace', field: 'Name', config: { regex: '[a-' } }],
          },
        ],
      }),
    );
    let stderr = '';
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
      stderr += chunk;
      return true;
    }) as never);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    vi.mocked(loadOrg).mockClear();

    await expect(run()).rejects.toThrow('exit 2');

    expect(stderr).toContain(
      'objects.0: The rule Regex replace on Account.Name, "[a-" (Unterminated character ' +
        'class) has a pattern that is no regular expression',
    );
    expect(loadOrg).not.toHaveBeenCalled();
    expect(makeConn).not.toHaveBeenCalled();
    expect(savedConfigStore(store).load('cfg-accounts')).toBeUndefined();
  });

  it('runs the same configuration once its rule names the field', async () => {
    const [account] = SAVED.objects;
    writeFileSync(
      file,
      JSON.stringify({
        ...SAVED,
        objects: [
          { ...account, transformRules: [{ type: 'uppercase', field: 'Name', config: {} }] },
        ],
      }),
    );
    const given: SyncConfig[] = [];
    engine.run = async (_deps, config) => {
      given.push(config);
      return answered(config);
    };

    await run();

    expect(given.map((config) => config.objects[0].transformRules)).toEqual([
      [{ type: 'uppercase', field: 'Name', config: {} }],
    ]);
  });
});
