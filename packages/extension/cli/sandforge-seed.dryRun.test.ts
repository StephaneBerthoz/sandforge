import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', () => ({
  loadOrg: vi.fn(async (alias: string) => ({ alias })),
  makeConn: vi.fn(),
}));
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(() => ({
    read: async () => ({ objectsRead: [], objects: [], unread: [] }),
  })),
}));

import { keepStagingMark } from '../src/modules/checkpoint/stagingMarks.js';
import { loadOrg, makeConn } from './sfSession.js';
import { main, parseArgs } from './sandforge-seed.js';
import { commandOf } from './invocation.js';
import { readThroughWords } from './mcpRunWouldBeRefused.js';

/*
 * A seed's dry run types the org a real run would write to, as the real run
 * does before anything else: it read a production org and answered as if a
 * real run would go, exit 0 and nothing under `wouldBeRefused`, and the real
 * run after it was refused before its first read. It reads a production org
 * all the same, which only reads; an org that will not say what it is
 * refuses it as it refuses the real run.
 */

const TARGET_ID = '00D000000000002AAA';

/** Asset, as the fake org describes it: a name to fill, nothing else required. */
const ASSET = {
  name: 'Asset',
  createable: true,
  recordTypeInfos: [],
  fields: [
    { name: 'Id', type: 'id', createable: false, nillable: false, length: 18 },
    { name: 'Name', type: 'string', createable: true, nillable: false, length: 80 },
  ].map((f) => ({ referenceTo: [], defaultedOnCreate: false, picklistValues: [], ...f })),
};

/**
 * An org that describes Asset — as `described` says it, when given —, holds
 * nothing, and says of itself `kind`, or fails the read of its Organization
 * record with `failure`. Every write it is sent is counted.
 */
function fakeOrg(kind: Record<string, unknown>, failure?: Error, described: typeof ASSET = ASSET) {
  const writes: unknown[] = [];
  const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
  const conn = {
    sobject: () => ({
      describe: async () => described,
      create: async (sent: unknown[]) => {
        writes.push(sent);
        return [];
      },
    }),
    describe: async () => described,
    describeGlobal: async () => ({ sobjects: [{ name: described.name, createable: true }] }),
    query: async (soql: string) => {
      if (!soql.includes('FROM Organization')) return page([]);
      if (failure) throw failure;
      return page([{ Id: TARGET_ID, ...kind }]);
    },
    tooling: { query: async () => page([]) },
    request: async () => ({}),
  };
  vi.mocked(makeConn).mockReturnValue(conn as unknown as Connection);
  return { writes };
}

/** An object of the org's own, numbered by the org, with these fields beside its name. */
const own = (...fields: Array<{ name: string; type: string }>): typeof ASSET => ({
  ...ASSET,
  name: 'Ledger__c',
  fields: [
    { ...ASSET.fields[1], createable: false },
    ...fields.map((f) => ({ ...ASSET.fields[1], nillable: true, length: 0, ...f })),
  ],
});

/** A run of `count` assets into TGT, with `extra` flags. */
const many = (count: number, ...extra: string[]): string[] => [
  ...argv()
    .filter((word) => word !== '--dry-run')
    .map((word) => (word === 'Asset:10' ? `Asset:${count}` : word)),
  ...extra,
];

/** A dry run of ten assets into TGT, with `extra` flags. */
const argv = (...extra: string[]): string[] => argvOf('Asset', ...extra);

const argvOf = (object: string, ...extra: string[]): string[] => [
  'node',
  'sandforge-seed.ts',
  '--target',
  'TGT',
  '--object',
  `${object}:10`,
  '--locale',
  'en_US',
  '--seed',
  '7',
  '--dry-run',
  ...extra,
];

const PRODUCTION =
  'TGT is a production org (its Organization record says IsSandbox false, edition ' +
  'Enterprise Edition): sandforge seed writes to sandboxes and Developer Edition orgs only. ' +
  'Nothing was written; --dry-run, which only reads, runs against it.';

describe('a seed’s dry run against the org a real run would write to', () => {
  let stdout: string;
  let stderr: string;

  beforeEach(() => {
    stdout = '';
    stderr = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr += String(chunk);
      return true;
    });
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  it('gives PRODUCTION_TARGET under wouldBeRefused for a production org, which it reads all the same, exit 1 as the run it refuses', async () => {
    const org = fakeOrg({ IsSandbox: false, OrganizationType: 'Enterprise Edition' });

    await main(argv('--json'));

    const summary = JSON.parse(stdout) as {
      dryRun: boolean;
      wouldBeRefused?: string[];
      wouldBeRefusedCodes?: string[];
    };
    expect(summary.dryRun).toBe(true);
    expect(summary.wouldBeRefusedCodes?.[0]).toBe('PRODUCTION_TARGET');
    expect(summary.wouldBeRefused?.[0]).toBe(PRODUCTION);
    expect(stderr).toContain(`a real run would be refused (PRODUCTION_TARGET): ${PRODUCTION}`);
    expect(process.exitCode).toBe(1);
    expect(org.writes).toEqual([]);
  });

  it('says it on its lines without --json, before what it would write', async () => {
    fakeOrg({ IsSandbox: false, OrganizationType: 'Enterprise Edition' });

    await main(argv());

    expect(stdout).toContain(`a real run would be refused (PRODUCTION_TARGET): ${PRODUCTION}`);
    expect(stdout).toContain('[dry-run] Asset: 10 record(s) (REST)');
  });

  it('says nothing of it for a sandbox or a Developer Edition org', async () => {
    for (const kind of [
      { IsSandbox: true },
      { IsSandbox: false, OrganizationType: 'Developer Edition' },
    ]) {
      stdout = '';
      fakeOrg(kind);

      await main(argv('--json'));

      expect(JSON.parse(stdout)).not.toHaveProperty('wouldBeRefusedCodes');
    }
  });

  it('fills optional fields of an object that requires none, and says so', async () => {
    fakeOrg({ IsSandbox: true }, undefined, own({ name: 'Due__c', type: 'date' }));

    await main(argvOf('Ledger__c'));

    expect(stdout).toContain('Ledger__c: Due__c (none is required: optional fields filled)');
    expect(stdout).toContain('[dry-run] Ledger__c: 10 record(s) (REST)');
  });

  it('refuses an object it can draw no field of, naming the template file and the relation', async () => {
    const org = fakeOrg({ IsSandbox: true }, undefined, own({ name: 'Body__c', type: 'base64' }));
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);

    await expect(main(argvOf('Ledger__c'))).rejects.toThrow('exit 2');

    expect(stderr).toContain('--object Ledger__c: the org requires none of its fields');
    expect(stderr).toContain('--template-file');
    expect(org.writes).toEqual([]);
  });

  it('is refused, as the real run is, for an org that will not say what it is, under ORG_UNTYPED, exit 1', async () => {
    const org = fakeOrg({}, new Error('socket hang up'));
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);

    await expect(main(argv('--json'))).rejects.toThrow('exit 1');

    expect(stderr).toContain(
      'refused (ORG_UNTYPED): TGT did not answer (socket hang up), and sandforge ' +
        'seed writes to no org it cannot tell from a production one. Run the command again once ' +
        'it answers. Nothing was written.',
    );
    expect(JSON.parse(stdout)).toMatchObject({
      tool: 'sandforge-seed',
      dryRun: true,
      refused: { code: 'ORG_UNTYPED' },
    });
    expect(org.writes).toEqual([]);
  });
});

describe('a seed of a sandbox marked Staging', () => {
  let stdout: string;

  beforeEach(async () => {
    stdout = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    await keepStagingMark(TARGET_ID, true);
  });

  afterEach(async () => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
    await keepStagingMark(TARGET_ID, false);
  });

  const UNCONFIRMED =
    'TGT is a sandbox marked Staging, which may hold real data. SandForge asks before a seed ' +
    'writes more than 10,000 records there. Seed refused; give --accept-staging to run it all ' +
    'the same. No record was written.';

  it('is refused past 10,000 records where nobody answers, nothing written, and its dry run says so', async () => {
    const org = fakeOrg({ IsSandbox: true });

    await expect(main(many(10_001, '--json'))).rejects.toThrow(
      `refused (STAGING_UNCONFIRMED): ${UNCONFIRMED}`,
    );

    expect(org.writes).toEqual([]);

    stdout = '';
    await main(many(10_001, '--json', '--dry-run'));

    expect(JSON.parse(stdout)).toMatchObject({
      dryRun: true,
      wouldBeRefused: [UNCONFIRMED],
      wouldBeRefusedCodes: ['STAGING_UNCONFIRMED'],
    });
    expect(process.exitCode).toBe(1);
  });

  it('says nothing of it up to 10,000 records, nor once the line accepts it', async () => {
    fakeOrg({ IsSandbox: true });

    for (const line of [
      many(10_000, '--json', '--dry-run'),
      many(10_001, '--json', '--dry-run', '--accept-staging'),
    ]) {
      stdout = '';
      await main(line);

      expect(JSON.parse(stdout)).not.toHaveProperty('wouldBeRefusedCodes');
    }
  });
});

describe('what a seed’s dry run ends on', () => {
  let stdout: string;
  let stderr: string;

  beforeEach(() => {
    stdout = '';
    stderr = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr += String(chunk);
      return true;
    });
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  /** The words of the line the verdict gives to run, after its command. */
  const lineToRun = (said: string): string[] => {
    const at = said.indexOf(`  ${commandOf('seed')} `);
    expect(at).toBeGreaterThan(-1);
    return said
      .slice(at + commandOf('seed').length + 3)
      .trimEnd()
      .split(' ');
  };

  it('says nothing was written, what a real run would create, and the line that runs it', async () => {
    fakeOrg({ IsSandbox: true });

    await main(argv());

    const lines = stdout.trimEnd().split('\n');
    expect(lines.slice(-4)).toEqual([
      'Dry run: nothing was written to TGT.',
      'Would create 10 records in 1 object (Asset 10).',
      'A real run would go. To run it:',
      `  ${commandOf('seed')} --target TGT --object Asset:10 --locale en_US --seed 7`,
    ]);
    // The line reads as the dry run's, but for the dry run itself.
    const dry = parseArgs(argv());
    expect(parseArgs(['node', 'sandforge-seed.ts', ...lineToRun(stdout)])).toEqual({
      ...dry,
      dryRun: false,
    });
  });

  it('names the seed it drew in the line, so that the run draws what the dry run counted', async () => {
    fakeOrg({ IsSandbox: true });
    const typed = argv().filter((word, i, all) => word !== '--seed' && all[i - 1] !== '--seed');

    await main(typed);

    const drawn = /seed: (\d+) {2}\(--seed/.exec(stdout)?.[1];
    expect(drawn).toBeDefined();
    const words = lineToRun(stdout);
    expect(words.slice(-2)).toEqual(['--seed', drawn]);
    expect(parseArgs(['node', 'sandforge-seed.ts', ...words])).toEqual({
      ...parseArgs(typed),
      dryRun: false,
      seed: Number(drawn),
    });
  });

  it('never says a dry run created a record', async () => {
    fakeOrg({ IsSandbox: true });

    await main(argv());

    expect(stdout).toContain('would create: 10 (dry run, nothing written)');
    expect(stdout).toContain('  Asset: 10 would be created');
    expect(stdout).not.toMatch(/\bcreated: \d|\d+ created\b/);
  });

  it('gives no line to run when a real run would be refused, but each reason under its code', async () => {
    fakeOrg({ IsSandbox: false, OrganizationType: 'Enterprise Edition' });

    await main(argv());

    const lines = stdout.trimEnd().split('\n');
    expect(lines.slice(-2)).toEqual([
      'A real run would be refused, 1 reason:',
      `  PRODUCTION_TARGET: ${PRODUCTION}`,
    ]);
    expect(stdout).not.toContain('To run it');
  });

  it('gives no line to run when it failed as a real run would, on a template that does not hold', async () => {
    // A template file that names no field of Asset: it fails validation, as a real run's would.
    const org = fakeOrg({ IsSandbox: true });
    const dir = mkdtempSync(join(tmpdir(), 'sf-seed-dry-run-'));
    const file = join(dir, 'assets.json');
    const template = {
      name: 'Assets',
      description: '',
      strategy: 'faker',
      objects: [
        {
          objectApiName: 'Asset',
          recordCount: 10,
          fieldRules: [],
          excludedFields: [],
          insertOrder: 0,
        },
      ],
      tags: [],
    };
    writeFileSync(file, JSON.stringify(template));

    try {
      await main([
        'node',
        'sandforge-seed.ts',
        '--target',
        'TGT',
        '--template-file',
        file,
        '--dry-run',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    expect(stdout).toContain('status:  failure');
    expect(stdout.trimEnd().split('\n').slice(-3)).toEqual([
      'Dry run: nothing was written to TGT.',
      'Would create no record.',
      'A real run would fail too: fix what the lines above name, then run the dry run again.',
    ]);
    expect(stdout).not.toContain('To run it');
    expect(process.exitCode).toBe(1);
    expect(org.writes).toEqual([]);
  });

  it('says it last on stderr under --json, stdout holding the summary alone', async () => {
    fakeOrg({ IsSandbox: true });

    await main(argv('--json'));

    expect(JSON.parse(stdout)).toMatchObject({
      tool: 'sandforge-seed',
      dryRun: true,
      wouldCreate: 10,
    });
    expect(stderr.trimEnd().split('\n').at(-1)).toBe(
      `  ${commandOf('seed')} --target TGT --object Asset:10 --locale en_US --seed 7 --json`,
    );
  });

  it('says none of it when an environment relays its lines, whose reader runs the environment', async () => {
    fakeOrg({ IsSandbox: true });
    vi.stubEnv('SANDFORGE_RELAYED_BY', 'sandforge env plan');

    try {
      await main(argv());
    } finally {
      vi.unstubAllEnvs();
    }

    expect(stdout).not.toContain('Dry run: nothing was written');
    expect(stdout).toContain('done in');
  });
});

describe('a template id that names no built-in template', () => {
  it('is refused before any org is reached, exit 2, with the ids there are', async () => {
    let stderr = '';
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr += String(chunk);
      return true;
    });
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    vi.mocked(loadOrg).mockClear();

    try {
      await expect(
        main(['node', 'sandforge-seed.ts', '--target', 'TGT', '--template', 'nope', '--dry-run']),
      ).rejects.toThrow('exit 2');
    } finally {
      vi.restoreAllMocks();
    }

    expect(loadOrg).not.toHaveBeenCalled();
    expect(stderr).toMatch(/^No template "nope"\. There is: .*\bprebuilt-minimal-demo\b/m);
  });
});

describe('a dry run whose records leave empty a field the org requires', () => {
  let dir: string;
  let stdout: string;
  let stderr: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sf-seed-required-'));
    stdout = '';
    stderr = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr += String(chunk);
      return true;
    });
    fakeOrg({ IsSandbox: true });
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  /** A dry run of a template of these entries of Asset, each with the config of its rule on Name. */
  const dryRunOf = (entries: Array<Record<string, unknown>>, ...extra: string[]): string[] => {
    const file = join(dir, 'assets.json');
    writeFileSync(
      file,
      JSON.stringify({
        name: 'Assets',
        strategy: 'template',
        objects: entries.map((config, insertOrder) => ({
          objectApiName: 'Asset',
          recordCount: 3,
          fieldRules: [{ fieldApiName: 'Name', ruleType: 'static', config }],
          excludedFields: [],
          insertOrder,
        })),
      }),
    );
    return [
      ...['node', 'sandforge-seed.ts', '--target', 'TGT', '--template-file', file],
      ...['--locale', 'en_US', '--seed', '7', '--dry-run', ...extra],
    ];
  };

  it('says the field, counts the records that would be refused, and ends on 1 as the run would', async () => {
    await main(dryRunOf([{}]));

    expect(stdout).toContain('Asset: 0 would be created, 3 would fail');
    expect(stdout).toContain('3 × REQUIRED_FIELD_MISSING (Name)');
    expect(stdout).toContain('REQUIRED_FIELD_MISSING: Required fields would stay empty: [Name]');
    expect(stdout).toContain('Would create no record. 3 records would fail, as said above.');
    expect(stdout).not.toContain('A real run would go');
    expect(process.exitCode).toBe(1);
  });

  it('is a report to an assistant that asked for it, and no failure of the call', async () => {
    const line = dryRunOf([{}], '--json');

    await main(line);

    const run = { script: 'sandforge-seed', args: line.slice(2) };
    expect(process.exitCode).toBe(1);
    expect(readThroughWords(run, 1, JSON.parse(stdout))).toContain('would fail');
  });

  it('counts each when some would go in, and ends on 3 where a partial run fails the job', async () => {
    await main(dryRunOf([{ staticValue: 'Pump' }, {}], '--json', '--fail-on-partial'));

    const summary = JSON.parse(stdout) as {
      wouldCreate: number;
      result: { status: string; objectResults: Array<Record<string, unknown>> };
    };
    expect(summary.wouldCreate).toBe(3);
    expect(summary.result.status).toBe('partial');
    expect(
      summary.result.objectResults.reduce((sum, entry) => sum + Number(entry['recordsFailed']), 0),
    ).toBe(3);
    expect(stderr).toContain('3 records would fail, as the JSON says.');
    expect(process.exitCode).toBe(3);
  });
});
