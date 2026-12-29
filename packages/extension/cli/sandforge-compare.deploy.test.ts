import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fileConfigStore } from './fileConfigStore.js';
import { createPanelHost, orgFromIdentity } from './panelHost.js';
import type { PanelHost, PanelHostOptions, PanelHostWiring, PanelRequest } from './panelHost.js';
import type { PromptStreams } from './prompt.js';
import { main, parseArgs, progressLines } from './sandforge-compare.js';
import { getJsforceConnection } from '../src/core/connection/ConnectionHelper.js';
import { AuditTrailStore } from '../src/modules/audit/auditTrail.js';
import { keepStagingMark } from '../src/modules/checkpoint/stagingMarks.js';
import { DEFAULT_WAITING } from '../src/modules/compare/MetadataDeployer.js';

vi.mock('../src/core/connection/ConnectionHelper.js', async (original) => ({
  ...(await original<typeof import('../src/core/connection/ConnectionHelper.js')>()),
  getJsforceConnection: vi.fn(),
}));

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * `sandforge compare --deploy` whole, through the extension's own host
 * (`panelHost.ts`): Compare's handler answers it with the real deployer and
 * the real Production Guard, as it answers the Deploy tab. Only what reaches
 * past this machine is stood in for: the `sf` CLI's session and the identity
 * query of a connection (the host's `connect`), and the Metadata API of each
 * org, which records what it was asked.
 */

const SOURCE_ID = '00D000000000001AAA';
const TARGET_ID = '00D000000000002AAA';

/** What the target is, as its Organization record says. */
type TargetKind = 'sandbox' | 'developer' | 'production';

/**
 * A stop that comes while the run is under way, as a Ctrl-C does: the call
 * `during` names stays under way in its org, as a long one does, and `signal`
 * comes once it is made.
 */
interface StopWhile {
  signal: 'SIGINT' | 'SIGTERM' | 'SIGHUP';
  /**
   * `connection`: the command connects the target; `listing`: the diff lists
   * the orgs' metadata; `retrieval`: the source packs the components;
   * `validation` and `deployment`: the target runs the first or the second
   * deployment, which its status has named; `sending`: the second deployment
   * is on its way, its id not yet back.
   */
  during: 'connection' | 'listing' | 'retrieval' | 'validation' | 'deployment' | 'sending';
}

/** A call that stays under way: it never comes back. */
const underWay = <T>(): Promise<T> => new Promise<T>(() => undefined);

/** `signal`, once what is under way has been said: the call made, what it answers posted. */
function stopNow(signal: StopWhile['signal']): void {
  setImmediate(() => process.emit(signal));
}

/**
 * The Metadata API of one org, answering each deployment with the next of
 * `deployResults`; `side` says which org of the two it is.
 */
function orgApi(
  deployResults: Array<Record<string, unknown>> = [],
  fields: string[] = [],
  stop?: StopWhile,
  side: 'source' | 'target' = 'target',
) {
  let deployments = 0;
  /** The status checks of each deployment, by its id. */
  const checks = new Map<string, number>();
  const metadata = {
    // The custom fields the org lists, and nothing of any other type.
    list: vi.fn((queries: Array<{ type: string }>) => {
      if (stop?.during === 'listing') {
        // Both orgs are listed at once: the stop comes once, from the
        // target's. A second, from the source's, would reach the next test.
        if (side === 'target') stopNow(stop.signal);
        return underWay<Array<{ fullName: string; type: string }>>();
      }
      return Promise.resolve(
        queries.some((q) => q.type === 'CustomField')
          ? fields.map((fullName) => ({ fullName, type: 'CustomField' }))
          : [],
      );
    }),
    retrieve: vi.fn(() => Promise.resolve({ id: '09S000000000001' })),
    checkRetrieveStatus: vi.fn(() => {
      if (stop?.during === 'retrieval') {
        stopNow(stop.signal);
        return underWay();
      }
      return Promise.resolve({
        done: true,
        success: true,
        status: 'Succeeded',
        zipFile: 'UEsDBBQ=',
        fileProperties: [],
        messages: [],
      });
    }),
    deploy: vi.fn(() => {
      deployments += 1;
      if (stop?.during === 'sending' && deployments === 2) {
        stopNow(stop.signal);
        return underWay<{ id: string }>();
      }
      return Promise.resolve({ id: `0Af00000000000${deployments}` });
    }),
    checkDeployStatus: vi.fn((id: string) => {
      const checked = (checks.get(id) ?? 0) + 1;
      checks.set(id, checked);
      const stalled =
        (stop?.during === 'validation' && id.endsWith('1')) ||
        (stop?.during === 'deployment' && id.endsWith('2'));
      if (stop && stalled) {
        if (checked > 1) return underWay();
        stopNow(stop.signal);
        return Promise.resolve({
          id,
          done: false,
          status: 'InProgress',
          numberComponentsTotal: 2,
          numberComponentsDeployed: 1,
          numberComponentErrors: 0,
          numberTestsTotal: 0,
        });
      }
      return Promise.resolve({
        id,
        done: true,
        status: 'Succeeded',
        success: true,
        numberComponentsTotal: 2,
        numberComponentsDeployed: 2,
        numberComponentErrors: 0,
        numberTestsTotal: 0,
        numberTestsCompleted: 0,
        numberTestErrors: 0,
        details: {
          componentSuccesses: [
            { componentType: 'ApexClass', fullName: 'Invoicing', success: true, changed: true },
            {
              componentType: 'CustomField',
              fullName: 'Account.Region__c',
              success: true,
              created: true,
            },
          ],
          componentFailures: [],
        },
        ...deployResults[Number(id.slice(-1)) - 1],
      });
    }),
  };
  return {
    version: '66.0',
    metadata,
    limitInfo: undefined,
    // The permission sets, profiles and Organization record the read
    // operations ask for, and the objects describeGlobal lists: none.
    query: vi.fn(() => Promise.resolve({ done: true, totalSize: 0, records: [] })),
    describeGlobal: vi.fn(() => Promise.resolve({ sobjects: [] })),
  };
}

type OrgApi = ReturnType<typeof orgApi>;

/** A deployment the target refused: a component that does not compile. */
const REFUSED = {
  status: 'Failed',
  success: false,
  numberComponentsDeployed: 1,
  numberComponentErrors: 1,
  details: {
    componentSuccesses: [],
    componentFailures: [
      {
        componentType: 'ApexClass',
        fullName: 'Invoicing',
        success: false,
        problem: 'Variable does not exist: total',
        lineNumber: 12,
        columnNumber: 5,
      },
    ],
  },
};

/** A terminal the alias is typed on: `answer` is what was typed. */
function terminal(answer: string): PromptStreams & { said: () => string } {
  const input = Object.assign(new PassThrough(), { isTTY: true });
  input.write(`${answer}\n`);
  const output = new PassThrough();
  let said = '';
  output.on('data', (chunk: Buffer) => {
    said += String(chunk);
  });
  return { input, output, said: () => said };
}

/**
 * A terminal no one types on: `signal` comes once the question is asked, as a
 * Ctrl-C there. What it is given goes to stderr as it comes, as the command's
 * own terminal is, so the lines read in the order they were written.
 */
function stoppedAtTheQuestion(signal: StopWhile['signal']): PromptStreams & { said: () => string } {
  const input = Object.assign(new PassThrough(), { isTTY: true });
  let said = '';
  const output = new Writable({
    write(chunk: Buffer, _encoding, done) {
      const askedBefore = said.includes('to deploy it:');
      said += String(chunk);
      process.stderr.write(String(chunk));
      if (!askedBefore && said.includes('to deploy it:')) stopNow(signal);
      done();
    },
  });
  return { input, output, said: () => said };
}

/** No terminal at all: a CI step's stdin. */
function noTerminal(): PromptStreams {
  return { input: Object.assign(new PassThrough(), { isTTY: false }), output: new PassThrough() };
}

interface Harness {
  dir: string;
  source: OrgApi;
  target: OrgApi;
  /** The aliases the command connected, in order. */
  connected: string[];
  /** The requests the command sent the handler, in order. */
  sent: PanelRequest[];
  run: (
    streams: PromptStreams,
    ...args: string[]
  ) => Promise<{ code: number; stdout: string; stderr: string }>;
}

const dirs: string[] = [];

beforeEach(() => {
  process.exitCode = undefined;
});

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.mocked(getJsforceConnection).mockReset();
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

function harness(
  options: {
    target?: TargetKind;
    targetDeploys?: Array<Record<string, unknown>>;
    /** The custom fields each org lists. */
    fields?: { source: string[]; target: string[] };
    /** A stop that comes while the run is under way. */
    stop?: StopWhile;
  } = {},
): Harness {
  const dir = mkdtempSync(join(tmpdir(), 'sandforge-compare-deploy-'));
  dirs.push(dir);
  const source = orgApi([], options.fields?.source, options.stop, 'source');
  const target = orgApi(options.targetDeploys, options.fields?.target, options.stop);
  const connected: string[] = [];
  const sent: PanelRequest[] = [];
  vi.mocked(getJsforceConnection).mockImplementation((orgId: string) =>
    Promise.resolve((orgId === SOURCE_ID ? source : target) as never),
  );

  // The product's host, but for its `connect`.
  const createHost = (hostOptions: PanelHostOptions): PanelHost => {
    let wiring: PanelHostWiring | undefined;
    const host = createPanelHost({
      ...hostOptions,
      compose: (built) => {
        hostOptions.compose?.(built);
        wiring = built;
      },
    });
    return {
      get posted() {
        return host.posted;
      },
      request: (request) => {
        sent.push(request);
        return host.request(request);
      },
      connect: async (alias) => {
        connected.push(alias);
        if (options.stop?.during === 'connection' && alias === 'TGT') {
          stopNow(options.stop.signal);
          return underWay();
        }
        const kind = alias === 'SRC' ? 'sandbox' : (options.target ?? 'developer');
        const session = {
          alias,
          username: `tester@${alias.toLowerCase()}.example.com`,
          instanceUrl: `https://${alias.toLowerCase()}.example.my.salesforce.com`,
          accessToken: 'not-a-token',
        };
        const registered = orgFromIdentity(session, {
          userId: '005000000000001AAA',
          username: session.username,
          displayName: 'Tester',
          orgId: alias === 'SRC' ? SOURCE_ID : TARGET_ID,
          orgName: 'Example',
          orgType:
            kind === 'production'
              ? 'Enterprise Edition'
              : kind === 'developer'
                ? 'Developer Edition'
                : 'Enterprise Edition',
          isSandbox: kind === 'sandbox',
        });
        if (!wiring) throw new Error('The host built no handlers.');
        await wiring.orgRegistry.saveOrg(registered, {
          loginUrl: session.instanceUrl,
          instanceUrl: session.instanceUrl,
          accessToken: session.accessToken,
          username: session.username,
        });
        return registered;
      },
    };
  };

  const run = async (streams: PromptStreams, ...args: string[]) => {
    let stdout = '';
    let stderr = '';
    let exited: number | undefined;
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      stdout += chunk;
      return true;
    }) as never);
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
      stderr += chunk;
      return true;
    }) as never);
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      exited = code;
      throw new Error(`exit ${code}`);
    }) as never);
    process.exitCode = undefined;
    try {
      await main(
        [
          'node',
          'sandforge-compare.ts',
          '--source',
          'SRC',
          '--target',
          'TGT',
          '--store',
          dir,
        ].concat(args),
        { createHost, terminal: streams },
      );
    } catch (thrown: unknown) {
      if (exited === undefined) throw thrown;
    } finally {
      out.mockRestore();
      err.mockRestore();
      exit.mockRestore();
    }
    const code = exited ?? Number(process.exitCode ?? 0);
    process.exitCode = undefined;
    return { code, stdout, stderr };
  };

  return { dir, source, target, connected, sent, run };
}

/** The deployments the target was asked for, check-only or not, with the package each carried. */
function deploymentsOf(
  api: OrgApi,
): Array<{ zip: string; checkOnly: unknown; testLevel: unknown }> {
  return api.metadata.deploy.mock.calls.map((call) => {
    const [zip, options] = call as unknown as [string, Record<string, unknown>];
    return { zip, checkOnly: options.checkOnly, testLevel: options.testLevel };
  });
}

const COMPONENTS = ['--deploy', 'ApexClass:Invoicing', '--deploy', 'CustomField:Account.Region__c'];

describe('sandforge compare --deploy', () => {
  it('validates the components check-only, then deploys the package the target validated, as the Deploy tab does', async () => {
    const h = harness();
    const { code, stdout } = await h.run(noTerminal(), ...COMPONENTS, '--yes');

    expect(code).toBe(0);
    expect(h.sent.map((r) => r.type)).toEqual(['compare:validate-deployment', 'compare:deploy']);
    expect(h.sent[1]?.payload).toEqual({
      validationId: '0Af000000000001',
      targetOrgId: TARGET_ID,
    });
    // Retrieved once from the source; the target checks it, then takes the same package.
    expect(h.source.metadata.retrieve).toHaveBeenCalledTimes(1);
    expect(h.source.metadata.deploy).not.toHaveBeenCalled();
    expect(deploymentsOf(h.target)).toEqual([
      { zip: 'UEsDBBQ=', checkOnly: true, testLevel: 'RunLocalTests' },
      { zip: 'UEsDBBQ=', checkOnly: false, testLevel: 'RunLocalTests' },
    ]);
    expect(stdout).toContain('  validation 0Af000000000001: Succeeded, success');
    expect(stdout).toContain(
      'Deploy to TGT: the 2 components validated as 0Af000000000001 will be deployed to TGT, ' +
        'with the same tests, and TGT keeps them.',
    );
    expect(stdout).toContain('  deployment 0Af000000000002: Succeeded, success');
    expect(stdout).toContain('Setup › Deployment Status as 0Af000000000002');
  });

  it('says what the validation would create or change, as the Deploy tab does, and what the deployment created and changed', async () => {
    // The validation is check-only: its lines said "created" of a field the
    // target did not hold, and kept nothing of.
    const h = harness();
    const { stdout } = await h.run(noTerminal(), ...COMPONENTS, '--yes');

    const [validation, deployment] = stdout.split('compare:deploy ');
    expect(validation).toContain('    would change     ApexClass Invoicing\n');
    expect(validation).toContain('    would be created CustomField Account.Region__c\n');
    expect(validation).not.toMatch(/^ {4}(created|changed) /m);
    expect(deployment).toContain('    changed       ApexClass Invoicing\n');
    expect(deployment).toContain('    created       CustomField Account.Region__c\n');
  });

  it('records the deployment in the audit trail of its store, as the panel records its own', async () => {
    const h = harness();
    await h.run(noTerminal(), ...COMPONENTS, '--yes');

    const { entries } = new AuditTrailStore(
      fileConfigStore(join(h.dir, 'configStore.json')),
    ).list();
    expect(entries).toEqual([
      expect.objectContaining({
        action: 'metadata_deploy',
        module: 'compare',
        orgId: TARGET_ID,
        sourceOrgId: SOURCE_ID,
        outcome: 'success',
      }),
    ]);
  });

  it('says what the Deploy tab says before it deploys: the orgs, the components, and the tests it advises for Apex', async () => {
    const h = harness();
    const { stdout } = await h.run(noTerminal(), ...COMPONENTS, '--yes');

    expect(stdout).toContain('deploy from SRC to TGT, validated in TGT first');
    expect(stdout).toContain('  ApexClass Invoicing\n  CustomField Account.Region__c\n');
    expect(stdout).toContain(
      '  Apex tests in TGT: RunLocalTests — Apex is among the components: as the Deploy tab ' +
        'advises, the target’s own tests run unless --tests says otherwise',
    );
  });

  it('runs the tests asked for, and runs none for components that hold no Apex', async () => {
    const asked = harness();
    await asked.run(noTerminal(), ...COMPONENTS, '--tests', 'NoTestRun', '--yes');
    expect(deploymentsOf(asked.target).map((d) => d.testLevel)).toEqual(['NoTestRun', 'NoTestRun']);

    const noApex = harness();
    await noApex.run(noTerminal(), '--deploy', 'CustomField:Account.Region__c', '--yes');
    expect(deploymentsOf(noApex.target).map((d) => d.testLevel)).toEqual([
      'NoTestRun',
      'NoTestRun',
    ]);
  });

  it('asks for the target’s alias to be typed before it deploys, and deploys once it is', async () => {
    const h = harness();
    const typed = terminal('TGT');
    const { code } = await h.run(typed, ...COMPONENTS);

    expect(code).toBe(0);
    expect(typed.said()).toContain('Type TGT to deploy it:');
    expect(deploymentsOf(h.target).map((d) => d.checkOnly)).toEqual([true, false]);
  });

  it('deploys nothing when what is typed is not the alias, and exits 1', async () => {
    const h = harness();
    const { code, stdout } = await h.run(terminal('tgt'), ...COMPONENTS);

    expect(code).toBe(1);
    expect(h.sent.map((r) => r.type)).toEqual(['compare:validate-deployment']);
    expect(deploymentsOf(h.target).map((d) => d.checkOnly)).toEqual([true]);
    expect(stdout).toContain('Nothing was deployed: what was typed is not TGT.');
  });

  it('refuses, exit 2, with no terminal to type the alias on and no --yes, before it connects an org', async () => {
    const h = harness();
    const { code, stderr } = await h.run(noTerminal(), ...COMPONENTS);

    expect(code).toBe(2);
    expect(h.connected).toEqual([]);
    expect(stderr).toContain('give --yes');
    expect(stderr).toContain('--dry-run');
  });

  it('refuses a production target, exit 1, before it sends either org a request', async () => {
    const h = harness({ target: 'production' });
    const { code, stderr } = await h.run(noTerminal(), ...COMPONENTS, '--yes');

    expect(code).toBe(1);
    expect(h.sent).toEqual([]);
    expect(h.source.metadata.retrieve).not.toHaveBeenCalled();
    expect(h.target.metadata.deploy).not.toHaveBeenCalled();
    expect(stderr).toContain('TGT is a production org');
    expect(stderr).toContain('Nothing was written');
  });

  it('refuses a production target in a dry run as well, and names what runs against it', async () => {
    const h = harness({ target: 'production' });
    const { code, stderr } = await h.run(noTerminal(), ...COMPONENTS, '--dry-run');

    expect(code).toBe(1);
    expect(h.sent).toEqual([]);
    expect(stderr).toContain('a comparison without --deploy, which only reads, runs against it');
  });

  it('deploys to a sandbox and a Developer Edition org alike', async () => {
    const h = harness({ target: 'sandbox' });
    const { code } = await h.run(noTerminal(), ...COMPONENTS, '--yes');
    expect(code).toBe(0);
    expect(deploymentsOf(h.target).map((d) => d.checkOnly)).toEqual([true, false]);
  });

  it('lists what it would deploy in a dry run, and sends nothing to either org', async () => {
    const h = harness();
    const { code, stdout } = await h.run(noTerminal(), ...COMPONENTS, '--dry-run');

    expect(code).toBe(0);
    expect(h.sent).toEqual([]);
    expect(h.source.metadata.retrieve).not.toHaveBeenCalled();
    expect(h.target.metadata.deploy).not.toHaveBeenCalled();
    expect(stdout).toContain('  ApexClass Invoicing\n  CustomField Account.Region__c\n');
    expect(stdout).toContain('dry run: nothing was sent to SRC or TGT');
  });

  it('deploys nothing when the validation fails, and exits 3 as a failed validation does', async () => {
    const h = harness({ targetDeploys: [REFUSED] });
    const { code, stdout } = await h.run(noTerminal(), ...COMPONENTS, '--yes');

    expect(code).toBe(3);
    expect(h.sent.map((r) => r.type)).toEqual(['compare:validate-deployment']);
    expect(deploymentsOf(h.target).map((d) => d.checkOnly)).toEqual([true]);
    expect(stdout).toContain(
      '    failed           ApexClass Invoicing — Variable does not exist: total (line 12, column 5)',
    );
    expect(stdout).toContain('the validation did not succeed: nothing was deployed');
  });

  it('says a deployment the target refused was rolled back whole, and exits 3', async () => {
    const h = harness({ targetDeploys: [{}, REFUSED] });
    const { code, stdout } = await h.run(noTerminal(), ...COMPONENTS, '--yes');

    expect(code).toBe(3);
    expect(stdout).toContain('  deployment 0Af000000000002: Failed, no success');
    expect(stdout).toContain('rolled back: TGT kept nothing');

    const again = harness({ targetDeploys: [{}, REFUSED] });
    const json = await again.run(noTerminal(), ...COMPONENTS, '--yes', '--json');
    expect((JSON.parse(json.stdout) as { deploy: { outcome: string } }).deploy.outcome).toBe(
      'rolled-back',
    );
  });

  it('names the deployment whose status it could no longer read, which may go on in the target, where --json gave it no id', async () => {
    const h = harness();
    // The reads of a status tried again come at once.
    vi.spyOn(DEFAULT_WAITING, 'sleep').mockImplementation(() => Promise.resolve());
    const answers = h.target.metadata.checkDeployStatus.getMockImplementation() as (
      id: string,
    ) => Promise<unknown>;
    h.target.metadata.checkDeployStatus.mockImplementation((id: string) =>
      id.endsWith('2') ? Promise.reject(new Error('read ECONNRESET')) : answers(id),
    );

    const { code, stdout, stderr } = await h.run(noTerminal(), ...COMPONENTS, '--yes', '--json');

    expect(code).toBe(1);
    expect((JSON.parse(stdout) as { deploy: Record<string, unknown> }).deploy).toMatchObject({
      outcome: 'deployment-unsettled',
      validationId: '0Af000000000001',
      deploymentId: '0Af000000000002',
    });
    expect(stderr).toContain(
      'Deployment 0Af000000000002 was sent, and its status could not be read 5 times in a row',
    );
  });

  it('answers --json with both reports and what came of the deployment', async () => {
    const h = harness();
    const { stdout, stderr } = await h.run(noTerminal(), ...COMPONENTS, '--yes', '--json');

    const answer = JSON.parse(stdout) as {
      tool: string;
      results: Array<{ op: string; answer: { outcome: string } }>;
      deploy: Record<string, unknown>;
    };
    expect(answer.tool).toBe('sandforge-compare');
    expect(answer.results.map((r) => [r.op, r.answer.outcome])).toEqual([
      ['validate-deployment', 'answered'],
      ['deploy', 'answered'],
    ]);
    expect(answer.deploy).toMatchObject({
      source: 'SRC',
      target: 'TGT',
      testLevel: 'RunLocalTests',
      outcome: 'deployed',
      validationId: '0Af000000000001',
      deploymentId: '0Af000000000002',
    });
    expect(stderr).toContain('deployment 0Af000000000002: Succeeded, success');
  });
});

describe('sandforge compare --deploy to a sandbox marked Staging', () => {
  const MARKED = 'TGT is a sandbox marked Staging, which may hold real data.';
  const UNCONFIRMED =
    `${MARKED} SandForge asks before metadata is deployed there. Deployment refused; give ` +
    '--accept-staging to deploy it all the same. Nothing was deployed.';

  beforeEach(() => keepStagingMark(TARGET_ID, true));
  afterEach(() => keepStagingMark(TARGET_ID, false));

  it('is refused with --yes, exit 1, before either org is sent a request', async () => {
    const h = harness({ target: 'sandbox' });
    const { code, stdout, stderr } = await h.run(noTerminal(), ...COMPONENTS, '--yes', '--json');

    expect(code).toBe(1);
    expect(h.sent).toEqual([]);
    expect(h.source.metadata.retrieve).not.toHaveBeenCalled();
    expect(h.target.metadata.deploy).not.toHaveBeenCalled();
    expect(stderr).toContain(`refused (STAGING_UNCONFIRMED): ${UNCONFIRMED}`);
    expect(JSON.parse(stdout)).toMatchObject({
      tool: 'sandforge-compare',
      results: [],
      deploy: { target: 'TGT', outcome: 'refused' },
      refused: { code: 'STAGING_UNCONFIRMED', message: UNCONFIRMED },
    });
  });

  it('says so in a dry run, exit 1, under the keys every dry run gives', async () => {
    const h = harness({ target: 'sandbox' });
    const { code, stdout } = await h.run(noTerminal(), ...COMPONENTS, '--dry-run', '--json');

    expect(code).toBe(1);
    expect(h.sent).toEqual([]);
    expect(JSON.parse(stdout)).toMatchObject({
      deploy: { outcome: 'dry-run' },
      wouldBeRefused: [UNCONFIRMED],
      wouldBeRefusedCodes: ['STAGING_UNCONFIRMED'],
    });
  });

  it('deploys with --yes once the line accepts it, and says nothing of it in its dry run', async () => {
    const h = harness({ target: 'sandbox' });
    const accepted = [...COMPONENTS, '--accept-staging'];

    const dry = await h.run(noTerminal(), ...accepted, '--dry-run', '--json');
    expect(dry.code).toBe(0);
    expect(JSON.parse(dry.stdout)).not.toHaveProperty('wouldBeRefused');

    expect((await h.run(noTerminal(), ...accepted, '--yes')).code).toBe(0);
    expect(deploymentsOf(h.target).map((d) => d.checkOnly)).toEqual([true, false]);
  });

  it('says it in the question of the alias, asked once', async () => {
    const h = harness({ target: 'sandbox' });
    const typed = terminal('TGT');
    const { code } = await h.run(typed, ...COMPONENTS);

    expect(code).toBe(0);
    expect(typed.said()).toBe(`${MARKED} Type TGT to deploy it: `);
    expect(deploymentsOf(h.target).map((d) => d.checkOnly)).toEqual([true, false]);
  });

  it('refuses --accept-staging without --deploy, the one request of the command that writes', async () => {
    const h = harness({ target: 'sandbox' });
    const { code, stderr } = await h.run(noTerminal(), '--op', 'drift', '--accept-staging');

    expect(code).toBe(2);
    expect(stderr).toContain('--accept-staging goes with --deploy');
  });
});

describe('sandforge compare --deploy, stopped', () => {
  /*
   * A Metadata API deployment goes on in the target once it is sent: a stop
   * cannot call it back. The run stopped as nothing else did, killed by the
   * signal with nothing said, and the id that Setup › Deployment Status
   * follows the deployment by was never printed.
   */

  it('stops on a Ctrl-C while the target deploys, names the deployment that goes on there, and exits 130', async () => {
    const h = harness({ stop: { signal: 'SIGINT', during: 'deployment' } });
    const { code, stdout, stderr } = await h.run(noTerminal(), ...COMPONENTS, '--yes');

    expect(code).toBe(130);
    expect(stderr).toContain(
      'interrupted: the run stops waiting on TGT and says what it sent there ' +
        '(Ctrl-C again ends it at once)',
    );
    expect(stdout).toContain(
      '  stopped while TGT deployed the components as 0Af000000000002: the deployment goes on ' +
        'in TGT, which keeps what it deploys unless it fails and is rolled back whole. ' +
        'Setup › Deployment Status follows it as 0Af000000000002, and can cancel it there ' +
        'while it runs.',
    );
    expect(stdout).not.toContain('deployed to TGT, which lists it');
    expect(h.sent.map((r) => r.type)).toEqual(['compare:validate-deployment', 'compare:deploy']);
  });

  it('records the deployment a stop let go of in the audit trail of its store, as left running, with its id', async () => {
    // The run ended with no entry: the handler records a deployment once it
    // ends, and the process ended before it did.
    const h = harness({ stop: { signal: 'SIGINT', during: 'deployment' } });
    const { stdout } = await h.run(noTerminal(), ...COMPONENTS, '--yes');

    expect(stdout).toContain('The audit trail of the store records it as left running.');
    const { entries } = new AuditTrailStore(
      fileConfigStore(join(h.dir, 'configStore.json')),
    ).list();
    expect(entries).toEqual([
      expect.objectContaining({
        action: 'metadata_deploy',
        orgId: TARGET_ID,
        sourceOrgId: SOURCE_ID,
        outcome: 'unsettled',
        details: { deployId: '0Af000000000002' },
      }),
    ]);
  });

  it.each([['deployment' as const], ['sending' as const]])(
    'says once, and as no error, the deployment a stop let go of (%s)',
    async (during) => {
      // A real run printed it three times before its own line, twice as an
      // error: "[ERR] compare:deploy: Deployment … goes on in the target
      // org…", then "! compare:error: Deployment … goes on…".
      const h = harness({ stop: { signal: 'SIGINT', during } });
      const { stdout, stderr } = await h.run(noTerminal(), ...COMPONENTS, '--yes');

      const said = stdout + stderr;
      expect(said).not.toContain('[ERR]');
      expect(said).not.toContain('compare:error');
      expect(said.match(/goes on (in|there)/g)).toHaveLength(1);
      expect(stdout).toContain('The audit trail of the store records it as left running.');
    },
  );

  it('records a deployment a stop let go of on its way, its id not yet back, as left running', async () => {
    const h = harness({ stop: { signal: 'SIGTERM', during: 'sending' } });
    await h.run(noTerminal(), ...COMPONENTS, '--yes');

    const { entries } = new AuditTrailStore(
      fileConfigStore(join(h.dir, 'configStore.json')),
    ).list();
    expect(entries).toEqual([
      expect.objectContaining({ action: 'metadata_deploy', outcome: 'unsettled', details: {} }),
    ]);
  });

  it('stops on a SIGTERM as on a Ctrl-C, with its own exit code', async () => {
    const h = harness({ stop: { signal: 'SIGTERM', during: 'deployment' } });
    const { code, stdout, stderr } = await h.run(noTerminal(), ...COMPONENTS, '--yes');

    expect(code).toBe(143);
    expect(stdout).toContain('the deployment goes on in TGT');
    // A CI job cancelled, or a closed terminal: nobody is there to press Ctrl-C.
    expect(stderr).toContain(
      'interrupted: the run stops waiting on TGT and says what it sent there ' +
        '(a second signal ends it at once)',
    );
    expect(stderr).not.toContain('Ctrl-C');
  });

  it('says a deployment stopped on its way may have reached the target, its id not yet back', async () => {
    const h = harness({ stop: { signal: 'SIGINT', during: 'sending' } });
    const { code, stdout } = await h.run(noTerminal(), ...COMPONENTS, '--yes');

    expect(code).toBe(130);
    expect(stdout).toContain(
      '  stopped while the deployment of validation 0Af000000000001 was on its way to TGT: ' +
        'if TGT took it, the deployment goes on there, and Setup › Deployment Status follows it.',
    );
  });

  it('deploys nothing once stopped at the question, and says the validation changed nothing', async () => {
    const h = harness();
    const typed = stoppedAtTheQuestion('SIGINT');
    const { code, stdout, stderr } = await h.run(typed, ...COMPONENTS);

    // The question's line ends once, then the stop says itself: a blank line
    // came between the two, the question ending its line after the stop had.
    expect(stderr).toContain(
      'Type TGT to deploy it: \ninterrupted: the run stops waiting on TGT and says what it ' +
        'sent there (Ctrl-C again ends it at once)\n',
    );
    expect(stderr).not.toContain('\n\n');

    expect(code).toBe(130);
    expect(h.sent.map((r) => r.type)).toEqual(['compare:validate-deployment']);
    expect(deploymentsOf(h.target).map((d) => d.checkOnly)).toEqual([true]);
    expect(stdout).toContain(
      '  stopped at the question: nothing was deployed to TGT. The validation 0Af000000000001 ' +
        'changed nothing there.',
    );
    expect(stdout).not.toContain('what was typed is not TGT');
  });

  it('deploys nothing once stopped while the target validates, and names the validation, which keeps nothing', async () => {
    const h = harness({ stop: { signal: 'SIGINT', during: 'validation' } });
    const { code, stdout } = await h.run(noTerminal(), ...COMPONENTS, '--yes');

    expect(code).toBe(130);
    expect(h.sent.map((r) => r.type)).toEqual(['compare:validate-deployment']);
    expect(deploymentsOf(h.target).map((d) => d.checkOnly)).toEqual([true]);
    expect(stdout).toContain(
      '  stopped while TGT validated the components as 0Af000000000001: nothing was deployed ' +
        'to TGT. The validation goes on there check-only and keeps nothing; Setup › Deployment ' +
        'Status lists it.',
    );
  });

  it('deploys nothing once stopped while the source packs the components', async () => {
    const h = harness({ stop: { signal: 'SIGHUP', during: 'retrieval' } });
    const { code, stdout, stderr } = await h.run(noTerminal(), ...COMPONENTS, '--yes');

    expect(code).toBe(129);
    expect(stderr).toContain('(a second signal ends it at once)');
    expect(h.target.metadata.deploy).not.toHaveBeenCalled();
    expect(stdout).toContain(
      '  stopped before TGT gave the validation an id: nothing was deployed to TGT, and a ' +
        'validation, check-only, keeps nothing there.',
    );
  });

  it('answers --json with how far the run went and the ids it was given', async () => {
    const h = harness({ stop: { signal: 'SIGINT', during: 'deployment' } });
    const { code, stdout, stderr } = await h.run(noTerminal(), ...COMPONENTS, '--yes', '--json');

    expect(code).toBe(130);
    const answer = JSON.parse(stdout) as {
      results: Array<{ op: string }>;
      deploy: Record<string, unknown>;
    };
    expect(answer.results.map((r) => r.op)).toEqual(['validate-deployment']);
    expect(answer.deploy).toMatchObject({
      outcome: 'interrupted',
      stoppedDuring: 'deployment',
      validationId: '0Af000000000001',
      deploymentId: '0Af000000000002',
    });
    expect(stderr).toContain('the deployment goes on in TGT');
  });

  it('says a stop while it connects the orgs, before anything is sent, and exits with its code', async () => {
    // A SIGTERM there ended the process on 143 with nothing said: the
    // listener was set only once the orgs were connected and the dry run read.
    const h = harness({ stop: { signal: 'SIGTERM', during: 'connection' } });
    const { code, stdout, stderr } = await h.run(noTerminal(), ...COMPONENTS, '--yes', '--json');

    expect(code).toBe(143);
    expect(h.sent).toEqual([]);
    expect(stderr).toContain(
      'interrupted: the run stops waiting on TGT and says what it sent there ' +
        '(a second signal ends it at once)',
    );
    expect(stderr).toContain(
      '  stopped while connecting to SRC and TGT: nothing was sent to either org.',
    );
    expect((JSON.parse(stdout) as { deploy: Record<string, unknown> }).deploy).toMatchObject({
      outcome: 'interrupted',
      stoppedDuring: 'connection',
    });
  });

  it('lets the stop signals go once the run is over', async () => {
    const before = ['SIGINT', 'SIGTERM', 'SIGHUP'].map((s) => process.listenerCount(s));
    const h = harness();
    await h.run(noTerminal(), ...COMPONENTS, '--yes');

    expect(['SIGINT', 'SIGTERM', 'SIGHUP'].map((s) => process.listenerCount(s))).toEqual(before);
  });
});

describe('sandforge compare, stopped while it compares', () => {
  /*
   * A comparison only reads, and a validation keeps nothing; a Ctrl-C ended
   * either with nothing said, and the validation the target ran on was never
   * named.
   */

  it('names the validation a Ctrl-C stops --validate in, which keeps nothing, and exits 130', async () => {
    const h = harness({ stop: { signal: 'SIGINT', during: 'validation' } });
    const { code, stdout, stderr } = await h.run(noTerminal(), '--validate', 'ApexClass:Invoicing');

    expect(code).toBe(130);
    expect(stderr).toContain(
      'interrupted: the run stops waiting on SRC and TGT and says what it sent them ' +
        '(Ctrl-C again ends it at once)',
    );
    expect(stdout).toContain(
      '  stopped while TGT validated the component as 0Af000000000001: nothing was deployed ' +
        'to TGT. The validation goes on there check-only and keeps nothing; Setup › Deployment ' +
        'Status lists it.',
    );
    expect(deploymentsOf(h.target).map((d) => d.checkOnly)).toEqual([true]);
  });

  it('answers --json with where a stop found the comparison and the validation it names', async () => {
    const h = harness({ stop: { signal: 'SIGHUP', during: 'validation' } });
    const { code, stdout } = await h.run(
      noTerminal(),
      '--validate',
      'ApexClass:Invoicing',
      '--json',
    );

    expect(code).toBe(129);
    const answer = JSON.parse(stdout) as { results: unknown[]; interrupted: unknown };
    expect(answer.results).toEqual([]);
    expect(answer.interrupted).toEqual({
      stoppedDuring: 'validate-deployment',
      validationId: '0Af000000000001',
    });
  });

  it('says a diff stopped while it reads wrote nothing to either org', async () => {
    const h = harness({ stop: { signal: 'SIGINT', during: 'listing' } });
    const { code, stdout } = await h.run(noTerminal(), '--op', 'execute', '--type', 'CustomField');

    expect(code).toBe(130);
    expect(stdout).toContain(
      '  stopped during compare:execute: a comparison only reads, and nothing was written to ' +
        'either org.',
    );
  });

  it('says a stop while it connects the orgs, before any comparison is sent', async () => {
    const h = harness({ stop: { signal: 'SIGTERM', during: 'connection' } });
    const { code, stdout } = await h.run(noTerminal(), '--op', 'drift');

    expect(code).toBe(143);
    expect(h.sent).toEqual([]);
    expect(stdout).toContain(
      '  stopped while connecting to SRC and TGT: nothing was sent to either org.',
    );
  });
});

describe('sandforge compare, a diff', () => {
  /** Two fields only the source holds, one only the target holds: the counts tell the signs apart. */
  const fields = { source: ['Account.Gate__c', 'Account.Tier__c'], target: ['Account.Old__c'] };

  it('marks the fields only the source holds +, to deploy, as the page does, where it printed "-1 removed"', async () => {
    const h = harness({ fields });
    const { code, stdout } = await h.run(noTerminal(), '--op', 'execute', '--type', 'CustomField');

    expect(code).toBe(0);
    expect(stdout).toContain(
      '+2 only in the source  -1 only in the target  ~0 modified  =0 unchanged  ?0 not compared',
    );
    expect(stdout).toContain('  only in the source CustomField: Account.Gate__c, Account.Tier__c');
    expect(stdout).toContain('  only in the target CustomField: Account.Old__c');
  });

  it('runs the default operations that need no category when none is given, and says the diff was left out', async () => {
    // Its help gave the first four as the default; given no category, the
    // line was refused, exit 2, for a diff nobody had asked for.
    const h = harness({ fields });
    const { code, stdout } = await h.run(noTerminal());

    expect(code).toBe(0);
    expect(h.sent.map((r) => r.type)).toEqual([
      'compare:permissions',
      'compare:snapshots',
      'compare:drift',
    ]);
    expect(stdout).toContain(
      'no --type or --all-types: the diff is left out, as the page runs none with no ' +
        'category ticked; give --type <Type> or --all-types to diff the metadata',
    );
  });

  it('reads by content as many components as --read-budget asks for, says what that costs, and waits for it', async () => {
    const h = harness({ fields });
    const { code, stdout } = await h.run(
      noTerminal(),
      '--op',
      'execute',
      '--type',
      'CustomField',
      '--read-budget',
      '2000',
    );

    expect(code).toBe(0);
    expect(h.sent[0]?.payload).toMatchObject({ types: ['CustomField'], readBudget: 2000 });
    // The page's five minutes, and the 270 s the larger bound reads for beyond its 90.
    expect(h.sent[0]?.timeoutMs).toBe(5 * 60_000 + 270_000);
    expect(stdout).toContain(
      'the diff reads by content up to 2000 components from each org: up to 200 readMetadata ' +
        'calls in each org, and no read started after 360 s',
    );
    expect(stdout).toContain('(2000 per org, 360 s)');
  });

  it('names the changes in --json beside the page’s answer, which keeps its published words', async () => {
    const h = harness({ fields });
    const { stdout } = await h.run(
      noTerminal(),
      '--op',
      'execute',
      '--type',
      'CustomField',
      '--json',
    );

    const answer = JSON.parse(stdout) as {
      results: Array<{
        op: string;
        answer: { message: { payload: { diffs: Array<{ fullName: string; status: string }> } } };
        changes?: Record<string, string[]>;
      }>;
    };
    const [execute] = answer.results;
    expect(execute?.changes).toEqual({
      onlyInSource: ['CustomField:Account.Gate__c', 'CustomField:Account.Tier__c'],
      onlyInTarget: ['CustomField:Account.Old__c'],
      modified: [],
    });
    // The page's own message, unchanged: `removed` is only in the source.
    expect(execute?.answer.message.payload.diffs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ fullName: 'Account.Gate__c', status: 'removed' }),
        expect.objectContaining({ fullName: 'Account.Old__c', status: 'added' }),
      ]),
    );
  });
});

describe('sandforge compare --validate', () => {
  it('names --deploy once a validation succeeds, where it said this tool never deploys', async () => {
    const h = harness();
    const { code, stdout } = await h.run(noTerminal(), '--validate', 'ApexClass:Invoicing');

    expect(code).toBe(0);
    expect(h.sent.map((r) => r.type)).toEqual(['compare:validate-deployment']);
    expect(stdout).toContain('--deploy in place of each --validate deploys it');
    expect(stdout).not.toContain('never deploys');
  });
});

describe('progressLines', () => {
  /** A progress message of request `operationId`. */
  const progress = (operationId: string, currentStep: string, done: number, total: number) => ({
    id: 'p',
    type: 'operation:progress',
    timestamp: 0,
    payload: { operationId, currentStep, processedRecords: done, totalRecords: total },
  });

  it('says each move of the request it follows, in the Deploy tab’s words, and nothing else', () => {
    const said: string[] = [];
    const lines = progressLines((line) => said.push(line));
    lines.follow('cli-deploy-1');
    lines.onPost(progress('cli-deploy-1', 'components', 0, 2));
    lines.onPost(progress('cli-deploy-1', 'components', 0, 2));
    lines.onPost(progress('wv-other', 'components', 1, 2));
    lines.onPost(progress('cli-deploy-1', 'tests', 3, 40));
    lines.follow(undefined);
    lines.onPost(progress('cli-deploy-1', 'tests', 4, 40));

    expect(said).toEqual([
      '  checking the components: 0 of 2',
      '  running the Apex tests: 3 of 40',
    ]);
  });
});

describe('parseArgs, deploying', () => {
  const base = ['node', 'sandforge-compare.ts', '--source', 'SRC', '--target', 'TGT'];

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
      parseArgs([...base, ...args]);
    } catch {
      // `process.exit` is stubbed to throw so the parse stops where it would.
    }
    return { code, message };
  }

  it('reads the components to deploy, the tests, --yes and --dry-run', () => {
    const args = parseArgs([...base, '--deploy', 'Layout:Order-Order Layout', '--dry-run']);
    expect(args.deploy).toEqual({
      components: [{ componentType: 'Layout', fullName: 'Order-Order Layout' }],
      testLevel: 'NoTestRun',
      runTests: [],
      testsAdvised: false,
      yes: false,
      dryRun: true,
    });
    expect(args.operations).toEqual([]);
  });

  it('names --deploy when asked for the deploy operation, where it said the tool never deploys', () => {
    const { code, message } = refuse('--op', 'deploy');
    expect(code).toBe(2);
    expect(message).toContain('--deploy Type:Name');
    expect(message).not.toContain('never deploys');
  });

  it.each([
    ['--validate beside it, since it validates first', ['--validate', 'ApexClass:A']],
    ['--op beside it', ['--op', 'drift']],
    ['a comparison flag beside it', ['--type', 'ApexClass']],
    ['--read-budget beside it', ['--read-budget', '2000']],
    ['--dry-run and --yes together', ['--dry-run', '--yes']],
    ['a type a deployment does not carry', ['--deploy', 'Profile:Admin']],
  ])('refuses --deploy with %s', (_what, extra) => {
    const line = extra[0] === '--deploy' ? extra : ['--deploy', 'ApexClass:Invoicing', ...extra];
    expect(refuse(...line).code).toBe(2);
  });

  it.each([['--yes'], ['--dry-run']])('refuses %s without --deploy, which alone writes', (flag) => {
    const { code, message } = refuse('--op', 'drift', flag);
    expect(code).toBe(2);
    expect(message).toContain('--deploy');
  });
});
