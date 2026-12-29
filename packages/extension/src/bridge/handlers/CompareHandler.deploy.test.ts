import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { BaseMessage, DeploymentReport } from '@sandforge/shared';
import { CompareHandler } from './CompareHandler.js';
import type { HandlerDeps, InfraServices } from './HandlerTypes.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import type { Waiting } from '../../modules/compare/MetadataDeployer.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';

/*
 * The deployment path of Compare through the handler: the real deployer, the
 * real Production Guard; only the two connections are stand-ins, each
 * recording what the Metadata API was asked.
 */

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';

const mockGetConn = vi.mocked(getJsforceConnection);

/** No wait at all: every check comes straight after the last. */
const instant: Waiting = {
  pollMs: 0,
  retrieveTimeoutMs: 60_000,
  deployTimeoutMs: 60_000,
  sleep: () => Promise.resolve(),
  now: () => 0,
};

/** The Metadata API of one org, answering as a sandbox does. */
function orgApi(
  options: {
    retrieveMessages?: Array<{ fileName: string; problem: string }>;
    fileProperties?: Array<Record<string, string>>;
    deployResult?: Record<string, unknown>;
  } = {},
) {
  let deployments = 0;
  const metadata = {
    retrieve: vi.fn(() => Promise.resolve({ id: '09S000000000001' })),
    checkRetrieveStatus: vi.fn(() =>
      Promise.resolve({
        done: true,
        success: true,
        status: 'Succeeded',
        zipFile: 'UEsDBBQ=',
        fileProperties: options.fileProperties ?? [],
        messages: options.retrieveMessages ?? [],
      }),
    ),
    deploy: vi.fn(() => {
      deployments += 1;
      return Promise.resolve({ id: `0Af00000000000${deployments}` });
    }),
    checkDeployStatus: vi.fn((id: string) =>
      Promise.resolve({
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
              componentType: 'Layout',
              fullName: 'Order-Order Layout',
              success: true,
              created: true,
            },
          ],
          componentFailures: [],
        },
        ...options.deployResult,
      }),
    ),
  };
  return { version: '66.0', metadata, limitInfo: undefined };
}

type OrgApi = ReturnType<typeof orgApi>;

/** `api` as a connection stored at `stored`, whose org serves up to `newest` (`GET /services/data`). */
function served(api: OrgApi, stored: string, newest: string): OrgApi {
  return {
    ...api,
    version: stored,
    request: vi.fn((url: string) =>
      url === '/services/data'
        ? Promise.resolve([{ version: '62.0' }, { version: newest }])
        : Promise.reject(new Error(`not served: ${url}`)),
    ),
  } as OrgApi;
}

function createDeps(orgTypes: Record<string, string | undefined>): HandlerDeps {
  let idCounter = 0;
  return {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
    stateSync: {} as HandlerDeps['stateSync'],
    orgManager: {
      getOrg: vi.fn((orgId: string) =>
        orgId in orgTypes ? { orgType: orgTypes[orgId] } : undefined,
      ),
    } as unknown as HandlerDeps['orgManager'],
    orgRegistry: {} as HandlerDeps['orgRegistry'],
    configStore: {} as HandlerDeps['configStore'],
    secretVault: {} as HandlerDeps['secretVault'],
    authProvider: {} as HandlerDeps['authProvider'],
    sfdxBridge: {} as HandlerDeps['sfdxBridge'],
    nextId: () => String(++idCounter),
  };
}

const COMPONENTS = [
  { componentType: 'ApexClass', fullName: 'Invoicing' },
  { componentType: 'Layout', fullName: 'Order-Order Layout' },
];

const validateRequest = (payload: Record<string, unknown> = {}) =>
  inboundRequest({
    id: 'req-validate',
    type: 'compare:validate-deployment',
    timestamp: Date.now(),
    payload: {
      sourceOrgId: 'src',
      targetOrgId: 'tgt',
      components: COMPONENTS,
      testLevel: 'NoTestRun',
      ...payload,
    },
  });

const deployRequest = (payload: Record<string, unknown>) =>
  inboundRequest({ id: 'req-deploy', type: 'compare:deploy', timestamp: Date.now(), payload });

describe('CompareHandler deployments', () => {
  let deps: HandlerDeps;
  let handler: CompareHandler;
  let source: OrgApi;
  let target: OrgApi;

  const posted = () =>
    (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls.map(
      (call) => call[0] as BaseMessage & { payload: Record<string, unknown> },
    );
  const answer = (type: string) => posted().find((m) => m.type === type);
  const report = (type: string) => answer(type)?.payload.report as DeploymentReport;
  const error = () => answer('compare:error');

  const connect = (src: OrgApi, tgt: OrgApi) => {
    source = src;
    target = tgt;
    mockGetConn.mockImplementation((orgId: string) =>
      Promise.resolve((orgId === 'src' ? source : target) as never),
    );
  };

  beforeEach(() => {
    vi.clearAllMocks();
    deps = createDeps({ src: 'Sandbox', tgt: 'Sandbox' });
    handler = new CompareHandler(deps, { waiting: instant });
    connect(orgApi(), orgApi());
  });

  describe('compare:validate-deployment', () => {
    it('retrieves the components from the source and validates them check-only in the target', async () => {
      await handler.handle(validateRequest());

      expect(source.metadata.retrieve).toHaveBeenCalledTimes(1);
      expect(source.metadata.deploy).not.toHaveBeenCalled();
      expect(target.metadata.retrieve).not.toHaveBeenCalled();
      expect(target.metadata.deploy).toHaveBeenCalledTimes(1);
      const [zip, options] = target.metadata.deploy.mock.calls[0] as unknown as [
        string,
        Record<string, unknown>,
      ];
      expect(zip).toBe('UEsDBBQ=');
      expect(options).toMatchObject({
        checkOnly: true,
        testLevel: 'NoTestRun',
        rollbackOnError: true,
        purgeOnDelete: false,
      });

      const response = answer('compare:validate-deployment:response');
      expect(response?.correlationId).toBe('req-validate');
      expect(report('compare:validate-deployment:response')).toMatchObject({
        deployId: '0Af000000000001',
        checkOnly: true,
        success: true,
        sourceOrgId: 'src',
        targetOrgId: 'tgt',
        components: [
          { componentType: 'ApexClass', fullName: 'Invoicing', outcome: 'changed' },
          { componentType: 'Layout', fullName: 'Order-Order Layout', outcome: 'created' },
        ],
      });
    });

    it('packs the components in the source at the newest API version both orgs serve, whatever versions they were stored at', async () => {
      // Packed at the lower of the stored versions, an org added by password
      // (62.0) beside one imported before the last release (65.0) packed at
      // 62.0 what both orgs hold at 66.0: what a later version added was not
      // in the package.
      connect(served(orgApi(), '62.0', '66.0'), served(orgApi(), '65.0', '66.0'));

      await handler.handle(validateRequest());

      const [request] = source.metadata.retrieve.mock.calls[0] as unknown as [
        { apiVersion: number; unpackaged: { version: string } },
      ];
      expect(request.apiVersion).toBe(66);
      expect(request.unpackaged.version).toBe('66.0');
      expect([source.version, target.version]).toEqual(['66.0', '66.0']);
      expect(report('compare:validate-deployment:response').apiVersion).toBe('66.0');
    });

    it('packs at the newest version the older org serves, never at a later one of the source', async () => {
      connect(served(orgApi(), '66.0', '67.0'), served(orgApi(), '66.0', '66.0'));

      await handler.handle(validateRequest());

      const [request] = source.metadata.retrieve.mock.calls[0] as unknown as [
        { apiVersion: number; unpackaged: { version: string } },
      ];
      expect(request.unpackaged.version).toBe('66.0');
    });

    it('runs the named tests when asked for them, and only then names them', async () => {
      await handler.handle(
        validateRequest({ testLevel: 'RunSpecifiedTests', runTests: ['InvoicingTest'] }),
      );
      await handler.handle(validateRequest({ testLevel: 'RunLocalTests', runTests: ['Ignored'] }));

      const [first, second] = target.metadata.deploy.mock.calls.map(
        (call) => (call as unknown as [string, Record<string, unknown>])[1],
      );
      expect(first).toMatchObject({ testLevel: 'RunSpecifiedTests', runTests: ['InvoicingTest'] });
      expect(second).toMatchObject({ testLevel: 'RunLocalTests' });
      expect(second).not.toHaveProperty('runTests');
    });

    it('refuses a production target before asking the source for anything', async () => {
      deps = createDeps({ src: 'Sandbox', tgt: 'Production' });
      handler = new CompareHandler(deps, { waiting: instant });

      await handler.handle(validateRequest());

      expect(source.metadata.retrieve).not.toHaveBeenCalled();
      expect(target.metadata.deploy).not.toHaveBeenCalled();
      expect(error()?.payload).toMatchObject({
        code: 'GUARD_BLOCKED',
        message:
          'Operation blocked by Production Guard: SandForge deploys metadata only to a sandbox, ' +
          'a scratch org or a Developer Edition org, not to the production org tgt: bring the ' +
          'change there through your release process, as a change set or a deployment from ' +
          'source control.',
      });
      expect(error()?.correlationId).toBe('req-validate');
    });

    it('treats a target whose type it does not know as production', async () => {
      deps = createDeps({ src: 'Sandbox' });
      handler = new CompareHandler(deps, { waiting: instant });

      await handler.handle(validateRequest());

      expect(target.metadata.deploy).not.toHaveBeenCalled();
      expect(error()?.payload.code).toBe('GUARD_BLOCKED');
    });

    it('sends nothing to the target when the source says a package installed a component', async () => {
      connect(
        orgApi({
          fileProperties: [
            {
              type: 'ApexClass',
              fullName: 'Invoicing',
              namespacePrefix: 'ns',
              manageableState: 'installed',
            },
          ],
        }),
        orgApi(),
      );

      await handler.handle(validateRequest());

      expect(target.metadata.deploy).not.toHaveBeenCalled();
      expect(error()?.payload).toMatchObject({ code: 'MANAGED' });
      expect(String(error()?.payload.message)).toContain('ApexClass Invoicing');
      // One by one, for the command line, which has no box to untick.
      expect(error()?.payload.managed).toEqual([
        { componentType: 'ApexClass', fullName: 'Invoicing' },
      ]);
    });

    it('reports a component the source no longer holds, and keeps no validation to deploy', async () => {
      connect(
        orgApi({
          retrieveMessages: [
            {
              fileName: 'package.xml',
              problem: "Entity of type 'Layout' named 'Order-Order Layout' cannot be found",
            },
          ],
        }),
        orgApi(),
      );

      await handler.handle(validateRequest());
      const validated = report('compare:validate-deployment:response');
      expect(validated.success).toBe(false);
      expect(validated.components).toContainEqual(
        expect.objectContaining({ fullName: 'Order-Order Layout', outcome: 'not_retrieved' }),
      );

      await handler.handle(
        deployRequest({ validationId: validated.deployId as string, targetOrgId: 'tgt' }),
      );
      expect(target.metadata.deploy).toHaveBeenCalledTimes(1);
      expect(error()?.payload.code).toBe('NOT_VALIDATED');
    });

    it('says where the run stands, under the id of the request that started it', async () => {
      await handler.handle(validateRequest());

      const progress = posted().filter((m) => m.type === 'operation:progress');
      expect(progress.length).toBeGreaterThan(0);
      for (const message of progress) expect(message.payload.operationId).toBe('req-validate');
      expect(progress[0].payload).toMatchObject({ currentStep: 'retrieve', totalRecords: 2 });
    });

    it('says the deployment goes on in the org when it outlasts the wait', async () => {
      const slow = orgApi({ deployResult: { done: false, status: 'InProgress' } });
      connect(orgApi(), slow);
      let clock = 0;
      handler = new CompareHandler(deps, {
        waiting: { ...instant, deployTimeoutMs: 120_000, now: () => (clock += 60_000) },
      });

      await handler.handle(validateRequest());

      expect(error()?.payload.code).toBe('STILL_RUNNING');
      expect(String(error()?.payload.message)).toContain('Setup › Deployment Status');
    });

    it('names the deployment the target runs in its progress, the id Setup › Deployment Status follows it by', async () => {
      // A command line stopped in the middle of a deployment had no id to
      // name: the org's goes in the answer, which never came.
      const slow = orgApi({ deployResult: { done: false, status: 'InProgress' } });
      connect(orgApi(), slow);
      let clock = 0;
      handler = new CompareHandler(deps, {
        waiting: { ...instant, deployTimeoutMs: 120_000, now: () => (clock += 60_000) },
      });

      await handler.handle(validateRequest());

      const progress = posted().filter((m) => m.type === 'operation:progress');
      const deploying = progress.filter((m) => m.payload.currentStep === 'components');
      expect(deploying.length).toBeGreaterThan(0);
      for (const message of deploying) expect(message.payload.deployId).toBe('0Af000000000001');
      // The source's packing is no deployment of the target's.
      for (const message of progress.filter((m) => m.payload.currentStep === 'retrieve')) {
        expect(message.payload).not.toHaveProperty('deployId');
      }
    });

    it.each([
      ['a permission set', { components: [{ componentType: 'PermissionSet', fullName: 'Sales' }] }],
      ['a type that is not one', { components: [{ componentType: 'Other', fullName: 'X' }] }],
      ['the same component twice', { components: [COMPONENTS[0], COMPONENTS[0]] }],
      ['named tests without a name', { testLevel: 'RunSpecifiedTests', runTests: [] }],
      [
        'a test name that is not a class name',
        { testLevel: 'RunSpecifiedTests', runTests: ['A; B'] },
      ],
      ['one org as source and target', { targetOrgId: 'src' }],
    ])('refuses a request naming %s', async (_what, payload) => {
      await handler.handle(validateRequest(payload));

      expect(source.metadata.retrieve).not.toHaveBeenCalled();
      expect(error()?.payload.code).toBe('INVALID_PAYLOAD');
    });
  });

  describe('compare:deploy', () => {
    async function validated(): Promise<string> {
      await handler.handle(
        validateRequest({ testLevel: 'RunSpecifiedTests', runTests: ['InvoicingTest'] }),
      );
      return report('compare:validate-deployment:response').deployId as string;
    }

    it('deploys the package the validation checked, with the same tests, for real this time', async () => {
      const validationId = await validated();

      await handler.handle(deployRequest({ validationId, targetOrgId: 'tgt' }));

      expect(source.metadata.retrieve).toHaveBeenCalledTimes(1);
      expect(target.metadata.deploy).toHaveBeenCalledTimes(2);
      const [zip, options] = target.metadata.deploy.mock.calls[1] as unknown as [
        string,
        Record<string, unknown>,
      ];
      expect(zip).toBe('UEsDBBQ=');
      expect(options).toMatchObject({
        checkOnly: false,
        testLevel: 'RunSpecifiedTests',
        runTests: ['InvoicingTest'],
        rollbackOnError: true,
        purgeOnDelete: false,
      });
      expect(answer('compare:deploy:response')?.correlationId).toBe('req-deploy');
      expect(report('compare:deploy:response')).toMatchObject({
        deployId: '0Af000000000002',
        checkOnly: false,
        success: true,
      });
    });

    it('deploys at the version it validated at, where the connection made for the deployment held the one stored for the target', async () => {
      const src = served(orgApi(), '62.0', '66.0');
      const tgt = served(orgApi(), '65.0', '66.0');
      connect(src, tgt);
      // A new connection for each request, at the stored version, as
      // getJsforceConnection makes them.
      const made: OrgApi[] = [];
      mockGetConn.mockImplementation((orgId: string) => {
        const conn = { ...(orgId === 'src' ? src : tgt) };
        made.push(conn);
        return Promise.resolve(conn as never);
      });
      const sendDeploy = tgt.metadata.deploy.getMockImplementation();
      const sentAt: string[] = [];
      tgt.metadata.deploy.mockImplementation(() => {
        sentAt.push((made.at(-1) as OrgApi).version);
        return (sendDeploy as () => Promise<{ id: string }>)();
      });
      const validationId = await validated();

      await handler.handle(deployRequest({ validationId, targetOrgId: 'tgt' }));

      expect(made).toHaveLength(3);
      expect(sentAt).toEqual(['66.0', '66.0']);
      expect(report('compare:deploy:response')).toMatchObject({
        success: true,
        apiVersion: '66.0',
      });
    });

    it('deploys a validation once', async () => {
      const validationId = await validated();

      await handler.handle(deployRequest({ validationId, targetOrgId: 'tgt' }));
      await handler.handle(deployRequest({ validationId, targetOrgId: 'tgt' }));

      expect(target.metadata.deploy).toHaveBeenCalledTimes(2);
      expect(error()?.payload.code).toBe('NOT_VALIDATED');
    });

    it('refuses to deploy what it never validated', async () => {
      await handler.handle(deployRequest({ validationId: '0Af000000000009', targetOrgId: 'tgt' }));

      expect(target.metadata.deploy).not.toHaveBeenCalled();
      expect(error()?.payload).toMatchObject({ code: 'NOT_VALIDATED' });
      expect(String(error()?.payload.message)).toContain('Nothing was deployed');
    });

    it('refuses to deploy a validation that failed', async () => {
      connect(
        orgApi(),
        orgApi({
          deployResult: {
            status: 'Failed',
            success: false,
            details: {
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
          },
        }),
      );
      const validationId = await validated();

      await handler.handle(deployRequest({ validationId, targetOrgId: 'tgt' }));

      expect(target.metadata.deploy).toHaveBeenCalledTimes(1);
      expect(error()?.payload.code).toBe('NOT_VALIDATED');
    });

    it('refuses a validation run in another org than the one named', async () => {
      const validationId = await validated();

      await handler.handle(deployRequest({ validationId, targetOrgId: 'elsewhere' }));

      expect(target.metadata.deploy).toHaveBeenCalledTimes(1);
      expect(error()?.payload.code).toBe('TARGET_MISMATCH');
    });

    it('asks the Production Guard again, with the target as it stands now', async () => {
      const validationId = await validated();
      (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({
        orgType: 'Production',
      });

      await handler.handle(deployRequest({ validationId, targetOrgId: 'tgt' }));

      expect(target.metadata.deploy).toHaveBeenCalledTimes(1);
      expect(error()?.payload.code).toBe('GUARD_BLOCKED');
    });

    it('has the guard the extension wired judge the deployment', async () => {
      const guard = new ProductionGuard();
      deps.infraServices = { productionGuard: guard } as unknown as HandlerDeps['infraServices'];
      const validationId = await validated();
      const check = vi.spyOn(guard, 'check');

      await handler.handle(deployRequest({ validationId, targetOrgId: 'tgt' }));

      expect(check.mock.calls.map(([request]) => request)).toEqual([
        {
          orgId: 'tgt',
          orgTier: 'development',
          operation: 'deploy',
          objectName: 'ApexClass, Layout',
          recordCount: 2,
          module: 'compare',
        },
      ]);
    });

    it('deploys nothing when the confirmation the guard asks for is declined', async () => {
      const guard = {
        check: vi.fn(() => ({
          allowed: true,
          requiresConfirmation: true,
          warnings: [],
          impactSummary: 'DEPLOY 2 component(s)',
        })),
        confirmIfNeeded: vi.fn(() => Promise.resolve(false)),
      };
      deps.infraServices = { productionGuard: guard } as unknown as HandlerDeps['infraServices'];
      const validationId = await validated();

      await handler.handle(deployRequest({ validationId, targetOrgId: 'tgt' }));

      expect(target.metadata.deploy).toHaveBeenCalledTimes(1);
      expect(error()?.payload).toMatchObject({ code: 'GUARD_DECLINED', retryable: true });
    });

    describe('in the audit trail', () => {
      /** A window store the trail is written to, as the extension wires it. */
      function trail(): ConfigStore {
        const store = new ConfigStore(new InMemoryConfigStoreBackend());
        store.initialize();
        deps.configStore = store;
        return store;
      }

      it('records a deployment once: its outcome, the decision and what it did per type', async () => {
        const store = trail();
        const validationId = await validated();
        // A validation writes nothing, and records nothing.
        expect(new AuditTrailStore(store).list().entries).toEqual([]);

        await handler.handle(deployRequest({ validationId, targetOrgId: 'tgt' }));

        const { entries } = new AuditTrailStore(store).list();
        expect(entries).toHaveLength(1);
        expect(entries[0]).toMatchObject({
          action: 'metadata_deploy',
          module: 'compare',
          operationId: 'req-deploy',
          orgId: 'tgt',
          sourceOrgId: 'src',
          outcome: 'success',
          guard: 'allowed',
          details: { deployId: '0Af000000000002' },
        });
        expect(entries[0].objects).toEqual(
          expect.arrayContaining([
            { objectApiName: 'ApexClass', created: 0, updated: 1, deleted: 0, failed: 0 },
            { objectApiName: 'Layout', created: 1, updated: 0, deleted: 0, failed: 0 },
          ]),
        );
      });

      /** The target's status of every deployment after the validation: still running. */
      function stillRunning(): void {
        target.metadata.checkDeployStatus.mockImplementation((id: string) =>
          Promise.resolve({
            id,
            done: false,
            status: 'InProgress',
            numberComponentsTotal: 2,
            numberComponentsDeployed: 1,
            numberComponentErrors: 0,
            numberTestsTotal: 0,
          } as never),
        );
      }

      it('records a deployment that outlasts its wait as left running, with its id, where it recorded a failure', async () => {
        // It goes on in the target, which may well deploy it: the trail said
        // it had failed.
        const store = trail();
        let clock = 0;
        handler = new CompareHandler(deps, {
          waiting: { ...instant, deployTimeoutMs: 120_000, now: () => (clock += 60_000) },
        });
        const validationId = await validated();
        stillRunning();

        await handler.handle(deployRequest({ validationId, targetOrgId: 'tgt' }));

        expect(error()?.payload.code).toBe('STILL_RUNNING');
        expect(new AuditTrailStore(store).list().entries).toEqual([
          expect.objectContaining({
            action: 'metadata_deploy',
            outcome: 'unsettled',
            guard: 'allowed',
            details: { deployId: '0Af000000000002' },
          }),
        ]);
      });

      it('has a deployment as left running, with its id, from the moment the org gives it, and its end in its place', async () => {
        const store = trail();
        const validationId = await validated();
        const during: Array<[unknown, unknown]> = [];
        const answers = target.metadata.checkDeployStatus.getMockImplementation() as (
          id: string,
        ) => Promise<never>;
        target.metadata.checkDeployStatus.mockImplementation((id: string) => {
          during.push(
            ...new AuditTrailStore(store)
              .list()
              .entries.map((e): [unknown, unknown] => [e.outcome, e.details]),
          );
          return answers(id);
        });

        await handler.handle(deployRequest({ validationId, targetOrgId: 'tgt' }));

        expect(during[0]).toEqual(['unsettled', { deployId: '0Af000000000002' }]);
        const { entries } = new AuditTrailStore(store).list();
        expect(entries.map((e) => [e.outcome, e.details])).toEqual([
          ['success', { deployId: '0Af000000000002' }],
        ]);
      });

      it('leaves that entry behind when VS Code is closed, reloaded or killed in the middle, which ended with none', async () => {
        const backend = new InMemoryConfigStoreBackend();
        const store = new ConfigStore(backend);
        store.initialize();
        deps.configStore = store;
        const validationId = await validated();
        // The window goes while the org works: nothing after this answer runs.
        const asked = new Promise<void>((resolve) => {
          target.metadata.checkDeployStatus.mockImplementation(() => {
            resolve();
            return new Promise(() => undefined);
          });
        });

        void handler.handle(deployRequest({ validationId, targetOrgId: 'tgt' }));
        await asked;

        const reopened = new ConfigStore(backend);
        reopened.initialize();
        expect(new AuditTrailStore(reopened).list().entries).toEqual([
          expect.objectContaining({
            action: 'metadata_deploy',
            operationId: 'req-deploy',
            orgId: 'tgt',
            sourceOrgId: 'src',
            outcome: 'unsettled',
            guard: 'allowed',
            details: { deployId: '0Af000000000002' },
          }),
        ]);
      });

      it('answers a deployment whose status it could no longer read as left running, with its id, where one dropped request answered it as failed', async () => {
        const store = trail();
        const validationId = await validated();
        let reads = 0;
        const answers = target.metadata.checkDeployStatus.getMockImplementation() as (
          id: string,
        ) => Promise<never>;
        target.metadata.checkDeployStatus.mockImplementation((id: string) => {
          reads += 1;
          return reads === 1 ? Promise.reject(new Error('read ECONNRESET')) : answers(id);
        });

        await handler.handle(deployRequest({ validationId, targetOrgId: 'tgt' }));

        expect(report('compare:deploy:response')).toMatchObject({ success: true });
        expect(error()).toBeUndefined();

        (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mockClear();
        const lost = await validated();
        target.metadata.checkDeployStatus.mockImplementation(() =>
          Promise.reject(new Error('read ECONNRESET')),
        );
        await handler.handle(deployRequest({ validationId: lost, targetOrgId: 'tgt' }));

        expect(error()?.payload).toMatchObject({
          code: 'STILL_RUNNING',
          leftRunning: true,
          deployId: '0Af000000000004',
        });
        expect(String(error()?.payload.message)).toContain('read ECONNRESET');
        expect(
          new AuditTrailStore(store).list().entries.map((e) => [e.outcome, e.details]),
        ).toEqual(
          expect.arrayContaining([
            ['success', { deployId: '0Af000000000002' }],
            ['unsettled', { deployId: '0Af000000000004' }],
          ]),
        );
      });

      it('answers a deployment it leaves running as left running, its id beside the code, and logs it as no error', async () => {
        // Logged "[ERR] compare:deploy: …", the deployment the org went on
        // with read as a failure on the command line that stopped waiting.
        trail();
        let clock = 0;
        handler = new CompareHandler(deps, {
          waiting: { ...instant, deployTimeoutMs: 120_000, now: () => (clock += 60_000) },
        });
        const validationId = await validated();
        stillRunning();

        await handler.handle(deployRequest({ validationId, targetOrgId: 'tgt' }));

        expect(error()?.payload).toMatchObject({
          code: 'STILL_RUNNING',
          leftRunning: true,
          deployId: '0Af000000000002',
        });
        const logged = (deps.log as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));
        expect(logged.filter((line) => line.includes('[ERR]'))).toEqual([]);
        expect(logged).toContainEqual(
          expect.stringContaining('[INFO] compare:deploy: left running'),
        );
      });

      it('stops following a deployment once whoever waits on it lets it go, records it as left running, and answers', async () => {
        // A command line stopped in the middle of a deployment ended with no
        // entry: the handler records one only once the deployment ends.
        const store = trail();
        const validationId = await validated();
        const letGo = new AbortController();
        deps.infraServices = {
          deploymentsLetGo: letGo.signal,
        } as Partial<InfraServices> as InfraServices;
        target.metadata.checkDeployStatus.mockImplementation(() => {
          letGo.abort();
          return new Promise(() => undefined);
        });

        await handler.handle(deployRequest({ validationId, targetOrgId: 'tgt' }));

        expect(error()?.payload.code).toBe('STILL_RUNNING');
        expect(String(error()?.payload.message)).toContain('0Af000000000002');
        expect(new AuditTrailStore(store).list().entries).toEqual([
          expect.objectContaining({
            action: 'metadata_deploy',
            operationId: 'req-deploy',
            outcome: 'unsettled',
            details: { deployId: '0Af000000000002' },
          }),
        ]);
      });

      it('records a deployment let go on its way, its id not yet back, as left running with no id', async () => {
        const store = trail();
        const validationId = await validated();
        const letGo = new AbortController();
        deps.infraServices = {
          deploymentsLetGo: letGo.signal,
        } as Partial<InfraServices> as InfraServices;
        target.metadata.deploy.mockImplementation(() => {
          letGo.abort();
          return new Promise(() => undefined);
        });

        await handler.handle(deployRequest({ validationId, targetOrgId: 'tgt' }));

        expect(new AuditTrailStore(store).list().entries).toEqual([
          expect.objectContaining({ action: 'metadata_deploy', outcome: 'unsettled', details: {} }),
        ]);
      });

      it('sends no deployment once let go before it is sent, and records it as stopped', async () => {
        const store = trail();
        const validationId = await validated();
        const letGo = new AbortController();
        letGo.abort();
        deps.infraServices = {
          deploymentsLetGo: letGo.signal,
        } as Partial<InfraServices> as InfraServices;

        await handler.handle(deployRequest({ validationId, targetOrgId: 'tgt' }));

        expect(target.metadata.deploy).toHaveBeenCalledTimes(1);
        expect(new AuditTrailStore(store).list().entries).toEqual([
          expect.objectContaining({
            action: 'metadata_deploy',
            outcome: 'stopped',
            details: { code: 'ABORTED_BEFORE_START' },
          }),
        ]);
      });

      it('records a deployment the guard stopped, with the decision that stopped it', async () => {
        const store = trail();
        const validationId = await validated();
        (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({
          orgType: 'Production',
        });

        await handler.handle(deployRequest({ validationId, targetOrgId: 'tgt' }));

        expect(new AuditTrailStore(store).list().entries).toEqual([
          expect.objectContaining({
            action: 'metadata_deploy',
            outcome: 'stopped',
            guard: 'refused',
          }),
        ]);
      });
    });

    it('refuses a request that describes what to deploy instead of naming a validation', async () => {
      const validationId = await validated();

      await handler.handle(
        deployRequest({ validationId, targetOrgId: 'tgt', components: COMPONENTS }),
      );

      expect(target.metadata.deploy).toHaveBeenCalledTimes(1);
      expect(error()?.payload.code).toBe('INVALID_PAYLOAD');
    });
  });
});
