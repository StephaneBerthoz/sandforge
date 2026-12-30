import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { RETAIL_ORDERS_PACK, SAAS_SUPPORT_PACK } from '@sandforge/shared';
import type { AgentDefinition, SeedScenarioPreparation } from '@sandforge/shared';
import {
  agentLines,
  parseTestFileArgs,
  scenarioKnowledgeLines,
  scenarioPackOf,
  scenarioPlanLines,
  testFileCommand,
  testFileMain,
  testFileOutcomeLines,
  testFileRunOf,
  type TestFileTarget,
} from './seedScenario.js';
import { compileScenario } from '../src/modules/seed/scenario/compileScenario.js';
import {
  nodeScenarioSidecarFiles,
  scenarioRunSidecar,
  writeScenarioRunSidecar,
} from '../src/modules/seed/scenario/scenarioRunSidecar.js';

describe('scenarioPackOf — the pack the line names', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('takes a shipped pack by its id', () => {
    expect(scenarioPackOf('saas-support')).toEqual({ pack: SAAS_SUPPORT_PACK, from: 'built-in' });
  });

  it('reads a pack file, and names every field of one that does not hold', () => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-pack-'));
    const good = join(dir, 'own.sandforge-scenario.json');
    const bad = join(dir, 'bad.sandforge-scenario.json');
    writeFileSync(good, JSON.stringify({ ...RETAIL_ORDERS_PACK, id: 'own-shop' }));
    writeFileSync(bad, JSON.stringify({ ...RETAIL_ORDERS_PACK, version: 2 }));

    expect(scenarioPackOf(good)).toEqual({
      pack: { ...RETAIL_ORDERS_PACK, id: 'own-shop' },
      from: resolve(good),
    });
    expect(scenarioPackOf(bad)).toEqual({
      refusal: expect.stringMatching(/is not a scenario pack:\n {2}version: /),
    });
  });

  it('refuses a word that is neither, naming the shipped packs', () => {
    expect(scenarioPackOf('retail')).toEqual({
      refusal:
        '--scenario takes the id of a scenario SandForge ships (retail-orders, broadband-support, ' +
        'saas-support) or a scenario file, not "retail".',
    });
  });
});

describe('scenarioPlanLines', () => {
  const preparation: SeedScenarioPreparation = {
    options: {
      seed: 2,
      caseStatus: { open: 'New', closed: 'Closed' },
      articleBodyField: 'Answer__c',
      articleBodyLength: 32768,
      articleBodyHtml: true,
    },
    objects: [
      { objectApiName: 'Account', recordCount: 10 },
      { objectApiName: 'Knowledge__kav', recordCount: 6, optional: true },
    ],
    tests: 14,
    caseStatusFrom: { from: 'default', reason: 'the org would not read its case statuses: X' },
    knowledge: { available: true, bodyFields: ['Answer__c'] },
  };

  it('says what the run writes, the statuses it writes cases with and where they come from, and where the body goes', () => {
    expect(scenarioPlanLines(RETAIL_ORDERS_PACK, preparation)).toEqual([
      'scenario: retail-orders (Retail orders), seed 2  (--scenario-seed 2 writes the same again)',
      '  Account: 10 record(s)',
      '  Knowledge__kav: 6 record(s), skipped by an org without it',
      '  cases: open "New", closed "Closed" (a new org\'s: the org would not read its case statuses: X)',
      '  articles: published once written, each closed case linked to the article of its ' +
        'topic, their body in Answer__c (32768 characters, every fact kept)',
      '  tests: 14, written to a file once the run has ended (--test-file)',
    ]);
  });
});

describe('scenarioKnowledgeLines', () => {
  it('says how many articles were published and closed cases linked, and each not, with why', () => {
    expect(
      scenarioKnowledgeLines({
        publish: {
          asked: 6,
          done: 5,
          notDone: [
            {
              key: 'retail-orders-article-refund',
              reason:
                'Left a draft: INSUFFICIENT_ACCESS: You do not have the permission to publish articles.',
            },
          ],
        },
        links: { asked: 20, done: 20, notDone: [] },
      }),
    ).toEqual([
      'articles published: 5 of 6',
      '  retail-orders-article-refund: Left a draft: INSUFFICIENT_ACCESS: You do not have the ' +
        'permission to publish articles.',
      'closed cases linked to their article: 20 of 20',
    ]);
  });

  it('says why none of it was done, in the words of the step, and nothing for a run asked neither', () => {
    expect(
      scenarioKnowledgeLines({
        skipped: 'The articles were neither published nor linked: socket hang up',
      }),
    ).toEqual(['articles: The articles were neither published nor linked: socket hang up']);
    expect(scenarioKnowledgeLines(undefined)).toEqual([]);
  });
});

describe('parseTestFileArgs — the line of --test-file', () => {
  afterEach(() => vi.restoreAllMocks());

  const exitOn = () => {
    const stderr: string[] = [];
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr.push(String(chunk));
      return true;
    });
    return stderr;
  };

  it('reads the agent, each topic with its actions, the guard topic and the engine', () => {
    const args = parseTestFileArgs([
      'node',
      's',
      '--test-file',
      'run-1',
      '--target',
      'TGT',
      '--agent',
      'Retail_Service_Agent',
      '--topic',
      'damaged-parcel=Order_Issues:Identify_Customer,Answer_Questions',
      '--topic',
      'refund=Refunds',
      '--guard-topic',
      'Off_Topic',
      '--test-runner',
      'agentforce-studio',
      '--project',
      'here',
      '--overwrite',
    ]);

    expect(args).toEqual({
      run: 'run-1',
      target: 'TGT',
      agent: 'Retail_Service_Agent',
      topics: [
        {
          packTopic: 'damaged-parcel',
          agentTopic: 'Order_Issues',
          actions: ['Identify_Customer', 'Answer_Questions'],
        },
        { packTopic: 'refund', agentTopic: 'Refunds', actions: [] },
      ],
      guardTopic: 'Off_Topic',
      runner: 'agentforce-studio',
      project: resolve('here'),
      overwrite: true,
      json: false,
    });
  });

  it('refuses a topic not written as a match, and an engine it does not know', () => {
    const stderr = exitOn();
    expect(() =>
      parseTestFileArgs(['node', 's', '--test-file', 'r', '--target', 'T', '--topic', 'refund']),
    ).toThrow('exit 2');
    expect(stderr.join('')).toContain('--topic wants "<scenario topic>=<agent topic>"');
    expect(() =>
      parseTestFileArgs(['node', 's', '--test-file', 'r', '--target', 'T', '--test-runner', 'x']),
    ).toThrow('exit 2');
  });

  it('refuses a line without the org the run wrote to', () => {
    const stderr = exitOn();
    expect(() => parseTestFileArgs(['node', 's', '--test-file', 'r'])).toThrow('exit 2');
    expect(stderr.join('')).toContain('--target the org it wrote to');
  });
});

describe('testFileRunOf', () => {
  it('takes a run id as kept under the journal folder', () => {
    expect(testFileRunOf('sandforge-seed-1', '/journals')).toEqual({
      runId: 'sandforge-seed-1',
      storagePath: '/journals',
    });
  });

  it("reads a run file's id and org, its companion beside it", () => {
    const dir = mkdtempSync(join(tmpdir(), 'sandforge-runs-'));
    const file = join(dir, 'seed-runs', 'run-7.ndjson');
    mkdirSync(join(dir, 'seed-runs'));
    writeFileSync(
      file,
      `${JSON.stringify({
        run: {
          runId: 'run-7',
          configId: 'sandforge-seed',
          configName: 'sandforge-seed',
          sourceOrgId: 'TGT',
          targetOrgId: 'TGT',
          startedAt: '2026-10-28T00:00:00.000Z',
        },
      })}\n`,
    );
    try {
      expect(testFileRunOf(file, '/journals')).toMatchObject({
        runId: 'run-7',
        storagePath: dir,
        targetOrgId: 'TGT',
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the org --test-file writes the tests from', () => {
  const WRITTEN = '00D000000000001AAA';
  const OTHER = '00D000000000002AAA';
  let journals: string;
  let stderr: string[];

  beforeEach(async () => {
    journals = mkdtempSync(join(tmpdir(), 'sandforge-test-file-'));
    stderr = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderr.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const compiled = compileScenario(RETAIL_ORDERS_PACK, { seed: 7 });
    await writeScenarioRunSidecar(
      nodeScenarioSidecarFiles(),
      journals,
      scenarioRunSidecar({ runId: 'run-7', pack: RETAIL_ORDERS_PACK, compiled, caseIds: {} }),
    );
  });
  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
    rmSync(journals, { recursive: true, force: true });
  });

  /** The run's file, naming its org as the page or the command line names it. */
  const keep = (names: { targetOrgId: string; targetOrganizationId?: string }): string => {
    const file = join(journals, 'seed-runs', 'run-7.ndjson');
    const run = {
      runId: 'run-7',
      configId: 'sandforge-seed',
      configName: 'sandforge-seed',
      sourceOrgId: names.targetOrgId,
      startedAt: '2026-10-28T00:00:00.000Z',
      ...names,
    };
    writeFileSync(file, `${JSON.stringify({ run })}\n`);
    return file;
  };

  /** What the command ended on, given `run` for the org of `organizationId`, and whether it read its agents. */
  const written = async (run: string, organizationId: string) => {
    stderr.length = 0;
    process.exitCode = undefined;
    const query = vi.fn(async () => ({ records: [], done: true, totalSize: 0 }));
    const connect = vi.fn(async () => ({
      tooling: { query, queryMore: query } as unknown as TestFileTarget['tooling'],
      organizationId: async () => organizationId,
    }));
    await testFileMain(
      ['node', 'sandforge-seed.ts', '--test-file', run, '--target', 'TGT'],
      connect,
      journals,
    );
    return { said: stderr.join(''), exit: process.exitCode, asked: query.mock.calls.length > 0 };
  };

  it('is the one a run of the page wrote to, which its file names by its Organization Id alone', async () => {
    const file = keep({ targetOrgId: WRITTEN });

    for (const run of [file, 'run-7']) {
      const other = await written(run, OTHER);
      expect(other).toEqual({
        said:
          'TGT is not the org this run wrote to: give --target that org. The panel made this run, ' +
          'and its file names the org by the Id it was registered with: if TGT is that sandbox, ' +
          "refreshed before the run, write the run's tests under History on the Seed page. " +
          'Refreshed after the run, it holds nothing of it.\n',
        exit: 2,
        asked: false,
      });
      expect((await written(run, WRITTEN)).asked).toBe(true);
    }
  });

  it('is the one a sandbox refreshed since it was registered answers as, which a run of the page names beside that Id', async () => {
    const file = keep({ targetOrgId: OTHER, targetOrganizationId: WRITTEN });

    expect((await written(file, WRITTEN)).asked).toBe(true);
    expect((await written(file, OTHER)).said).toBe(
      'TGT is not the org this run wrote to: give --target that org.\n',
    );
  });

  it('is the alias the file names, of a run kept before it kept the Organization Id', async () => {
    const other = await written(keep({ targetOrgId: 'UAT' }), WRITTEN);

    expect(other).toEqual({
      said: 'The run wrote to UAT, and its tests are written from that org only: give --target UAT.\n',
      exit: 2,
      asked: false,
    });
    expect((await written(keep({ targetOrgId: 'TGT' }), WRITTEN)).asked).toBe(true);
  });
});

describe('what --test-file says', () => {
  it('gives the command with a placeholder for each topic of the pack', () => {
    expect(testFileCommand('/runs/r.ndjson', 'TGT', RETAIL_ORDERS_PACK)).toBe(
      'pnpm exec tsx packages/extension/cli/sandforge-seed.ts --test-file /runs/r.ndjson --target TGT --agent <agent API name> ' +
        RETAIL_ORDERS_PACK.topics.map((topic) => `--topic ${topic.key}=<agent topic>`).join(' '),
    );
  });

  it('lists each agent with its topics and their actions', () => {
    const agents: AgentDefinition[] = [
      {
        id: '16j000000000001AAA',
        name: 'Retail_Service_Agent',
        label: 'Retail',
        topics: [
          {
            name: 'Order_Issues',
            described: true,
            actions: [{ name: 'Identify_Customer', described: true }],
            unnamedActions: 0,
          },
        ],
        unnamedTopics: 0,
        variables: [],
      },
    ];
    expect(agentLines(agents)).toEqual([
      '  Retail_Service_Agent (Retail)',
      '    topic Order_Issues: Identify_Customer',
    ]);
  });

  it("says the commands are the user's to run, and what was left out", () => {
    expect(
      testFileOutcomeLines({
        kind: 'written',
        path: '/p/specs/a.yaml',
        specPath: 'specs/a.yaml',
        apiName: 'A_SandForge',
        commands: { create: 'sf agent test create …', run: 'sf agent test run …' },
        leftOut: [{ test: 'out-1', reason: 'no-guard-topic', message: 'no guard topic' }],
      }),
    ).toEqual([
      'test file: /p/specs/a.yaml',
      '  left out out-1: no guard topic',
      "SandForge never deploys the test nor runs it, which spends the org's credits: from the project, run",
      '  sf agent test create …',
      '  sf agent test run …',
    ]);
    expect(testFileOutcomeLines({ kind: 'exists', path: '/p/a.yaml', specPath: 'a.yaml' })).toEqual(
      ['/p/a.yaml is there already: --overwrite writes over it.'],
    );
  });
});
