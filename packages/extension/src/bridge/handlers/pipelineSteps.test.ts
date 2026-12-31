import { describe, it, expect, vi, beforeEach } from 'vitest';
import type {
  CompareResult,
  PipelineApprovalRecord,
  PipelineStep,
  PipelineStepType,
  SyncExecutionResult,
  SyncFieldsSince,
  SyncFullReadReason,
  SyncObjectResult,
} from '@sandforge/shared';
import { stepPieces } from '@sandforge/shared';
import { ApprovalGate } from '../../modules/automation/ApprovalGate.js';
import { StepCancelledError, StepExecutor } from '../../modules/automation/StepExecutor.js';
import type { StepContext } from '../../modules/automation/StepExecutor.js';
import type { HealthSignal } from '../../modules/monitor/HealthCheck.js';
import type { HealthSignalName } from '../../modules/monitor/MonitorOpsFactory.js';
import { deltaReadWords, describeSyncConfigs, registerPipelineSteps } from './pipelineSteps.js';
import type { PipelineStepRunners, SyncGuardVerdict } from './pipelineSteps.js';

/** Two registered orgs, by id, and the names the user knows them by. */
const ORGS: Record<string, string> = { 'org-a': 'uat', 'org-b': 'dev' };

/** A snapshot of `objects`, as DataOps answers one. */
function snapshot(operationId: string, objects: Array<[string, number, boolean?]>) {
  return {
    operationId,
    objects: objects.map(([objectApiName, recordCount, truncated = false]) => ({
      objectApiName,
      recordCount,
      truncated,
    })),
    totalRecords: objects.reduce((sum, [, count]) => sum + count, 0),
    partial: objects.some(([, , truncated]) => truncated === true),
    timestamp: '2026-09-23T00:00:00.000Z',
  };
}

/** A comparison, as the Compare flow answers one. */
function comparison(): CompareResult {
  return {
    configId: 'cfg-1',
    sourceOrgId: 'org-a',
    targetOrgId: 'org-b',
    mode: 'metadata',
    summary: {
      totalItems: 12,
      added: 2,
      removed: 1,
      modified: 3,
      unchanged: 5,
      notCompared: 1,
      byType: {},
    },
    content: {
      compared: 8,
      notCompared: { unreadable: 1, read_failed: 0, over_budget: 0 },
      budget: { components: 400, seconds: 120 },
    },
    diffs: [],
    timestamp: '2026-09-23T00:00:00.000Z',
    duration: 1500,
  };
}

/** A health signal as the Monitor reads one. */
function signal(overrides: Partial<HealthSignal> & Pick<HealthSignal, 'name'>): HealthSignal {
  return { status: 'ok', score: 100, message: 'fine', ...overrides };
}

function runners(overrides: Partial<PipelineStepRunners> = {}): PipelineStepRunners {
  let next = 0;
  return {
    orgName: (orgId) => ORGS[orgId],
    newId: () => `snap-${++next}`,
    backup: vi.fn(async (request) => snapshot(request.operationId, [['Account', 3]])),
    compare: vi.fn(async () => comparison()),
    readOrgHealth: vi.fn(async (_orgId: string, signals: readonly HealthSignalName[]) =>
      signals.map((name) => signal({ name, message: `${name} fine` })),
    ),
    notify: vi.fn(),
    ...overrides,
  };
}

function step(
  type: PipelineStepType,
  config: Record<string, unknown>,
  extra: Partial<PipelineStep> = {},
): PipelineStep {
  return { id: `s-${type}`, name: 'Step', type, config, continueOnError: false, ...extra };
}

function context(overrides: Partial<StepContext> = {}): StepContext {
  return {
    variables: {},
    previousResults: [],
    pipelineId: 'p-1',
    pipelineName: 'Nightly check',
    runId: 'run-1',
    ...overrides,
  };
}

describe('registerPipelineSteps', () => {
  let executor: StepExecutor;
  let flows: PipelineStepRunners;

  beforeEach(() => {
    executor = new StepExecutor();
    flows = runners();
    registerPipelineSteps(executor, flows);
  });

  describe('the steps that write to an org', () => {
    it.each(['restore', 'delete'] as const)(
      'still refuses a %s step: it runs from its own page',
      (type) => {
        const refusal = executor.check(step(type, {}));
        expect(refusal).toContain('run only from their own pages (DataOps)');
        expect(refusal).not.toMatch(/\byet\b/);
      },
    );
  });

  describe('Approval', () => {
    /** An answer, as the gate gives one. */
    function answered(record: PipelineApprovalRecord): PipelineStepRunners['askApproval'] {
      return vi.fn(async () => record);
    }

    function withApproval(askApproval: PipelineStepRunners['askApproval']): StepExecutor {
      const own = new StepExecutor();
      registerPipelineSteps(own, runners({ askApproval }));
      return own;
    }

    it('is refused before the run where there is no window to ask in', () => {
      expect(executor.check(step('approval', {}))).toBe(
        'Approval step "Step" cannot ask anyone: there is no VS Code window to ask in.',
      );
    });

    it('is refused before the run for a wait it cannot keep, or a message too long', () => {
      const own = withApproval(answered({ decision: 'approved', at: 'now' }));
      expect(own.check(step('approval', { timeoutMinutes: 0 }))).toContain(
        'from 1 to 1440 (a day)',
      );
      expect(own.check(step('approval', { message: 'x'.repeat(501) }))).toContain(
        'longer than 500 characters',
      );
      expect(own.check(step('approval', {}))).toBeUndefined();
    });

    it('asks for an hour by default, with the message, and goes on once approved', async () => {
      const askApproval = answered({
        decision: 'approved',
        via: 'notification',
        at: '2026-10-13T08:00:20.000Z',
        by: 'sha256:0123456789ab',
      });
      const own = withApproval(askApproval);

      const result = await own.execute(
        step('approval', { message: '  Check the comparison first.  ' }),
        context(),
      );

      expect(askApproval).toHaveBeenCalledWith(
        {
          stepId: 's-approval',
          stepName: 'Step',
          pipelineName: 'Nightly check',
          message: 'Check the comparison first.',
          timeoutMs: 3_600_000,
        },
        expect.any(AbortSignal),
      );
      expect(result.status).toBe('completed');
      expect(result.summary).toBe(
        'Approved in the VS Code notification at 2026-10-13T08:00:20.000Z.',
      );
      expect(result.approval).toEqual({
        decision: 'approved',
        via: 'notification',
        at: '2026-10-13T08:00:20.000Z',
        by: 'sha256:0123456789ab',
      });
    });

    it('fails, rejected, when the person rejects it on the page', async () => {
      const own = withApproval(
        answered({ decision: 'rejected', via: 'page', at: '2026-10-13T08:01:00.000Z' }),
      );

      const result = await own.execute(step('approval', {}), context());

      expect(result.status).toBe('failed');
      expect(result.error).toBe(
        'Approval step "Step" was rejected on the Automation page at 2026-10-13T08:01:00.000Z.',
      );
      expect(result.approval?.decision).toBe('rejected');
    });

    it('fails, not approved in time, when nobody answers within its wait', async () => {
      const askApproval = answered({ decision: 'timedOut', at: '2026-10-13T08:05:00.000Z' });
      const own = withApproval(askApproval);

      const result = await own.execute(step('approval', { timeoutMinutes: 5 }), context());

      expect(askApproval).toHaveBeenCalledWith(
        expect.objectContaining({ timeoutMs: 300_000 }),
        expect.any(AbortSignal),
      );
      expect(result.status).toBe('failed');
      expect(result.error).toBe(
        'Approval step "Step" was not approved in time: nobody answered within 5 minutes.',
      );
    });

    it('is refused on the command line with no terminal, and names --approve as the way on', () => {
      const own = new StepExecutor();
      registerPipelineSteps(own, runners({ ranFrom: 'commandLine' }));
      const gate = step('approval', {}, { name: 'Go?' });

      expect(own.check(gate, { steps: [gate], index: 0, declared: new Set() })).toBe(
        'Approval step "Go?" cannot ask anyone: this run has no terminal to ask in. Run it in a ' +
          'terminal, or answer it ahead with --approve "Go?".',
      );
      // Checked on its own, as it runs, it is not told what comes after it.
      expect(own.check(gate)).toBe(
        'Approval step "Go?" cannot ask anyone: this run has no terminal to ask in. Run it in a terminal.',
      );
    });

    it('on the command line, sends to a terminal an Approval that stands before a write to a sandbox marked Staging', () => {
      const flows = runners({
        ranFrom: 'commandLine',
        orgTier: (orgId) => (orgId === 'org-b' ? 'staging' : 'development'),
        savedSeedTemplate: () => undefined,
      });
      const own = new StepExecutor();
      registerPipelineSteps(own, flows);
      const gate = step('approval', {}, { name: 'Go?' });
      const steps = [gate, step('seed', { orgId: 'org-b', templateId: 'prebuilt-minimal-demo' })];

      expect(own.check(gate, { steps, index: 0, declared: new Set() })).toBe(
        'Approval step "Go?" cannot ask anyone: this run has no terminal to ask in. Run it in a ' +
          'terminal: it stands before a write to dev, a sandbox marked Staging, which only a ' +
          'person at a terminal approves, never --approve.',
      );
      // A second Approval stands for the writes after it: --approve answers the first.
      const second = step('approval', {}, { id: 's-second', name: 'Again' });
      expect(
        own.check(gate, {
          steps: [gate, second, ...steps.slice(1)],
          index: 0,
          declared: new Set(),
        }),
      ).toContain('or answer it ahead with --approve "Go?"');
    });

    it.each([
      ['terminal', 'approved', 'Approved at the terminal at 2026-11-14T02:00:00.000Z.'],
      [
        'commandLine',
        'approved',
        'Approved ahead, on the command line (--approve) at 2026-11-14T02:00:00.000Z.',
      ],
    ] as const)('says an answer given %s where it was given', async (via, decision, said) => {
      const own = withApproval(answered({ decision, via, at: '2026-11-14T02:00:00.000Z' }));

      const result = await own.execute(step('approval', {}), context());

      expect(result.summary).toBe(said);
      expect(result.approval?.via).toBe(via);
    });

    it('says a rejection typed at the terminal where it was typed', async () => {
      const own = withApproval(
        answered({ decision: 'rejected', via: 'terminal', at: '2026-11-14T02:00:00.000Z' }),
      );

      const result = await own.execute(step('approval', {}), context());

      expect(result.error).toBe(
        'Approval step "Step" was rejected at the terminal at 2026-11-14T02:00:00.000Z.',
      );
    });

    it('lets go of the question when the run is cancelled while it waits', async () => {
      const gate = new ApprovalGate({ ask: () => new Promise(() => undefined) });
      const own = withApproval((ask, signal) => gate.ask({ ...ask, operationId: 'op-1' }, signal));
      const run = new AbortController();

      const pending = own.execute(step('approval', {}), context({ signal: run.signal }));
      await Promise.resolve();
      expect(gate.isWaiting('op-1', 's-approval')).toBe(true);
      run.abort();
      const result = await pending;

      expect(result.status).toBe('stopped');
      expect(result.error).toBe('Approval step "Step" was stopped before anyone answered.');
      expect(gate.isWaiting('op-1', 's-approval')).toBe(false);
    });
  });

  describe('Sync', () => {
    /** A saved Sync configuration, as the Sync page stores one. */
    function savedConfig(overrides: Record<string, unknown> = {}): Record<string, unknown> {
      return {
        id: 'cfg-1',
        name: 'Accounts to dev',
        description: '',
        sourceOrgId: 'org-a',
        targetOrgId: 'org-b',
        direction: 'source_to_target',
        mode: 'full',
        objects: [
          {
            objectApiName: 'Account',
            operation: 'upsert',
            externalIdField: 'Ext_Id__c',
            batchSize: 200,
            fieldMappings: [],
            transformRules: [],
            excludedFields: [],
            addOnFields: [],
            insertOrder: 0,
          },
        ],
        conflictStrategy: 'source_wins',
        enableRollback: false,
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-01T00:00:00.000Z',
        ...overrides,
      };
    }

    /** What Sync's run answers, counts and all. */
    function syncResult(overrides: Partial<SyncExecutionResult> = {}): SyncExecutionResult {
      return {
        configId: 'cfg-1',
        operationId: 'sync-op-1',
        status: 'success',
        objectResults: [
          {
            objectApiName: 'Account',
            operation: 'upsert',
            processed: 12,
            success: 12,
            failed: 0,
            skipped: 0,
            conflictCount: 0,
            errors: [],
          },
        ],
        totalProcessed: 12,
        totalSuccess: 12,
        totalFailed: 0,
        totalSkipped: 0,
        duration: 900,
        timestamp: '2026-10-13T08:02:00.000Z',
        ...overrides,
      };
    }

    function syncFlows(
      guard: SyncGuardVerdict,
      overrides: Partial<PipelineStepRunners> = {},
    ): PipelineStepRunners {
      const configs: Record<string, unknown> = { 'cfg-1': savedConfig() };
      return runners({
        savedSyncConfig: (id) => configs[id],
        listSyncConfigs: () => Object.values(configs),
        syncGuard: vi.fn(() => guard),
        runSync: vi.fn(async () => syncResult()),
        ...overrides,
      });
    }

    function withSync(flowsForSync: PipelineStepRunners): StepExecutor {
      const own = new StepExecutor();
      registerPipelineSteps(own, flowsForSync);
      return own;
    }

    const sync = step('sync', { configId: 'cfg-1' });
    const approval = step('approval', {});
    const alone = { steps: [sync], index: 0, declared: new Set<string>() };
    const afterApproval = { steps: [approval, sync], index: 1, declared: new Set<string>() };

    it('is refused where Sync is not available', () => {
      expect(executor.check(sync, alone)).toBe(
        'Sync step "Step" cannot run here: Sync is not available in this window.',
      );
    });

    it('refuses a step that names no configuration, one deleted, and one that no longer validates', () => {
      const own = withSync(
        syncFlows(
          { decision: 'allowed' },
          {
            savedSyncConfig: (id) =>
              id === 'old' ? savedConfig({ id: 'old', dryRun: true }) : undefined,
          },
        ),
      );

      expect(own.check(step('sync', {}), alone)).toBe(
        'Sync step "Step" names no saved Sync configuration: choose the one it runs.',
      );
      expect(own.check(step('sync', { configId: 'gone' }), alone)).toBe(
        'Sync step "Step" names a Sync configuration that is no longer saved (gone): choose another.',
      );
      expect(own.check(step('sync', { configId: 'old' }), alone)).toContain(
        'names a Sync configuration that no longer validates (dryRun:',
      );
    });

    it('refuses a target Production Guard asks about unless an Approval step comes before it', () => {
      const own = withSync(syncFlows({ decision: 'asks' }));

      expect(own.check(sync, alone)).toBe(
        'Sync step "Step" writes to dev, which Production Guard asks about before a write, and ' +
          'nobody may be there to answer when the pipeline runs: put an Approval step before it.',
      );
      expect(own.check(sync, afterApproval)).toBeUndefined();
    });

    it('lets a target the guard lets through run with no Approval step', () => {
      expect(withSync(syncFlows({ decision: 'allowed' })).check(sync, alone)).toBeUndefined();
    });

    it('refuses retries, where a try that timed out went on writing beside the next one', () => {
      const own = withSync(syncFlows({ decision: 'allowed' }));

      expect(own.check({ ...sync, retries: 1 }, alone)).toBe(
        'Sync step "Step" is given retries, and is never tried again: a try that timed out may ' +
          'still be writing, and a second one would copy its records again. Set its retries to 0.',
      );
      expect(own.check({ ...sync, retries: 0 }, alone)).toBeUndefined();
    });

    it('refuses what the guard refuses, an Approval step before it or not', () => {
      const own = withSync(
        syncFlows({ decision: 'refused', reason: 'delete is not allowed on production org org-b' }),
      );

      expect(own.check(sync, afterApproval)).toBe(
        'Sync step "Step" writes where Production Guard refuses it, whatever anyone answers: ' +
          'delete is not allowed on production org org-b.',
      );
    });

    it('runs after an approval, hands the guard that answer, and carries Sync’s counts and summary', async () => {
      const runSync = vi.fn(async () =>
        Object.assign(syncResult(), { summary: { delta: { since: '2026-10-12', read: 12 } } }),
      );
      const own = withSync(syncFlows({ decision: 'asks' }, { runSync }));
      const signal = new AbortController().signal;

      const result = await own.execute(
        sync,
        context({
          signal,
          previousResults: [
            {
              stepId: 's-approval',
              stepName: 'Before',
              stepType: 'approval',
              status: 'completed',
              approval: { decision: 'approved', via: 'page', at: '2026-10-13T08:01:00.000Z' },
            },
          ],
        }),
      );

      expect(runSync).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'cfg-1', targetOrgId: 'org-b' }),
        { approved: true },
        expect.any(AbortSignal),
      );
      expect(result.status).toBe('completed');
      expect(result.summary).toBe(
        'Synced "Accounts to dev" into dev: 12 records written, 0 failed and 0 skipped of 12 read.',
      );
      expect(result.output).toMatchObject({
        configId: 'cfg-1',
        operationId: 'sync-op-1',
        totalProcessed: 12,
        totalSuccess: 12,
        totalFailed: 0,
        objects: [{ objectApiName: 'Account', operation: 'upsert', success: 12 }],
        summary: { delta: { since: '2026-10-12', read: 12 } },
      });
    });

    it('runs into a sandbox with no approval, and tells the guard nobody approved', async () => {
      const runSync = vi.fn(async () => syncResult());
      const own = withSync(syncFlows({ decision: 'allowed' }, { runSync }));

      await own.execute(sync, context());

      expect(runSync).toHaveBeenCalledWith(
        expect.anything(),
        { approved: false },
        expect.any(AbortSignal),
      );
    });

    it('tells the guard nobody approved when the Approval before it was rejected', async () => {
      const runSync = vi.fn(async () => syncResult());
      const own = withSync(syncFlows({ decision: 'asks' }, { runSync }));

      await own.execute(
        sync,
        context({
          previousResults: [
            {
              stepId: 's-approval',
              stepName: 'Before',
              stepType: 'approval',
              status: 'failed',
              approval: { decision: 'rejected', via: 'page', at: '2026-10-13T08:01:00.000Z' },
            },
          ],
        }),
      );

      expect(runSync).toHaveBeenCalledWith(
        expect.anything(),
        { approved: false },
        expect.any(AbortSignal),
      );
    });

    it('refuses before the first step, in the mode everything, files nobody accepted as they are, and takes them once accepted', () => {
      const files = { maxFileSizeMB: 5, maxRunMB: 50 };
      const checked = (config: Record<string, unknown>, mode?: 'standard' | 'everything') =>
        withSync(
          syncFlows(
            { decision: 'allowed' },
            {
              savedSyncConfig: () => savedConfig(config),
              ...(mode ? { syncMode: () => mode } : {}),
            },
          ),
        ).check(sync, alone);

      expect(checked({ files }, 'everything')).toBe(
        'Sync step "Step" copies the files of its records, and anonymizes the records in the ' +
          'mode everything, as sandforge.anonymization.mode asks: a file cannot be anonymized, ' +
          'its content and its name go as the source holds them. Accept under Options on the ' +
          'Sync page that the files are copied as they are, or turn the copy off, and save the ' +
          'configuration.',
      );
      expect(checked({ files, anonymize: true }, 'everything')).toContain(
        'in the mode everything, as its configuration says anonymize: true: a file',
      );
      // The two ways it names, and a configuration that does not anonymize.
      expect(checked({ files: { ...files, acceptedAsIs: true } }, 'everything')).toBeUndefined();
      expect(checked({}, 'everything')).toBeUndefined();
      expect(checked({ files, anonymize: false }, 'everything')).toBeUndefined();
      // As before in the mode standard, and where no setting is read.
      expect(checked({ files }, 'standard')).toBeUndefined();
      expect(checked({ files, anonymize: true }, 'standard')).toBeUndefined();
      expect(checked({ files })).toBeUndefined();
    });

    it('says the mode its records went in, when the editor asks for everything, and nothing in the mode standard', async () => {
      const line = async (
        mode: 'standard' | 'everything',
        config: Record<string, unknown>,
        result: Partial<SyncExecutionResult>,
      ): Promise<string | undefined> => {
        const ran = await withSync(
          syncFlows(
            { decision: 'allowed' },
            {
              syncMode: () => mode,
              savedSyncConfig: () => savedConfig(config),
              runSync: vi.fn(async () => syncResult(result)),
            },
          ),
        ).execute(sync, context());
        return ran.summary ?? ran.error;
      };
      const anonymization = {
        fields: { Account: ['Name'] },
        matchedAsRead: { Account: 'Email__c' },
        keysAsRead: { Account: ['Tax_Id__c'] },
        saltFingerprint: '0123456789ab',
        saltSource: 'secretStorage' as const,
      };
      const counts =
        'Synced "Accounts to dev" into dev: 12 records written, 0 failed and 0 skipped of 12 read';

      expect(await line('everything', {}, { anonymization })).toBe(
        `${counts}; personal data in the mode everything, as sandforge.anonymization.mode asks, ` +
          'but for the keys that go as the source holds them (Account.Email__c, Account.Tax_Id__c).',
      );
      expect(
        await line(
          'everything',
          { anonymize: true },
          {
            anonymization: { ...anonymization, matchedAsRead: undefined, keysAsRead: undefined },
            status: 'partial',
            totalFailed: 1,
          },
        ),
      ).toContain(
        '1 failed and 0 skipped of 12 read; personal data in the mode everything, as its ' +
          'configuration says anonymize: true',
      );
      expect(await line('everything', { anonymize: false }, {})).toBe(
        `${counts}; personal data copied as the source holds it, but for emails and phone ` +
          'numbers unless kept: its configuration says anonymize: false, which ' +
          'sandforge.anonymization.mode does not change.',
      );
      // A run that stopped before it anonymized anything claims nothing.
      expect(await line('everything', {}, {})).toBe(`${counts}.`);
      expect(await line('standard', {}, {})).toBe(`${counts}.`);
      expect(await line('standard', { anonymize: true }, { anonymization })).toBe(`${counts}.`);
    });

    it('says, when it anonymizes, that the records an earlier run copied were left as they are, and what to do', async () => {
      // Seen live: the pipeline run again with everything asked read past the
      // two people the first run had copied, and said "2 skipped", no more.
      const again = async (mode: 'standard' | 'everything') =>
        withSync(
          syncFlows(
            { decision: 'allowed' },
            {
              syncMode: () => mode,
              runSync: vi.fn(async () => {
                const result = syncResult({
                  totalProcessed: 0,
                  totalSuccess: 0,
                  totalSkipped: 2,
                });
                return {
                  ...result,
                  objectResults: [{ ...result.objectResults[0], skipped: 2, alreadyCopied: 2 }],
                };
              }),
            },
          ),
        ).execute(sync, context());

      const ran = await again('everything');
      expect(ran.summary).toBe(
        'Synced "Accounts to dev" into dev: 0 records written, 0 failed and 2 skipped of 0 read; ' +
          '2 records an earlier run copied left as they are, not anonymized by this run: if that ' +
          "earlier run did not anonymize, they keep the source's personal data, and if it ran in " +
          "SandForge 1.95 or earlier, what a name such as an opportunity's holds of it; delete " +
          'what that run created and run this again, or mask them in the target with Data ' +
          'operations.',
      );
      expect(ran.output?.['objects']).toEqual([expect.objectContaining({ alreadyCopied: 2 })]);
      expect((await again('standard')).summary).toMatch(/2 skipped of 0 read\.$/);
    });

    it('fails a run that wrote part of its records, with the counts', async () => {
      const own = withSync(
        syncFlows(
          { decision: 'allowed' },
          {
            runSync: vi.fn(async () =>
              syncResult({ status: 'partial', totalSuccess: 9, totalFailed: 3 }),
            ),
          },
        ),
      );

      const result = await own.execute(sync, context());

      expect(result.status).toBe('failed');
      expect(result.error).toBe(
        'Sync step "Step" ran "Accounts to dev" into dev and did not complete: ' +
          '9 records written, 3 failed and 0 skipped of 12 read.',
      );
      expect(result.output).toMatchObject({ totalFailed: 3 });
    });

    it('names the code and the message of what the org refused, grouped by code, in its line and its output', async () => {
      // Run from a terminal, a step whose org refused two leads said "2
      // failed" and nothing more, in its line and its JSON: a run of a
      // schedule had nothing to act on. `sandforge sync` said the org's words.
      const refused = 'DUPLICATE_VALUE: Duplicate external id specified: twin@example.com [Email]';
      const lead = {
        objectApiName: 'Lead',
        operation: 'upsert' as const,
        processed: 4,
        success: 2,
        failed: 2,
        skipped: 0,
        conflictCount: 0,
        errors: [refused, refused],
      };
      const own = withSync(
        syncFlows(
          { decision: 'allowed' },
          {
            runSync: vi.fn(async () =>
              syncResult({
                status: 'partial',
                objectResults: [lead],
                totalProcessed: 4,
                totalSuccess: 2,
                totalFailed: 2,
              }),
            ),
          },
        ),
      );

      const result = await own.execute(sync, context());

      expect(result.status).toBe('failed');
      expect(result.error).toBe(
        'Sync step "Step" ran "Accounts to dev" into dev and did not complete: ' +
          '2 records written, 2 failed and 0 skipped of 4 read; refused: Lead, 2 × ' +
          `${refused}.`,
      );
      expect(result.output?.['objects']).toEqual([
        expect.objectContaining({
          objectApiName: 'Lead',
          failed: 2,
          refusals: [{ code: 'DUPLICATE_VALUE', fields: ['Email'], count: 2, example: refused }],
        }),
      ]);
    });

    it('says three reasons the org refused records for, and counts the others', async () => {
      const failing = (objectApiName: string, errors: string[]) => ({
        objectApiName,
        operation: 'insert' as const,
        processed: errors.length,
        success: 0,
        failed: errors.length,
        skipped: 0,
        conflictCount: 0,
        errors,
      });
      const own = withSync(
        syncFlows(
          { decision: 'allowed' },
          {
            runSync: vi.fn(async () =>
              syncResult({
                status: 'failure',
                objectResults: [
                  failing('Account', [
                    'REQUIRED_FIELD_MISSING: Required fields are missing: [Region__c] [Region__c]',
                    'FIELD_CUSTOM_VALIDATION_EXCEPTION: Enter a postal code',
                  ]),
                  failing('Contact', [
                    'INVALID_EMAIL_ADDRESS: Email: invalid email address [Email]',
                    'STRING_TOO_LONG: Title: data value too large [Title]',
                  ]),
                ],
                totalProcessed: 4,
                totalSuccess: 0,
                totalFailed: 4,
              }),
            ),
          },
        ),
      );

      const result = await own.execute(sync, context());

      expect(result.error).toContain(
        '; refused: Account, 1 × REQUIRED_FIELD_MISSING: Required fields are missing: ' +
          '[Region__c] [Region__c]; Account, 1 × FIELD_CUSTOM_VALIDATION_EXCEPTION: Enter a ' +
          'postal code; Contact, 1 × INVALID_EMAIL_ADDRESS: Email: invalid email address ' +
          '[Email]; and 1 other reason.',
      );
    });

    it('says, of a delta configuration, the objects it read from the last run’s watermark and those it read whole for want of one', async () => {
      // Its dry run said "Lead read from the last run's watermark"; the run
      // said "0 records written … of 0 read" and nothing of where it read from.
      const object = (objectApiName: string, delta: SyncObjectResult['delta']) => ({
        objectApiName,
        operation: 'upsert' as const,
        processed: 0,
        success: 0,
        failed: 0,
        skipped: 0,
        conflictCount: 0,
        errors: [],
        delta,
      });
      const fromWatermark = {
        read: 'delta' as const,
        since: '2026-11-13T22:08:33.000Z',
        changed: 0,
        deletionsChecked: false,
        deleted: 0,
        deleteFailed: 0,
        recorded: '2026-11-17T16:30:00.000Z',
      };
      const own = withSync(
        syncFlows(
          { decision: 'allowed' },
          {
            runSync: vi.fn(async () =>
              syncResult({
                objectResults: [
                  object('Lead', fromWatermark),
                  object('Contact', { ...fromWatermark, read: 'full', reason: 'first_run' }),
                ],
                totalProcessed: 0,
                totalSuccess: 0,
              }),
            ),
          },
        ),
      );

      const result = await own.execute(sync, context());

      expect(result.summary).toBe(
        'Synced "Accounts to dev" into dev: 0 records written, 0 failed and 0 skipped of 0 ' +
          'read; first run from this store for Contact: no watermark yet, every record was ' +
          "read; Lead read from the last run's watermark.",
      );
      expect(result.output?.['objects']).toEqual([
        expect.objectContaining({ objectApiName: 'Lead', delta: fromWatermark }),
        expect.objectContaining({ objectApiName: 'Contact' }),
      ]);
    });

    it('says why a delta configuration read an object whole, each reason in words', () => {
      const whole = (reason: SyncFullReadReason) => [
        {
          objectApiName: 'Contact',
          delta: {
            read: 'full' as const,
            reason,
            changed: 3,
            deletionsChecked: false,
            deleted: 0,
            deleteFailed: 0,
          },
        },
      ];
      // The run after an update whose rules changed said "3 of 3 read", and nothing else.
      expect(deltaReadWords(whole('anonymization_rule_changed'), true)).toEqual([
        'SandForge was updated with other anonymization rules since the last run: every record ' +
          'of Contact was read, once',
      ]);
      expect(deltaReadWords(whole('anonymization_changed'), false)).toEqual([
        'the last run did not anonymize as this one does, or under another ' +
          'SANDFORGE_FROZEN_SALT: every record of Contact is read',
      ]);
      const others: SyncFullReadReason[] = ['scope_changed', 'reset', 'removed', 'unreadable'];
      for (const reason of [...others, 'no_modstamp', 'not_saved'] as const) {
        expect(deltaReadWords(whole(reason), true), reason).toEqual([
          expect.stringMatching(/: every record of Contact was read$/),
        ]);
      }
    });

    it('says of a run, and of its dry run, the texts it read past that an earlier one left out', () => {
      const objects = [
        {
          objectApiName: 'Case',
          delta: {
            read: 'delta' as const,
            changed: 0,
            deletionsChecked: false,
            deleted: 0,
            deleteFailed: 0,
            textsOwed: { since: '2026-03-01T00:00:00.000Z', names: ['Contact'] },
          },
        },
      ];
      for (const ran of [true, false]) {
        expect(deltaReadWords(objects, ran)).toEqual([
          "Case read from the last run's watermark",
          expect.stringMatching(
            /^texts of Case that may say a name of Contact are not written since 2026-03-01T.*Run full next time/,
          ),
        ]);
      }
    });

    it('names, of a run and of its dry run, the fields that came since an object was last read whole', () => {
      const read = (objectApiName: string, fieldsSince: SyncFieldsSince) => ({
        objectApiName,
        delta: {
          read: 'delta' as const,
          changed: 0,
          deletionsChecked: false,
          deleted: 0,
          deleteFailed: 0,
          fieldsSince,
        },
      });
      const objects = [
        read('Account', { fields: ['Region__c', 'Tier__c'], records: 412 }),
        read('Contact', { fields: ['Notes__c'] }),
      ];
      // The step ended in success, and said nothing of the values its target lacks.
      for (const ran of [true, false]) {
        const words = deltaReadWords(objects, ran);
        expect(words).toEqual([
          "Account, Contact read from the last run's watermark",
          expect.stringMatching(
            /^the run writes Region__c, Tier__c of Account, .*: 412 records not changed since hold a value there that no delta run writes: .*Run full next time/,
          ),
          expect.stringMatching(
            /^the run writes Notes__c of Contact, .*: records not changed since may hold a value there/,
          ),
        ]);
        // Each a sentence the Automation page says in its own language.
        expect(
          stepPieces(words.join('; ')).pieces.map(({ said }) =>
            typeof said === 'string' ? said : said.map(({ key }) => key),
          ),
        ).toEqual([
          ['stepWords.sync.fromWatermark'],
          ['stepWords.sync.fieldsSince'],
          ['stepWords.sync.fieldsSinceUncounted'],
        ]);
      }
    });

    it('says of a run that follows a refresh of its target that every record was read for it', () => {
      const read = (objectApiName: string, reason: SyncFullReadReason) => ({
        objectApiName,
        delta: {
          read: 'full' as const,
          reason,
          changed: 3,
          deletionsChecked: false,
          deleted: 0,
          deleteFailed: 0,
        },
      });
      const objects = [
        read('Account', 'target_refreshed'),
        read('Contact', 'target_refreshed'),
        read('Lead', 'scope_changed'),
        read('Case', 'target_emptied'),
      ];

      expect(deltaReadWords(objects, true)).toEqual([
        'the target sandbox was refreshed since the last run: every record of Account, Contact ' +
          'was read',
        'the target held none of its records: every record of Case was read',
        'its filter, fields, mapping, key or files changed since the last run: every record of Lead ' +
          'was read',
      ]);
      expect(deltaReadWords(objects, false)).toEqual([
        'the target sandbox was refreshed since the last run: every record of Account, Contact ' +
          'is read',
        'the target held none of its records: every record of Case is read',
        'its filter, fields, mapping, key or files changed since the last run: every record of Lead ' +
          'is read',
      ]);
    });

    it('fails a run whose read of an object the bound cut, saying the cut and how to copy the rest', async () => {
      // Partial for the cut, the step said "did not complete" of a run that
      // wrote every record it read and refused none, and not why.
      const own = withSync(
        syncFlows(
          { decision: 'allowed' },
          {
            runSync: vi.fn(async () =>
              syncResult({ status: 'partial', readCap: 12, cutAtReadCap: ['Account'] }),
            ),
          },
        ),
      );

      const result = await own.execute(sync, context());

      expect(result.status).toBe('failed');
      expect(result.error).toBe(
        'Sync step "Step" ran "Accounts to dev" into dev and did not complete: ' +
          '12 records written, 0 failed and 0 skipped of 12 read; the read of the source ' +
          'stopped at 12 records of Account (sandforge.sync.maxRecordsPerObject): the run ' +
          'copied part of it. To copy the rest, raise the sandforge.sync.maxRecordsPerObject ' +
          'setting (50000 at most), or read it in slices: a filter on CreatedDate, one range ' +
          'per run. To copy a sample of the source that fits the target instead, use Forge, ' +
          'with Depth ALL and Records per object set to A sample that fits the target.',
      );
    });

    it('says of a run partial for the names it could not read which, and what the next run does', async () => {
      const namesInTexts = {
        people: 1,
        companies: 0,
        unread: [
          { objectApiName: 'Contact', code: 'REQUEST_LIMIT_EXCEEDED', next: 'again' as const },
        ],
        textsLeft: 2,
      };
      const own = withSync(
        syncFlows(
          { decision: 'allowed' },
          {
            runSync: vi.fn(async () =>
              syncResult({
                status: 'partial',
                anonymization: {
                  fields: {},
                  saltFingerprint: 'a1b2c3d4e5f6',
                  saltSource: 'secretStorage',
                  namesInTexts,
                },
              }),
            ),
          },
        ),
      );

      const result = await own.execute(sync, context());

      expect(result.status).toBe('failed');
      expect(result.error).toContain(
        '; the names of Contact (REQUEST_LIMIT_EXCEEDED) could not be read, and 2 text(s) that may ' +
          'say one of them were not written; Contact: the failure may pass, so the next run reads ' +
          'the same records again, once',
      );
    });

    it('ends cancelled when its run is cancelled from Live Operations', async () => {
      const runSync = vi.fn(async () =>
        syncResult({ status: 'partial', cancelled: true, error: 'Cancelled by the user.' }),
      );
      const own = withSync(syncFlows({ decision: 'allowed' }, { runSync }));

      const result = await own.execute(sync, context());

      expect(result.status).toBe('stopped');
      expect(runSync).toHaveBeenCalledTimes(1);
    });

    it('fails, without running, a configuration deleted after the pipeline started', async () => {
      const runSync = vi.fn(async () => syncResult());
      const own = withSync(
        syncFlows({ decision: 'allowed' }, { runSync, savedSyncConfig: () => undefined }),
      );

      const result = await own.execute(sync, context());

      expect(result.status).toBe('failed');
      expect(result.error).toContain('is no longer saved');
      expect(runSync).not.toHaveBeenCalled();
    });

    it('describes each saved configuration with what the guard does with it', () => {
      const flowsForSync = syncFlows(
        { decision: 'asks' },
        {
          listSyncConfigs: () => [
            savedConfig(),
            savedConfig({ id: 'cfg-old', name: 'Old', dryRun: true }),
            savedConfig({
              id: 'cfg-ids',
              name: 'Deletes by id',
              objects: (savedConfig()['objects'] as object[]).map((each) => ({
                ...each,
                operation: 'delete',
              })),
            }),
            'not a configuration',
          ],
        },
      );

      expect(describeSyncConfigs(flowsForSync)).toEqual([
        {
          id: 'cfg-1',
          name: 'Accounts to dev',
          valid: true,
          sourceOrgId: 'org-a',
          targetOrgId: 'org-b',
          guard: 'asks',
        },
        { id: 'cfg-old', name: 'Old', valid: false },
        {
          id: 'cfg-ids',
          name: 'Deletes by id',
          valid: true,
          sourceOrgId: 'org-a',
          targetOrgId: 'org-b',
          guard: 'asks',
          deletes: { byId: ['Account'] },
        },
      ]);
    });
  });

  describe('Backup', () => {
    it('is refused before the run until it names a known org and the API names of its objects', () => {
      expect(executor.check(step('backup', { objects: ['Account'] }))).toBe(
        'Backup step "Step" names no org: choose the org it backs up.',
      );
      expect(executor.check(step('backup', { orgId: 'org-z', objects: ['Account'] }))).toBe(
        'Backup step "Step" names an org SandForge does not know (org-z): connect it, or choose the org it backs up again.',
      );
      expect(executor.check(step('backup', { orgId: 'org-a' }))).toContain('names no object');
      expect(executor.check(step('backup', { orgId: 'org-a', objects: ['__custom__'] }))).toBe(
        'Backup step "Step" names what is not an object API name: __custom__.',
      );
      const tooMany = Array.from({ length: 101 }, (_, i) => `Object${i}`);
      expect(executor.check(step('backup', { orgId: 'org-a', objects: tooMany }))).toContain(
        'at most 100',
      );
      expect(
        executor.check(step('backup', { orgId: 'org-a', objects: ['Account'] })),
      ).toBeUndefined();
    });

    it("takes a snapshot through DataOps's flow and says what it holds", async () => {
      const signal = new AbortController().signal;
      const result = await executor.execute(
        step('backup', { orgId: 'org-a', objects: ['Account'] }),
        context({ signal }),
      );

      expect(flows.backup).toHaveBeenCalledWith(
        { operationId: 'snap-1', orgId: 'org-a', objects: ['Account'] },
        expect.any(AbortSignal),
      );
      expect(result.status).toBe('completed');
      expect(result.summary).toBe('Backed up 3 records of 1 object from uat.');
      expect(result.output).toMatchObject({
        operationId: 'snap-1',
        totalRecords: 3,
        partial: false,
      });
    });

    it('says a snapshot is only part of an object the org holds more of', async () => {
      flows.backup = vi.fn(async (request) =>
        snapshot(request.operationId, [
          ['Account', 2000, true],
          ['Contact', 1],
        ]),
      );
      const result = await executor.execute(
        step('backup', { orgId: 'org-a', objects: ['Account', 'Contact'] }),
        context(),
      );

      expect(result.summary).toBe(
        'Backed up 2001 records of 2 objects from uat; only part of Account: the org holds more rows than one backup reads.',
      );
    });

    it('says in its summary and its output that the snapshot was read as a user without View All Data', async () => {
      flows.backup = vi.fn(async (request) => ({
        ...snapshot(request.operationId, [['Account', 3]]),
        readAs: { viewAllData: false },
      }));
      const result = await executor.execute(
        step('backup', { orgId: 'org-a', objects: ['Account'] }),
        context(),
      );

      expect(result.status).toBe('completed');
      expect(result.summary).toBe(
        'Backed up 3 records of 1 object from uat. The user SandForge reads uat as has no View ' +
          'All Data: what that user cannot see is neither counted nor copied.',
      );
      expect(result.output).toMatchObject({ readAs: { viewAllData: false } });
    });

    it('names in its summary the encrypted fields the snapshot did not keep', async () => {
      flows.backup = vi.fn(async (request) => {
        const taken = snapshot(request.operationId, [['Contact', 3]]);
        return { ...taken, objects: taken.objects.map((o) => ({ ...o, notKept: ['SSN__c'] })) };
      });
      const result = await executor.execute(
        step('backup', { orgId: 'org-a', objects: ['Contact'] }),
        context(),
      );

      expect(result.status).toBe('completed');
      expect(result.summary).toMatch(
        /^Backed up 3 records of 1 object from uat\. Contact: SSN__c not kept, encrypted .*\.$/,
      );
    });

    it('takes a new snapshot on each retry, as DataOps refuses an id it has seen', async () => {
      flows.backup = vi
        .fn()
        .mockRejectedValueOnce(new Error('socket hang up'))
        .mockImplementation(async (request: { operationId: string }) =>
          snapshot(request.operationId, [['Account', 1]]),
        );

      const result = await executor.execute(
        step('backup', { orgId: 'org-a', objects: ['Account'] }, { retries: 1 }),
        context(),
      );

      expect(result.status).toBe('completed');
      expect(vi.mocked(flows.backup).mock.calls.map(([request]) => request.operationId)).toEqual([
        'snap-1',
        'snap-2',
      ]);
    });

    it('takes no new snapshot when the one it took was cancelled from Live Operations', async () => {
      flows.backup = vi
        .fn()
        .mockRejectedValue(new StepCancelledError('Backup was cancelled before it finished.'));

      const result = await executor.execute(
        step('backup', { orgId: 'org-a', objects: ['Account'] }, { retries: 2 }),
        context(),
      );

      expect(flows.backup).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({
        status: 'stopped',
        error: 'Backup was cancelled before it finished.',
      });
    });
  });

  describe('Compare', () => {
    it('is refused before the run without two different known orgs and a type', () => {
      expect(executor.check(step('compare', { targetOrgId: 'org-b', types: ['Flow'] }))).toBe(
        'Compare step "Step" names no org: choose the org it compares from.',
      );
      expect(
        executor.check(
          step('compare', { sourceOrgId: 'org-a', targetOrgId: 'org-a', types: ['Flow'] }),
        ),
      ).toBe('Compare step "Step" compares an org with itself: choose two different orgs.');
      expect(executor.check(step('compare', { sourceOrgId: 'org-a', targetOrgId: 'org-b' }))).toBe(
        'Compare step "Step" names no component type: choose what it compares.',
      );
      expect(
        executor.check(
          step('compare', { sourceOrgId: 'org-a', targetOrgId: 'org-b', types: ['Flow'] }),
        ),
      ).toBeUndefined();
    });

    it("runs the Compare page's diff and keeps its counts, not its diffs", async () => {
      const result = await executor.execute(
        step('compare', { sourceOrgId: 'org-a', targetOrgId: 'org-b', types: ['ApexClass'] }),
        context(),
      );

      expect(flows.compare).toHaveBeenCalledWith(
        {
          sourceOrgId: 'org-a',
          targetOrgId: 'org-b',
          types: ['ApexClass'],
        },
        expect.any(AbortSignal),
      );
      expect(result.summary).toBe(
        'Compared 1 component type of uat with dev: 1 only in uat, 2 only in dev, 3 modified, 5 unchanged, 1 not compared.',
      );
      expect(result.output).not.toHaveProperty('diffs');
      expect(result.output).toMatchObject({ summary: { modified: 3 } });
    });

    it('hands on how many components differ, for a Condition after it, leaving out what was not compared', async () => {
      const result = await executor.execute(
        step('compare', { sourceOrgId: 'org-a', targetOrgId: 'org-b', types: ['ApexClass'] }),
        context(),
      );

      // 1 only in the source, 2 only in the target, 3 modified.
      expect(result.output).toMatchObject({ variables: { compareDifferenceCount: '6' } });
    });

    it('hands the comparison the signal that stops the step, so a run given up on stops reading the orgs', async () => {
      // The comparison took no signal: a run cancelled, or out of time, moved
      // on while it went on listing and reading both orgs to its end.
      let given: AbortSignal | undefined;
      flows.compare = vi.fn((_request, signal?: AbortSignal) => {
        given = signal;
        // As the comparison does at its next call to either org.
        return new Promise<never>((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('This operation was aborted')));
        });
      });
      const run = new AbortController();

      const comparing = executor.execute(
        step('compare', { sourceOrgId: 'org-a', targetOrgId: 'org-b', types: ['Flow'] }),
        context({ signal: run.signal }),
      );
      await vi.waitFor(() => expect(flows.compare).toHaveBeenCalled());
      expect(given?.aborted).toBe(false);
      run.abort();

      expect((await comparing).error).toBe('Step "Step" was stopped before it finished.');
      expect(given?.aborted).toBe(true);
    });
  });

  describe('Pre-check', () => {
    it('is refused before the run when it names a check the Monitor does not read', () => {
      expect(
        executor.check(step('precheck', { orgId: 'org-a', checks: ['rowCount', 'apiLimits'] })),
      ).toBe(
        'Pre-check step "Step" names checks SandForge does not have: rowCount. It can check apiLimits, storage, recentErrors, failedJobs.',
      );
      expect(executor.check(step('precheck', { orgId: 'org-a', checks: [] }))).toContain(
        'names no check',
      );
      expect(
        executor.check(step('precheck', { orgId: 'org-a', checks: ['storage', 'storage'] })),
      ).toBe('Pre-check step "Step" names the same check twice.');
    });

    it('reads only the signals it names, and hands on what it read', async () => {
      flows.readOrgHealth = vi.fn(async () => [
        signal({ name: 'apiLimits', status: 'warning', message: 'API usage at 65%', percent: 65 }),
        signal({ name: 'activeJobs', message: '0 active, 0 failed of 12 recent jobs', count: 0 }),
      ]);

      const result = await executor.execute(
        step('precheck', { orgId: 'org-a', checks: ['apiLimits', 'failedJobs'] }),
        context(),
      );

      expect(flows.readOrgHealth).toHaveBeenCalledWith('org-a', ['apiLimits', 'activeJobs']);
      expect(result.status).toBe('completed');
      expect(result.summary).toBe(
        '2 checks passed on uat: API usage at 65% (warning); 0 active, 0 failed of 12 recent jobs.',
      );
      expect(result.output?.['variables']).toEqual({ apiUsagePercent: '65', failedJobCount: '0' });
    });

    it('fails the step on a critical reading, and on one it could not read', async () => {
      flows.readOrgHealth = vi.fn(async () => [
        signal({ name: 'apiLimits', status: 'critical', message: 'API usage at 91%', percent: 91 }),
        signal({ name: 'storage', status: 'unknown', message: 'Unable to fetch storage' }),
      ]);

      const result = await executor.execute(
        step('precheck', { orgId: 'org-a', checks: ['apiLimits', 'storage'] }, { name: 'Gate' }),
        context(),
      );

      expect(result.status).toBe('failed');
      expect(result.error).toBe(
        'Pre-check "Gate" failed on uat: API usage at 91% (critical); Unable to fetch storage (could not be read).',
      );
      // What could not be read hands nothing on.
      expect(result.output?.['variables']).toEqual({ apiUsagePercent: '91' });
    });

    it('reads again, while its retries last, what it could not read, where Retries did nothing', async () => {
      const unread = signal({ name: 'storage', status: 'unknown', message: 'socket hang up' });
      flows.readOrgHealth = vi
        .fn()
        .mockResolvedValueOnce([unread])
        .mockResolvedValueOnce([
          signal({ name: 'storage', message: 'Storage at 40%', percent: 40 }),
        ]);
      const gate = step('precheck', { orgId: 'org-a', checks: ['storage'] }, { name: 'Gate' });

      const result = await executor.execute({ ...gate, retries: 2 }, context());

      expect(flows.readOrgHealth).toHaveBeenCalledTimes(2);
      expect(result.status).toBe('completed');

      // Spent, the last try's reading is the step's, with what it read.
      flows.readOrgHealth = vi.fn(async () => [unread]);
      const spent = await executor.execute({ ...gate, retries: 1 }, context());
      expect(flows.readOrgHealth).toHaveBeenCalledTimes(2);
      expect(spent.status).toBe('failed');
      expect(spent.error).toBe(
        'Pre-check "Gate" failed on uat: socket hang up (could not be read).',
      );
      expect(spent.output?.['checks']).toEqual([
        { check: 'storage', status: 'unknown', message: 'socket hang up' },
      ]);
    });

    it('does not read again a critical reading, which a second read would only find again', async () => {
      flows.readOrgHealth = vi.fn(async () => [
        signal({ name: 'apiLimits', status: 'critical', message: 'API usage at 91%', percent: 91 }),
        signal({ name: 'storage', status: 'unknown', message: 'Unable to fetch storage' }),
      ]);

      const result = await executor.execute(
        { ...step('precheck', { orgId: 'org-a', checks: ['apiLimits', 'storage'] }), retries: 2 },
        context(),
      );

      expect(flows.readOrgHealth).toHaveBeenCalledTimes(1);
      expect(result.status).toBe('failed');
    });
  });

  describe('Notification', () => {
    it('is refused before the run without a message, or with no window to show it in', () => {
      expect(executor.check(step('notification', { message: ' ' }))).toBe(
        'Notification step "Step" has no message: write what the notification says.',
      );
      expect(executor.check(step('notification', { message: 'x'.repeat(501) }))).toContain(
        'longer than 500 characters',
      );

      const headless = new StepExecutor();
      registerPipelineSteps(headless, runners({ notify: undefined }));
      expect(headless.check(step('notification', { message: 'Done' }))).toBe(
        'Notification step "Step" cannot show a notification: there is no VS Code window to show it in.',
      );
    });

    it("shows its message in VS Code under the pipeline's name, and does not wait for it to be read", async () => {
      const result = await executor.execute(
        step('notification', { message: 'Snapshot taken.' }),
        context(),
      );

      expect(flows.notify).toHaveBeenCalledWith('Nightly check: Snapshot taken.');
      expect(result.status).toBe('completed');
      expect(result.summary).toBe('Showed a notification in VS Code.');
    });

    it('says it printed its message on the command line, where there is no VS Code window', async () => {
      const notify = vi.fn();
      const own = new StepExecutor();
      registerPipelineSteps(own, runners({ notify, ranFrom: 'commandLine' }));

      const result = await own.execute(step('notification', { message: 'Done.' }), context());

      expect(notify).toHaveBeenCalledWith('Nightly check: Done.');
      expect(result.summary).toBe(
        'Printed the message: a run from the command line has no VS Code window to show it in.',
      );
    });
  });
});
