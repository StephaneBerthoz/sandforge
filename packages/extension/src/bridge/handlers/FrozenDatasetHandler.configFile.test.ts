import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { commandLineOf, type BaseMessage, type FrozenProjectConfig } from '@sandforge/shared';

import { frozenDatasetDigest } from '../../modules/frozendataset/datasetDigest.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { FrozenDatasetHandler } from './FrozenDatasetHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** Folders made by a test, removed after it. */
const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `sandforge-frozen-file-${name}-`));
  made.push(dir);
  return dir;
}

function buildMsg(type: string, payload?: unknown): InboundRequest {
  return inboundRequest({
    id: `test-${type}-${Date.now()}`,
    type,
    timestamp: Date.now(),
    ...(payload !== undefined ? { payload } : {}),
  } as BaseMessage);
}

/** The deps of a handler whose store holds `config`, in a workspace of `folders`. */
function depsOf(
  config: FrozenProjectConfig | null,
  folders: string[] = [],
  orgs: Record<string, { alias: string; username?: string }> = {},
): HandlerDeps & { store: Map<string, unknown> } {
  let idCounter = 0;
  const store = new Map<string, unknown>(config ? [['frozen:config', config]] : []);
  return {
    store,
    log: vi.fn(),
    broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
    stateSync: {} as HandlerDeps['stateSync'],
    orgManager: {
      getOrg: vi.fn((id: string) => orgs[id]),
    } as unknown as HandlerDeps['orgManager'],
    orgRegistry: {} as unknown as HandlerDeps['orgRegistry'],
    configStore: {
      get: vi.fn((key: string) => store.get(key)),
      set: vi.fn((key: string, value: unknown) => {
        store.set(key, value);
      }),
    } as unknown as HandlerDeps['configStore'],
    secretVault: {} as unknown as HandlerDeps['secretVault'],
    authProvider: {} as unknown as HandlerDeps['authProvider'],
    sfdxBridge: {} as unknown as HandlerDeps['sfdxBridge'],
    services: { getWorkspaceFolders: () => folders } as unknown as HandlerDeps['services'],
    nextId: () => String(++idCounter),
  };
}

/** What the handler answered on `type`, the last answer. */
function answer(deps: HandlerDeps, type: string): Record<string, unknown> | undefined {
  const mock = deps.broker.postToWebview as unknown as { mock: { calls: unknown[][] } };
  return mock.mock.calls
    .map((c) => c[0] as BaseMessage & { payload: Record<string, unknown> })
    .filter((m) => m.type === type)
    .at(-1)?.payload;
}

async function send(deps: HandlerDeps, type: string, payload?: unknown): Promise<boolean> {
  return new FrozenDatasetHandler(deps).handle(buildMsg(type, payload));
}

/** A configuration as this machine saved it: its folders, its rules file, the load's keys. */
function savedConfig(overrides: Partial<FrozenProjectConfig> = {}): FrozenProjectConfig {
  return {
    rootObject: 'Case',
    axes: [
      {
        name: 'type',
        label: 'Type',
        filterField: 'Type',
        valuesSoql: 'SELECT Type axisValue FROM Case GROUP BY Type',
      },
    ],
    edgeCases: [],
    budgetMaxRecords: 1200,
    protectedOrgIds: ['00D000000000001AAA'],
    identityKeys: { Account: ['Name'] },
    ...overrides,
  };
}

/** A dataset frozen in `dir`: its manifest and one data file. */
function freeze(dir: string, version = '1.3.0'): void {
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'manifest.json'),
    JSON.stringify({ version, rootObject: 'Case', frozenAt: '2026-12-01T10:00:00.000Z' }),
  );
  fs.writeFileSync(path.join(dir, 'data', 'Case.json'), JSON.stringify([{ referenceId: 'c1' }]));
}

describe('frozen:config:export', () => {
  it('writes the keys of the schema alone, the folders of this machine left out', async () => {
    const workspace = tempDir('ws');
    const deps = depsOf(
      {
        ...savedConfig({ sasDir: '/home/someone/sas', datasetDir: '/home/someone/sas/ds' }),
        // Kept by an earlier version of the panel: no key of the schema.
        stale: true,
      } as FrozenProjectConfig,
      [workspace],
    );

    expect(await send(deps, 'frozen:config:export')).toBe(true);

    const exported = answer(deps, 'frozen:config:export:response');
    expect(exported).toMatchObject({
      fileName: 'case.sandforge-frozen.json',
      leftOut: ['sasDir', 'datasetDir'],
      rulesFile: { kind: 'none' },
    });
    const text = String(exported?.['text']);
    expect(text.endsWith('}\n')).toBe(true);
    expect(JSON.parse(text)).toEqual({
      rootObject: 'Case',
      axes: savedConfig().axes,
      edgeCases: [],
      budgetMaxRecords: 1200,
      // Organization Ids, which the environment holds already.
      protectedOrgIds: ['00D000000000001AAA'],
      identityKeys: { Account: ['Name'] },
    });
    expect(text).not.toMatch(/\/home\/|sasDir|datasetDir|stale/);
  });

  it('names a rules file of the workspace from its root, and leaves out one outside it', async () => {
    const workspace = tempDir('ws');
    const inside = depsOf(
      savedConfig({ rulesFilePath: path.join(workspace, 'frozen', 'rules.json') }),
      [workspace],
    );
    await send(inside, 'frozen:config:export');
    const named = answer(inside, 'frozen:config:export:response');
    expect(named?.['rulesFile']).toEqual({ kind: 'relative', path: 'frozen/rules.json' });
    expect(JSON.parse(String(named?.['text']))['rulesFilePath']).toBe('frozen/rules.json');

    const outside = depsOf(
      savedConfig({ rulesFilePath: path.join(tempDir('elsewhere'), 'rules.json') }),
      [workspace],
    );
    await send(outside, 'frozen:config:export');
    const left = answer(outside, 'frozen:config:export:response');
    expect(left?.['rulesFile']).toEqual({ kind: 'leftOut' });
    expect(JSON.parse(String(left?.['text']))).not.toHaveProperty('rulesFilePath');
  });

  it('says there is nothing to export before a configuration is saved', async () => {
    const deps = depsOf(null);
    await send(deps, 'frozen:config:export');
    expect(answer(deps, 'frozen:config:export:response')).toEqual({ missing: 'config' });
  });
});

describe('frozen:config:import', () => {
  it("saves the file in place of the configuration, this machine's folders kept where it gives none", async () => {
    const workspace = tempDir('ws');
    const deps = depsOf(
      savedConfig({
        sasDir: '/work/sas',
        datasetDir: '/work/datasets/case',
        rulesFilePath: '/work/rules.json',
      }),
      [workspace],
    );
    const file = { rootObject: 'Claim__c', axes: [], edgeCases: [], budgetMaxRecords: 300 };

    await send(deps, 'frozen:config:import', { config: file });

    expect(answer(deps, 'frozen:config:import:response')).toEqual({
      saved: true,
      kept: ['sasDir', 'datasetDir', 'rulesFilePath'],
    });
    // The file wins: the keys it does not give are gone, those of this machine aside.
    expect(deps.store.get('frozen:config')).toEqual({
      ...file,
      sasDir: '/work/sas',
      datasetDir: '/work/datasets/case',
      rulesFilePath: '/work/rules.json',
    });
  });

  it('reads a rules file named from the workspace root from that root', async () => {
    const workspace = tempDir('ws');
    const deps = depsOf(savedConfig(), [workspace]);

    await send(deps, 'frozen:config:import', {
      config: { ...savedConfig(), rulesFilePath: 'frozen/rules.json' },
    });

    const rulesFilePath = path.resolve(workspace, 'frozen', 'rules.json');
    expect(answer(deps, 'frozen:config:import:response')).toEqual({
      saved: true,
      kept: [],
      rulesFilePath,
    });
    expect(deps.store.get('frozen:config')).toMatchObject({ rulesFilePath });
  });

  it('refuses a file the schema does not take whole, where it is wrong, and saves nothing', async () => {
    const before = savedConfig();
    const deps = depsOf(before, []);

    await send(deps, 'frozen:config:import', {
      config: { ...savedConfig(), budgetMaxRecords: -1, sasDirectory: '/work/sas' },
    });

    const refused = answer(deps, 'frozen:config:import:response');
    expect(refused?.['saved']).toBe(false);
    const refusals = refused?.['refusals'] as Array<{ path: string; message: string }>;
    expect(refusals.map((r) => r.path)).toEqual(expect.arrayContaining(['budgetMaxRecords', '']));
    expect(refusals.find((r) => r.path === '')?.message).toContain('sasDirectory');
    expect(deps.store.get('frozen:config')).toBe(before);
  });

  it('refuses a rules file named from the workspace root while no folder is open', async () => {
    const deps = depsOf(savedConfig(), []);

    await send(deps, 'frozen:config:import', {
      config: { ...savedConfig(), rulesFilePath: 'frozen/rules.json' },
    });

    const refused = answer(deps, 'frozen:config:import:response');
    expect(refused).toMatchObject({ saved: false, refusals: [{ path: 'rulesFilePath' }] });
  });

  it('reads back what its export wrote, on the machine that wrote it', async () => {
    const workspace = tempDir('ws');
    const config = savedConfig({
      sasDir: '/work/sas',
      rulesFilePath: path.join(workspace, 'frozen', 'rules.json'),
    });
    const deps = depsOf(config, [workspace]);
    await send(deps, 'frozen:config:export');
    const text = String(answer(deps, 'frozen:config:export:response')?.['text']);

    await send(deps, 'frozen:config:import', { config: JSON.parse(text) });

    expect(deps.store.get('frozen:config')).toEqual({
      ...config,
      rulesFilePath: path.resolve(workspace, 'frozen', 'rules.json'),
    });
  });
});

describe('frozen:asCode', () => {
  it('pins the dataset of the sas by its version and digest, its folder by a variable', async () => {
    const sas = tempDir('sas');
    const datasetDir = path.join(sas, 'dataset');
    freeze(datasetDir);
    const deps = depsOf(savedConfig({ sasDir: sas }), [], {
      '00D000000000002AAA': { alias: 'dev-1' },
    });

    await send(deps, 'frozen:asCode', { targetOrgId: '00D000000000002AAA' });

    const code = answer(deps, 'frozen:asCode:response');
    const digest = await frozenDatasetDigest(datasetDir);
    expect(code).toMatchObject({
      configFile: 'case.sandforge-frozen.json',
      dataset: { version: '1.3.0', digest },
      datasetDir,
      // The sas is not the default one; the dataset is the sas's own.
      places: ['sasDir'],
    });
    expect(code?.['line']).toBe(
      // The folder as the line quotes it: whole, a Windows path's backslashes included.
      `npx sandforge frozen load --dry-run --config case.sandforge-frozen.json --target dev-1 --sas-dir ${commandLineOf([sas])}`,
    );
    expect(String(code?.['yaml'])).toContain(`digest: "${digest}"`);
    expect(String(code?.['yaml'])).toContain('env: "SANDFORGE_FROZEN_DATASET"');
    expect(String(code?.['yaml'])).not.toContain(sas);
  });

  it('names the dataset alone on the line when only the dataset is not where it would be', async () => {
    const datasetDir = tempDir('dataset');
    freeze(datasetDir);
    const deps = depsOf(
      savedConfig({ sasDir: path.join(os.homedir(), '.sandforge-sas'), datasetDir }),
      [],
      { '00D000000000002AAA': { alias: 'dev-1' } },
    );

    await send(deps, 'frozen:asCode', { targetOrgId: '00D000000000002AAA' });

    const code = answer(deps, 'frozen:asCode:response');
    expect(code?.['places']).toEqual(['datasetDir']);
    expect(code?.['line']).toBe(
      'npx sandforge frozen load --dry-run --config case.sandforge-frozen.json --target dev-1 ' +
        `--dataset ${commandLineOf([datasetDir])}`,
    );
  });

  it('names an org to load into with no alias of its own <alias> on the line, never its username', async () => {
    // The registry keeps the username as the alias of an org the CLI holds
    // with none: the line, copied to a team or a CI job, carried the login.
    const sas = path.join(os.homedir(), '.sandforge-sas');
    const datasetDir = tempDir('dataset');
    freeze(datasetDir);
    const deps = depsOf(savedConfig({ sasDir: sas, datasetDir }), [], {
      '00D000000000002AAA': { alias: 'someone@example.com', username: 'someone@example.com' },
    });

    await send(deps, 'frozen:asCode', { targetOrgId: '00D000000000002AAA' });

    const line = String(answer(deps, 'frozen:asCode:response')?.['line']);
    expect(line).toContain('--target "<alias>"');
    expect(line).not.toContain('someone@example.com');
  });

  it('gives the resource without a line when no org to load into is named', async () => {
    const sas = tempDir('sas');
    freeze(path.join(sas, 'dataset'));
    const deps = depsOf(savedConfig({ sasDir: sas }));

    await send(deps, 'frozen:asCode', {});

    const code = answer(deps, 'frozen:asCode:response');
    expect(code).not.toHaveProperty('line');
    expect(String(code?.['yaml'])).toContain('kind: "frozen"');
  });

  it('says what is missing: no configuration saved, or no dataset frozen', async () => {
    const none = depsOf(null);
    await send(none, 'frozen:asCode', {});
    expect(answer(none, 'frozen:asCode:response')).toEqual({ missing: 'config' });

    const empty = depsOf(savedConfig({ sasDir: tempDir('sas') }));
    await send(empty, 'frozen:asCode', {});
    expect(answer(empty, 'frozen:asCode:response')).toEqual({ missing: 'dataset' });
  });
});
