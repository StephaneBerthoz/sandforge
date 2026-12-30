import { describe, expect, it, vi } from 'vitest';
import type {
  GuardTier,
  MaskingVerification,
  PipelineStep,
  PipelineStepResult,
  PipelineStepType,
  RewindResult,
  SeedExecutionResult,
  SeedTemplate,
} from '@sandforge/shared';
import {
  PREBUILT_SEED_TEMPLATES,
  rewindGrantDigest,
  pipelineRewindStepConfigSchema,
  stepPieces,
} from '@sandforge/shared';

import { DELETED_BEFORE_MASKING_WORDS } from '../../modules/checkpoint/rewindOrg.js';
import { StepCancelledError, StepExecutor } from '../../modules/automation/StepExecutor.js';
import type { StepCheckContext, StepContext } from '../../modules/automation/StepExecutor.js';
import { CheckpointStepRefused } from './CheckpointHandler.js';
import type { MaskingResult } from './anonymizePipeline.js';
import {
  describeMaskingTemplates,
  describeSeedTemplates,
  registerPipelineSteps,
  rewindStepInfo,
} from './pipelineSteps.js';
import type { PipelineStepRunners, RewindCheckpoint } from './pipelineSteps.js';

/** The orgs of the registry, by id: their names and the guard's tier of each. */
const ORGS: Record<string, { name: string; tier: GuardTier; organizationId: string }> = {
  'org-dev': { name: 'dev', tier: 'development', organizationId: '00D000000000001AAA' },
  'org-scratch': { name: 'scratch', tier: 'scratch', organizationId: '00D000000000002AAA' },
  'org-uat': { name: 'uat', tier: 'staging', organizationId: '00D000000000003AAA' },
  'org-prod': { name: 'prod', tier: 'production', organizationId: '00D000000000004AAA' },
};

const CHECKPOINT_ID = 'ck-20261030-020000-abcd';

/** A Seed template the Seed page saved, read from a shipped one. */
const SAVED: SeedTemplate = { ...PREBUILT_SEED_TEMPLATES[0], id: 'tpl-saved', name: 'Saved' };

/** The same template, one of its rules an AI rule. */
const WITH_AI: SeedTemplate = {
  ...SAVED,
  id: 'tpl-ai',
  name: 'With AI',
  objects: SAVED.objects.map((object, index) =>
    index === 0
      ? {
          ...object,
          fieldRules: object.fieldRules.map((rule, at) =>
            at === 0 ? { ...rule, ruleType: 'ai_generate' as const } : rule,
          ),
        }
      : object,
  ),
};

const SEED_TEMPLATES: Record<string, unknown> = {
  'tpl-saved': SAVED,
  'tpl-ai': WITH_AI,
  'tpl-broken': { id: 'tpl-broken', name: 'Broken', objects: 'none' },
};

function seedResult(overrides: Partial<SeedExecutionResult> = {}): SeedExecutionResult {
  return {
    templateId: 'tpl-saved',
    operationId: 'run-1',
    status: 'success',
    objectResults: [
      {
        objectApiName: 'Account',
        recordsCreated: 6,
        recordsFailed: 0,
        createdIds: [],
        errors: [],
      },
    ],
    totalRecordsCreated: 6,
    totalRecordsFailed: 0,
    duration: 10,
    timestamp: '2026-10-30T02:00:00.000Z',
    ...overrides,
  };
}

function maskingResult(overrides: Partial<MaskingResult> = {}): MaskingResult {
  return {
    templateId: 'tpl-gdpr-standard',
    status: 'success',
    recordsProcessed: 6,
    recordsFailed: 0,
    recordsNotMasked: 0,
    objects: [{ objectApiName: 'Contact', total: 6, processed: 6, failed: 0, notMasked: 0 }],
    message: 'Masked',
    errors: [],
    snapshot: { operationId: 'snap-1', totalRecords: 6 },
    ...overrides,
  };
}

function rewindResult(overrides: Partial<RewindResult> = {}): RewindResult {
  return {
    checkpointId: CHECKPOINT_ID,
    rewindId: 'rw-20261030-020100-ef01',
    status: 'success',
    deleted: [{ objectApiName: 'Account', planned: 2, deleted: 2, alreadyGone: 0 }],
    restored: [{ objectApiName: 'Case', planned: 1, restored: 1, keptChanged: 0 }],
    undeleted: [{ objectApiName: 'Contact', planned: 1, undeleted: 1, alreadyBack: 0 }],
    residual: [],
    passes: 1,
    undo: { until: '2026-11-14T02:01:00.000Z', cannot: [] },
    apiRequests: { used: 12, leftToday: 14_000 },
    finishedAt: '2026-10-30T02:01:00.000Z',
    ...overrides,
  } as unknown as RewindResult;
}

/** The checkpoints kept on this machine, as read before a check. */
const KEPT: Record<string, RewindCheckpoint> = {
  [CHECKPOINT_ID]: {
    kept: true,
    organizationId: '00D000000000001',
    name: 'Baseline',
    valid: true,
  },
};

function runners(overrides: Partial<PipelineStepRunners> = {}): PipelineStepRunners {
  return {
    orgName: (orgId) => ORGS[orgId]?.name,
    newId: () => 'id-1',
    backup: vi.fn(),
    compare: vi.fn(),
    readOrgHealth: vi.fn(),
    orgTier: (orgId) => ORGS[orgId]?.tier,
    organizationIdsOf: (orgId) => (ORGS[orgId] ? [ORGS[orgId].organizationId] : []),
    pipelineId: 'p-1',
    trigger: 'schedule',
    savedSeedTemplate: (id) => SEED_TEMPLATES[id] as SeedTemplate | undefined,
    listSeedTemplates: () => Object.values(SEED_TEMPLATES),
    seed: vi.fn(async () => ({
      operationId: 'op-seed',
      runId: 'run-1',
      result: seedResult(),
      automation: [],
      warnings: [],
    })),
    maskingTemplates: () => [
      {
        id: 'tpl-gdpr-standard',
        name: 'GDPR Standard',
        builtIn: true,
        rules: [
          { fieldPattern: 'Contact.Email' },
          { fieldPattern: 'Contact.Phone' },
          { fieldPattern: 'Lead.Email' },
        ],
      },
      { id: 'tpl-mine', name: 'Mine', builtIn: false, rules: [{ fieldPattern: 'Case.Subject' }] },
    ],
    anonymize: vi.fn(async () => ({ operationId: 'op-mask', result: maskingResult() })),
    takeCheckpoint: vi.fn(async () => ({
      operationId: 'op-take',
      checkpointId: CHECKPOINT_ID,
      name: 'Nightly 2026-10-30 02:00 UTC',
      records: 1200,
      objects: 3,
      bytes: 3 * 1024 * 1024,
      movedWhileTaken: { changed: 0, deleted: 0, created: 0 },
    })),
    rewindGrant: vi.fn((_pipelineId, step) => {
      const config = pipelineRewindStepConfigSchema.safeParse(step.config);
      return config.success && config.data.maxRecords === 100
        ? {
            grant: {
              organizationId: '00D000000000001AAA',
              checkpointId: CHECKPOINT_ID,
              digest: rewindGrantDigest(config.data),
              grantedAt: '2026-10-29T09:00:00.000Z',
            },
          }
        : {
            refusal: (config.success && config.data.maxRecords === 99 ? 'changed' : 'never') as
              | 'changed'
              | 'never',
          };
    }),
    checkpointKept: (id) => KEPT[id] ?? { kept: false },
    rewind: vi.fn(async () => ({
      operationId: 'op-rewind',
      checkpointId: CHECKPOINT_ID,
      result: rewindResult(),
      notes: [],
      estimate: {} as never,
    })),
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

/** Where a step sits: after the steps `before`. */
function placed(target: PipelineStep, before: PipelineStepType[] = []): StepCheckContext {
  const steps = [...before.map((type) => step(type, {}, { id: `b-${type}` })), target];
  return { steps, index: steps.length - 1, declared: new Set() };
}

function context(previous: PipelineStepResult[] = []): StepContext {
  return {
    variables: {},
    previousResults: previous,
    pipelineId: 'p-1',
    pipelineName: 'Nightly reset',
    runId: 'run-1',
  };
}

/** An Approval step's result, approved or not. */
function approval(approved: boolean): PipelineStepResult {
  return {
    stepId: 'b-approval',
    stepName: 'Approve',
    stepType: 'approval',
    status: approved ? 'completed' : 'failed',
    approval: { decision: approved ? 'approved' : 'rejected', at: '2026-10-30T01:59:00.000Z' },
  };
}

function executorWith(flows: PipelineStepRunners): StepExecutor {
  const executor = new StepExecutor();
  registerPipelineSteps(executor, flows);
  return executor;
}

const SEED = { orgId: 'org-dev', templateId: 'tpl-saved' };
const MASK = { orgId: 'org-dev', templateId: 'tpl-gdpr-standard' };
const REWIND = { orgId: 'org-dev', checkpointId: CHECKPOINT_ID, maxRecords: 100 };

describe('the Seed step', () => {
  it('runs with a saved template, and with one SandForge ships, into a development org', () => {
    const executor = executorWith(runners());
    expect(executor.check(step('seed', SEED), placed(step('seed', SEED)))).toBeUndefined();
    const shipped = { orgId: 'org-scratch', templateId: PREBUILT_SEED_TEMPLATES[1].id };
    expect(executor.check(step('seed', shipped), placed(step('seed', shipped)))).toBeUndefined();
  });

  it.each([
    [{ templateId: 'tpl-saved' }, 'names no org'],
    [{ orgId: 'org-dev' }, 'names no Seed template'],
    [{ orgId: 'org-dev', templateId: 'tpl-gone' }, 'No Seed template is saved under tpl-gone'],
    [{ orgId: 'org-dev', templateId: 'tpl-broken' }, 'no longer validates'],
    [{ orgId: 'org-dev', templateId: 'tpl-ai' }, 'with AI rules'],
  ])('is refused before the run for %j', (config, words) => {
    const target = step('seed', config);
    expect(executorWith(runners()).check(target, placed(target))).toContain(words);
  });

  it('is refused with retries, where a Backup with retries runs', () => {
    const executor = executorWith(runners());
    const seed = step('seed', SEED, { retries: 1 });
    expect(executor.check(seed, placed(seed))).toContain('a second set of records');
    const backup = step('backup', { orgId: 'org-dev', objects: ['Account'] }, { retries: 1 });
    expect(executor.check(backup, placed(backup))).toBeUndefined();
  });

  it('is refused on a production org whatever an Approval before it answers', () => {
    const target = step('seed', { ...SEED, orgId: 'org-prod' });
    const check = executorWith(runners()).check(target, placed(target, ['approval']));
    expect(check).toContain('a pipeline never seeds one, whatever an Approval step answers');
  });

  it('needs an Approval before it on a sandbox marked Staging, and runs with one', () => {
    const executor = executorWith(runners());
    const target = step('seed', { ...SEED, orgId: 'org-uat' });
    expect(executor.check(target, placed(target))).toContain('put an Approval step before it');
    expect(executor.check(target, placed(target, ['approval']))).toBeUndefined();
  });

  it("answers the seed's questions with the Approval's answer, and no with none", async () => {
    const flows = runners();
    const executor = executorWith(flows);
    await executor.execute(step('seed', SEED), context());
    await executor.execute(step('seed', SEED), context([approval(true)]));
    const seed = vi.mocked(flows.seed!);
    expect(seed.mock.calls.map(([request]) => request.answer.approved)).toEqual([false, true]);
    expect(seed.mock.calls[0][0]).toMatchObject({
      orgId: 'org-dev',
      templateId: 'tpl-saved',
      pipeline: { name: 'Nightly reset' },
    });
  });

  it('says what it created and where it is taken back from', async () => {
    const result = await executorWith(runners()).execute(step('seed', SEED), context());
    expect(result.status).toBe('completed');
    expect(result.summary).toBe("Seeded 6 records into dev: delete them from Seed's History.");
    expect(result.output).toMatchObject({ runId: 'run-1', totalRecordsCreated: 6 });
  });

  it('fails, with the counts, on a seed that did not complete', async () => {
    const flows = runners({
      seed: vi.fn(async () => ({
        operationId: 'op',
        runId: 'run-2',
        result: seedResult({ status: 'partial', totalRecordsCreated: 4, totalRecordsFailed: 2 }),
        automation: [],
        warnings: [],
      })),
    });
    const result = await executorWith(flows).execute(step('seed', SEED), context());
    expect(result.status).toBe('failed');
    expect(result.error).toContain('4 records created, 2 refused');
  });

  it('fails with the refusal, never tried again, when the seed is refused before it writes', async () => {
    const seed = vi.fn(async () => {
      throw Object.assign(new Error('The storage could not be read. Nothing was written.'), {
        code: 'SEED_CONFIRMATION_UNAVAILABLE',
      });
    });
    const result = await executorWith(runners({ seed })).execute(step('seed', SEED), context());
    expect(seed).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('failed');
    expect(result.output).toMatchObject({ code: 'SEED_CONFIRMATION_UNAVAILABLE' });
    expect(result.error).toContain('Nothing was written.');
  });

  it('fails, saying why and what it created, on a seed its own file stopped, which nobody cancelled', async () => {
    const why =
      "The run's file could not take the line of a call of Contact (ENOSPC: no space left on " +
      'device, write): the call was not sent, nor any after it, and the run stopped there.';
    const stoppedAfter = (
      totalRecordsCreated: number,
      status: SeedExecutionResult['status'] = 'partial',
    ) =>
      executorWith(
        runners({
          seed: vi.fn(async () => ({
            operationId: 'op',
            runId: 'run-4',
            result: seedResult({
              status,
              cancelled: true,
              stoppedByFile: why,
              totalRecordsCreated,
            }),
            automation: [],
            warnings: [],
          })),
        }),
      ).execute(step('seed', SEED), context());

    const result = await stoppedAfter(3);
    expect(result.status).toBe('failed');
    expect(result.error).toContain(
      `stopped before its end: ${why} It had created 3 records in dev`,
    );
    expect(result.error).toContain("delete them from Seed's History");
    expect(result.output).toMatchObject({ runId: 'run-4', totalRecordsCreated: 3 });
    // Nothing to take back from a seed stopped before its first record.
    expect((await stoppedAfter(0, 'failure')).error).toContain(
      'Nothing was created in dev. Free some disk',
    );
    // Partial with nothing counted: a call broke once it was out.
    expect((await stoppedAfter(0)).error).toContain(
      'A call it sent was never answered, so dev may hold records of it: look in Seed',
    );
  });

  it('ends cancelled, naming what stays, when a cancel stops the seed', async () => {
    const flows = runners({
      seed: vi.fn(async () => ({
        operationId: 'op',
        runId: 'run-3',
        result: seedResult({ status: 'partial', cancelled: true, totalRecordsCreated: 3 }),
        automation: [],
        warnings: [],
      })),
    });
    const result = await executorWith(flows).execute(step('seed', SEED), context());
    expect(result.status).toBe('stopped');
    expect(result.error).toContain("3 records in dev, which stay there; delete them from Seed's");
  });
});

describe('the Anonymize step', () => {
  it('runs with a template DataOps ships, on one object and a condition', () => {
    const target = step('anonymize', { ...MASK, object: 'Contact', where: "Title = 'X'" });
    expect(executorWith(runners()).check(target, placed(target))).toBeUndefined();
  });

  it.each([
    [{ orgId: 'org-dev' }, 'names no masking template'],
    [{ orgId: 'org-dev', templateId: 'tpl-gone' }, 'a pipeline can use is under tpl-gone'],
    // Shipped, and never deleted: DataOps alone masks with it.
    [
      { orgId: 'org-dev', templateId: 'tpl-auto-personal' },
      'No masking template a pipeline can use is under tpl-auto-personal: deleted since, or for ' +
        'DataOps alone. Choose another.',
    ],
    [{ ...MASK, where: "Title = 'X'" }, 'filters the rows of one object'],
    [{ ...MASK, orgId: 'org-prod' }, 'a pipeline never masks one'],
    [{ ...MASK, orgId: 'org-uat' }, 'put an Approval step before it'],
  ])('is refused before the run for %j', (config, words) => {
    const target = step('anonymize', config);
    expect(executorWith(runners()).check(target, placed(target))).toContain(words);
  });

  it('reads an empty object and condition, as the page clears them, as none', () => {
    const target = step('anonymize', { ...MASK, object: '', where: '  ' });
    expect(executorWith(runners()).check(target, placed(target))).toBeUndefined();
  });

  it('is refused with retries', () => {
    const target = step('anonymize', MASK, { retries: 2 });
    expect(executorWith(runners()).check(target, placed(target))).toContain('Set its retries to 0');
  });

  it('names the snapshot that keeps what it wrote over', async () => {
    const flows = runners();
    const result = await executorWith(flows).execute(
      step('anonymize', { ...MASK, object: 'Contact' }),
      context([approval(true)]),
    );
    expect(result.status).toBe('completed');
    expect(result.summary).toBe(
      'Masked 6 records in dev, every Contact row; the snapshot snap-1 keeps the values it ' +
        'wrote over, in clear, until it is deleted on the DataOps page, where a restore writes ' +
        'them back.',
    );
    expect(vi.mocked(flows.anonymize!).mock.calls[0][0]).toMatchObject({
      object: 'Contact',
      answer: { approved: true },
    });
  });

  it('masks under its condition, and names no one it names in what the history keeps', async () => {
    const flows = runners();
    const where = "LastName = 'Quorvath' AND Active__c = true";
    const result = await executorWith(flows).execute(
      step('anonymize', { ...MASK, object: 'Contact', where }),
      context([approval(true)]),
    );
    expect(vi.mocked(flows.anonymize!).mock.calls[0][0]).toMatchObject({ where });
    expect(result.summary).toContain(
      "Masked 6 records in dev, the Contact rows where LastName = '…' AND Active__c = true;",
    );
    expect(result.output).toMatchObject({ where: "LastName = '…' AND Active__c = true" });
    expect(JSON.stringify(result)).not.toContain('Quorvath');
  });

  it('counts the rows that held nothing to mask apart from those it masked', async () => {
    const objects = [
      {
        objectApiName: 'Contact',
        total: 6,
        processed: 6,
        failed: 0,
        notMasked: 0,
        nothingToMask: 1,
      },
    ];
    const anonymize = vi.fn(async () => ({
      operationId: 'op',
      result: maskingResult({ objects, recordsNothingToMask: 1 }),
    }));
    const execute = () =>
      executorWith(runners({ anonymize })).execute(
        step('anonymize', { ...MASK, object: 'Contact' }),
        context([approval(true)]),
      );
    const result = await execute();
    expect(result.summary).toContain(
      'Masked 5 records in dev, every Contact row (1 more held nothing to mask); the snapshot',
    );
    expect(result.output).toMatchObject({ recordsProcessed: 6, recordsNothingToMask: 1 });

    anonymize.mockResolvedValue({
      operationId: 'op',
      result: maskingResult({
        objects,
        recordsNothingToMask: 1,
        cancelled: true,
        recordsNotMasked: 2,
      }),
    });
    const cancelled = await execute().catch((err: unknown) => String(err));
    expect(typeof cancelled === 'string' ? cancelled : JSON.stringify(cancelled)).toContain(
      'it masked 5 records in dev (1 more held nothing to mask) before the stop, and 2 still',
    );
  });

  it('fails with what is left by object when rows still hold their values', async () => {
    const flows = runners({
      anonymize: vi.fn(async () => ({
        operationId: 'op',
        result: maskingResult({
          status: 'partial',
          recordsProcessed: 4,
          recordsFailed: 2,
          recordsNotMasked: 2,
          objects: [{ objectApiName: 'Contact', total: 6, processed: 4, failed: 2, notMasked: 2 }],
        }),
      })),
    });
    const result = await executorWith(flows).execute(step('anonymize', MASK), context());
    expect(result.status).toBe('failed');
    expect(result.error).toContain('2 of Contact still hold their values');
  });

  it('says apart the records masked in part, with the fields they keep, cancelled or not', async () => {
    const fields = ['Description', 'Email', 'LastName'].map((field) => ({ field, records: 8 }));
    const lead = { objectApiName: 'Lead', total: 8, processed: 0, failed: 0, notMasked: 8 };
    const said = async (more: Partial<ReturnType<typeof maskingResult>>) => {
      const flows = runners({
        anonymize: vi.fn(async () => ({
          operationId: 'op',
          result: maskingResult({
            status: 'partial',
            recordsNotMasked: 8,
            objects: [{ ...lead, keepAValue: 8 }],
            maskedInPart: [{ objectApiName: 'Lead', records: 8, fields }],
            ...more,
          }),
        })),
      });
      return executorWith(flows).execute(step('anonymize', MASK), context());
    };

    const ended = await said({});
    expect(ended.error).toContain('8 masked in part (Lead: Description, Email and LastName kept)');
    expect(ended.error).not.toContain('still hold their values');
    expect(ended.output).toMatchObject({ maskedInPart: [{ objectApiName: 'Lead', records: 8 }] });

    const cancelled = await said({ cancelled: true });
    expect(cancelled.error).toContain(
      'before the stop, and 8 masked in part (Lead: Description, Email and LastName kept);',
    );
    const both = await said({ cancelled: true, recordsNotMasked: 10 });
    expect(both.error).toContain('and 2 still hold their values, and 8 masked in part (Lead: ');
  });

  it('says why the org refused the rows, and keeps its reasons and the run’s message', async () => {
    // As the trap org answered a step muted and accepted: a validation rule
    // the mute does not lift refused both contacts, and the step said only
    // that they still held their values.
    const message =
      'Anonymization failure: 0 masked, 2 rejected by the org — those records still hold their ' +
      'original values. Resume masks only what this run left.';
    const errors = [
      { objectApiName: 'Contact', message: 'Phone must be written +33 X XX XX XX XX.' },
      { objectApiName: 'Contact', message: 'Phone must be written +33 X XX XX XX XX.' },
    ];
    const flows = runners({
      anonymize: vi.fn(async () => ({
        operationId: 'op',
        result: maskingResult({
          status: 'failure',
          recordsProcessed: 0,
          recordsFailed: 2,
          recordsNotMasked: 2,
          objects: [{ objectApiName: 'Contact', total: 2, processed: 0, failed: 2, notMasked: 2 }],
          message,
          errors,
        }),
      })),
    });

    const result = await executorWith(flows).execute(step('anonymize', MASK), context());

    expect(result.status).toBe('failed');
    expect(result.error).toContain(
      '2 of Contact still hold their values, refused by the org: Contact: Phone must be written ' +
        '+33 X XX XX XX XX.; the snapshot snap-1 keeps',
    );
    expect(result.output).toMatchObject({ message, errors });
  });

  it('says of rows someone changed while their update waited that they did, not that the org refused them', async () => {
    const ran = async (more: object) => {
      const flows = runners({
        anonymize: vi.fn(async () => ({
          operationId: 'op',
          result: maskingResult({
            status: 'partial',
            recordsProcessed: 4,
            recordsFailed: 2,
            recordsNotMasked: 2,
            ...more,
          }),
        })),
      });
      return executorWith(flows).execute(step('anonymize', MASK), context());
    };
    const contact = { objectApiName: 'Contact', total: 6, processed: 4, failed: 2, notMasked: 2 };
    const theirs = { objectApiName: 'Contact', message: 'CHANGED_SINCE_SENT: left as it is' };
    const rule = { objectApiName: 'Contact', message: 'Phone must be written +33' };

    const all = await ran({ objects: [{ ...contact, changedMeanwhile: 2 }], errors: [theirs] });
    expect(all.error).toContain(
      '2 of Contact still hold their values; 2 of them changed by someone while their update ' +
        'waited to go again, and left so: the step masks them as it runs again',
    );
    expect(all.error).not.toContain('refused by the org');
    // Read by the Automation page as a piece of its own, which it words.
    expect(stepPieces(all.error ?? '').pieces.map(({ said }) => said)).toContainEqual([
      { key: 'stepWords.mask.changedMeanwhile', params: { number: '2' } },
    ]);

    const one = await ran({
      objects: [{ ...contact, changedMeanwhile: 1 }],
      errors: [theirs, rule],
    });
    expect(one.error).toContain(
      'refused by the org: Contact: Phone must be written +33; 1 of them changed by someone',
    );
    expect(one.error).not.toContain('CHANGED_SINCE_SENT');
  });

  it('says what the run said of rows it left unreached, when the org refused none', async () => {
    const message =
      "Anonymization stopped at 95% of the org's daily API requests (950 of 1000): 4 masked — 2 " +
      'still hold their original values (Contact 2). Resume it once the org has requests to spare.';
    const flows = runners({
      anonymize: vi.fn(async () => ({
        operationId: 'op',
        result: maskingResult({
          status: 'partial',
          recordsProcessed: 4,
          recordsNotMasked: 2,
          objects: [{ objectApiName: 'Contact', total: 6, processed: 4, failed: 0, notMasked: 2 }],
          message,
          stoppedAtApiLimit: true,
        }),
      })),
    });

    const result = await executorWith(flows).execute(step('anonymize', MASK), context());

    expect(result.error).toContain(`2 of Contact still hold their values (${message})`);
  });

  it('fails on records its snapshot holds no copy of, counted apart from those the org refused, and names none', async () => {
    const flows = runners({
      anonymize: vi.fn(async () => ({
        operationId: 'op',
        result: maskingResult({
          status: 'partial',
          recordsProcessed: 4,
          recordsFailed: 1,
          recordsNotMasked: 3,
          recordsNotInSnapshot: 2,
          objects: [
            {
              objectApiName: 'Contact',
              total: 5,
              processed: 4,
              failed: 1,
              notMasked: 3,
              notInSnapshot: 2,
              notInSnapshotIds: ['003000000000001AAA', '003000000000002AAA'],
            },
          ],
          errors: [{ objectApiName: 'Contact', message: 'Phone is required.' }],
        }),
      })),
    });

    const result = await executorWith(flows).execute(step('anonymize', MASK), context());

    expect(result.status).toBe('failed');
    expect(result.error).toContain(
      '3 of Contact still hold their values, refused by the org: Contact: Phone is required.; 2 ' +
        'of them because the snapshot holds no copy of them, left as they are until the step ' +
        'runs again; the snapshot snap-1 keeps',
    );
    expect(result.output).toMatchObject({
      recordsNotInSnapshot: 2,
      objects: [{ objectApiName: 'Contact', notInSnapshot: 2 }],
    });
    // The output goes into the pipeline's history: counts and names.
    expect(JSON.stringify(result.output)).not.toContain('003000000000001AAA');
  });

  it('counts the events it masked, and says of none of their copies that it held nothing to mask', async () => {
    const event = { objectApiName: 'Event', total: 6, processed: 6, failed: 0, notMasked: 0 };
    const anonymize = vi.fn(async () => ({
      operationId: 'op',
      result: maskingResult({ objects: [{ ...event, nothingToMask: 4, copies: 4 }] }),
    }));
    const result = await executorWith(runners({ anonymize })).execute(
      step('anonymize', { ...MASK, object: 'Event' }),
      context([approval(true)]),
    );

    expect(result.summary).toContain('Masked 2 records in dev, every Event row; the snapshot');
    expect(result.output).not.toHaveProperty('recordsNothingToMask');
    expect(result.output).toMatchObject({ objects: [{ nothingToMask: 4, copies: 4 }] });
  });

  it('fails on copies of events that keep their values, counted apart from those the org refused, and names none', async () => {
    const event = { objectApiName: 'Event', total: 5, processed: 2, failed: 1 };
    const flows = runners({
      anonymize: vi.fn(async () => ({
        operationId: 'op',
        result: maskingResult({
          status: 'partial',
          recordsProcessed: 2,
          recordsFailed: 1,
          recordsNotMasked: 3,
          objects: [
            { ...event, notMasked: 3, copiesLeft: 2, copiesLeftIds: ['00U000000000010AAA'] },
          ],
          errors: [{ objectApiName: 'Event', message: 'Locked.' }],
        }),
      })),
    });

    const result = await executorWith(flows).execute(step('anonymize', MASK), context());

    expect(result.status).toBe('failed');
    expect(result.error).toContain(
      '3 of Event still hold their values, refused by the org: Event: Locked.; 2 of them copies ' +
        "of events in invitees' calendars, which Salesforce writes with their event alone: mask " +
        'the event itself, or widen the filter of the step',
    );
    expect(result.output).toMatchObject({ objects: [{ objectApiName: 'Event', copiesLeft: 2 }] });
    expect(JSON.stringify(result.output)).not.toContain('00U000000000010AAA');
  });

  it('fails on records created during the run, counted apart from those the org refused, and names none', async () => {
    const flows = runners({
      anonymize: vi.fn(async () => ({
        operationId: 'op',
        result: maskingResult({
          status: 'partial',
          recordsProcessed: 4,
          recordsFailed: 1,
          recordsNotMasked: 2,
          lateNotCounted: ['Lead'],
          objects: [
            {
              objectApiName: 'Contact',
              total: 5,
              processed: 4,
              failed: 1,
              notMasked: 2,
              createdDuring: 1,
              createdDuringIds: ['003000000000001AAA'],
            },
          ],
          errors: [{ objectApiName: 'Contact', message: 'Phone is required.' }],
        }),
      })),
    });

    const result = await executorWith(flows).execute(step('anonymize', MASK), context());

    expect(result.status).toBe('failed');
    expect(result.error).toContain(
      '2 of Contact still hold their values, refused by the org: Contact: Phone is required.; 1 ' +
        'of them created while the step ran, too late for it to mask them: they keep their ' +
        'values until it runs again; it could not check whether records were created in Lead',
    );
    expect(result.output).toMatchObject({
      lateNotCounted: ['Lead'],
      objects: [{ objectApiName: 'Contact', createdDuring: 1 }],
    });
    expect(JSON.stringify(result.output)).not.toContain('003000000000001AAA');
  });

  it.each([
    [{}, 'muteAutomation in the step keeps quiet what the org has a bypass for'],
    [
      {
        mutedAutomation: {
          state: 'muted' as const,
          assigned: ['Skip_Lead_Set'],
          held: [],
          permissions: ['Skip_Lead'],
          silenced: [],
          stillRan: [],
          released: true,
        },
      },
      'turn off what the mute left running',
    ],
  ])(
    'says how many of those left the user it writes as created, and what stops it',
    async (muted, way) => {
      const flows = runners({
        anonymize: vi.fn(async () => ({
          operationId: 'op',
          result: maskingResult({
            status: 'partial',
            recordsNotMasked: 4,
            recordsFailed: 1,
            recordsNotInSnapshot: 3,
            objects: [
              {
                objectApiName: 'Contact',
                total: 12,
                processed: 11,
                failed: 1,
                notMasked: 4,
                notInSnapshot: 3,
                notInSnapshotIds: ['003000000000001AAA'],
                createdByRunUser: 2,
              },
            ],
            errors: [{ objectApiName: 'Contact', message: 'Phone is required.' }],
            ...muted,
          }),
        })),
      });

      const result = await executorWith(flows).execute(step('anonymize', MASK), context());

      expect(result.status).toBe('failed');
      expect(result.error).toContain(
        '; 2 of them created by the user the step writes as, most likely by a flow or a trigger ' +
          `its updates start, which the step would start again: ${way}`,
      );
      expect(result.output).toMatchObject({ objects: [{ notInSnapshot: 3, createdByRunUser: 2 }] });
    },
  );

  it('fails, every record masked, when it cannot tell whether records were created during the run', async () => {
    const flows = runners({
      anonymize: vi.fn(async () => ({
        operationId: 'op',
        result: maskingResult({ status: 'partial', lateNotCounted: ['Contact', 'Lead'] }),
      })),
    });

    const result = await executorWith(flows).execute(step('anonymize', MASK), context());

    expect(result.status).toBe('failed');
    expect(result.error).toContain(
      'Yet it could not check whether records were created in Contact, Lead while it ran. Any ' +
        'that were keep their values: run it again while nothing else writes to the org.',
    );
    expect(result.output).toMatchObject({ lateNotCounted: ['Contact', 'Lead'] });
  });

  it('fails, every record masked, when the run could not tell whom the masked texts are about', async () => {
    const flows = runners({
      anonymize: vi.fn(async () => ({
        operationId: 'op',
        result: maskingResult({ status: 'partial', namesNotRead: ['Case'] }),
      })),
    });

    const result = await executorWith(flows).execute(step('anonymize', MASK), context());

    expect(result.status).toBe('failed');
    expect(result.error).toContain(
      'Yet the run could not tell, in Case, whom the texts it masked are about: names may stay ' +
        'in those texts, which a verification of the masking finds.',
    );
    expect(result.output).toMatchObject({ namesNotRead: ['Case'] });
  });

  it('fails, every record masked, when that none was left could not be kept with its snapshot', async () => {
    const flows = runners({
      anonymize: vi.fn(async () => ({
        operationId: 'op',
        result: maskingResult({ status: 'partial', leftNotKept: true }),
      })),
    });

    const result = await executorWith(flows).execute(step('anonymize', MASK), context());

    expect(result.status).toBe('failed');
    expect(result.error).toContain('could not be kept with its snapshot, whose verification says');
    expect(result.output).toMatchObject({ leftNotKept: true });
  });

  it('fails with the refusal, naming the snapshot it took, when it is refused', async () => {
    const anonymize = vi.fn(async () => {
      throw Object.assign(new Error('Phone is not shown to the user. Nothing was masked.'), {
        code: 'MASKING_FIELDS_UNSEEN',
      });
    });
    const result = await executorWith(runners({ anonymize })).execute(
      step('anonymize', MASK),
      context(),
    );
    expect(result.status).toBe('failed');
    expect(result.output).toMatchObject({ code: 'MASKING_FIELDS_UNSEEN' });
  });

  it('masks with nothing accepted unless its configuration says yes to each, as a Rewind step does', async () => {
    const flows = runners();
    const executor = executorWith(flows);

    await executor.execute(step('anonymize', MASK), context());
    await executor.execute(
      step('anonymize', { ...MASK, acceptAutomation: true, muteAutomation: true }),
      context(),
    );

    const asked = vi.mocked(flows.anonymize!).mock.calls.map(([request]) => request.accord);
    expect(asked).toEqual([
      { acceptAutomation: false, acceptEmails: false, muteAutomation: false },
      { acceptAutomation: true, acceptEmails: false, muteAutomation: true },
    ]);
  });

  it('is refused before the run for an acceptance that is not a yes or a no', () => {
    const target = step('anonymize', { ...MASK, acceptAutomation: 'yes' });
    expect(executorWith(runners()).check(target, placed(target))).toContain(
      'acceptAutomation: Invalid input',
    );
  });

  it('fails, nothing masked, when what fires is not accepted, with the code and the setting that lets it', async () => {
    const anonymize = vi.fn(async () => {
      throw Object.assign(
        new Error(
          'dev runs automation as this masking writes over its records: Contact: flow "Notify" ' +
            '(as it is masked, after save). Nothing was written. Turn on acceptAutomation in the ' +
            'step to mask all the same, or turn that automation off in dev first.',
        ),
        { code: 'AUTOMATION_NOT_ACCEPTED' },
      );
    });
    const result = await executorWith(runners({ anonymize })).execute(
      step('anonymize', MASK),
      context(),
    );
    expect(result.status).toBe('failed');
    expect(result.output).toMatchObject({ code: 'AUTOMATION_NOT_ACCEPTED' });
    expect(result.error).toContain('Turn on acceptAutomation in the step to mask all the same');
  });

  it('says what its mute assigned and that it was taken back', async () => {
    const mutedAutomation = {
      state: 'muted' as const,
      assigned: ['Skip_Contact_Set'],
      held: [],
      permissions: ['Skip_Contact'],
      silenced: [
        {
          objectApiName: 'Contact',
          kind: 'flow' as const,
          name: 'Notify',
          permission: 'Skip_Contact',
        },
      ],
      stillRan: [],
      released: true,
    };
    const anonymize = vi.fn(async () => ({
      operationId: 'op-mask',
      result: maskingResult({ mutedAutomation }),
    }));

    const result = await executorWith(runners({ anonymize })).execute(
      step('anonymize', { ...MASK, muteAutomation: true }),
      context(),
    );

    expect(result.status).toBe('completed');
    expect(result.output).toMatchObject({ mutedAutomation: { released: true } });
    expect(result.summary).toContain(
      'mute: assigned Skip_Contact_Set to the user the run writes as in dev, for the run alone; ' +
        'silenced: Contact: flow "Notify" (bypass Skip_Contact); taken back: Skip_Contact_Set, ' +
        'as the run ended.',
    );
  });
});

/** A record Id of the fixture, fake but shaped like one: never to leave the page. */
const LEFT_ID = '003000000000000AAA';

/** A verification of the step's snapshot, clean unless `overrides` say otherwise. */
function verification(overrides: Partial<MaskingVerification> = {}): MaskingVerification {
  return {
    verificationId: 'v-1',
    backupId: 'snap-1',
    from: 'snapshot',
    org: { name: 'dev', type: 'Developer Edition' },
    template: { id: 'tpl-gdpr-standard', name: 'GDPR Standard' },
    rules: [{ objectApiName: 'Contact', fieldApiName: 'Email', method: 'fake' }],
    runId: 'op-mask',
    objects: [
      {
        objectApiName: 'Contact',
        kept: 6,
        verified: 6,
        gone: 0,
        notRead: 0,
        fields: [{ fieldApiName: 'Email', compared: 6, left: 0, asItsRuleWrites: 0 }],
        elsewhere: [],
        textFields: 4,
      },
    ],
    totals: {
      kept: 6,
      verified: 6,
      valuesLeft: 0,
      foundElsewhere: 0,
      gone: 0,
      notRead: 0,
      notKept: 0,
      historyLeft: 0,
    },
    reads: { requests: 3, maxRequests: 1000, stoppedAtBound: false, durationMs: 400 },
    verdict: 'clean',
    verifiedAt: '2026-12-02T02:01:00.000Z',
    history: [{ objectApiName: 'Contact', historyObject: 'ContactHistory', left: 0 }],
    ...overrides,
  };
}

/** What the run said of the field history it deleted. */
const PURGED = {
  purge: true,
  objects: [
    {
      objectApiName: 'Contact',
      historyObject: 'ContactHistory',
      trackedFields: ['Email', 'Phone'],
      deleted: 12,
      refused: 0,
      left: 0,
    },
  ],
};

describe("the Anonymize step's field history and verification", () => {
  it('is refused before the run when it verifies where no verification runs', () => {
    const target = step('anonymize', { ...MASK, verify: true });
    expect(executorWith(runners()).check(target, placed(target))).toContain(
      'cannot verify the masking here',
    );
    expect(
      executorWith(runners({ verifyMasking: vi.fn() })).check(target, placed(target)),
    ).toBeUndefined();
  });

  it('is refused before the run for a purge or a verification that is not a yes or a no', () => {
    for (const said of ['purgeHistory', 'verify']) {
      const target = step('anonymize', { ...MASK, [said]: 'yes' });
      expect(
        executorWith(runners({ verifyMasking: vi.fn() })).check(target, placed(target)),
      ).toContain(`${said}: Invalid input`);
    }
  });

  it('asks the masking to delete the field history only when its configuration says so', async () => {
    const flows = runners();
    const executor = executorWith(flows);

    await executor.execute(step('anonymize', MASK), context());
    await executor.execute(step('anonymize', { ...MASK, purgeHistory: true }), context());

    const asked = vi.mocked(flows.anonymize!).mock.calls.map(([request]) => request.purgeHistory);
    expect(asked).toEqual([undefined, true]);
  });

  it('asks for the posts people commented on beside the history, and is refused for them alone', async () => {
    const flows = runners();
    const executor = executorWith(flows);
    const both = { ...MASK, purgeHistory: true, purgeCommentedPosts: true };

    const result = await executor.execute(step('anonymize', both), context());

    expect(vi.mocked(flows.anonymize!).mock.calls[0]![0]).toMatchObject({
      purgeHistory: true,
      purgeCommentedPosts: true,
    });
    expect(result.output).toMatchObject({ purgeCommentedPosts: true });
    const alone = step('anonymize', { ...MASK, purgeCommentedPosts: true });
    expect(executor.check(alone, placed(alone))).toContain('set purgeHistory');
  });

  it('fails when posts people commented on still hold a value, and names what deletes them', async () => {
    const posts = {
      ...{ objectApiName: 'Contact', historyObject: 'ContactFeed', feed: true as const },
      ...{ trackedFields: ['LastName'], deleted: 3, refused: 0, left: 1, commented: 1 },
    };
    const anonymize = vi.fn(async () => ({
      operationId: 'op-mask',
      result: maskingResult({ history: { purge: true, objects: [...PURGED.objects, posts] } }),
    }));

    const result = await executorWith(runners({ anonymize })).execute(
      step('anonymize', { ...MASK, purgeHistory: true }),
      context(),
    );

    expect(result.status).toBe('failed');
    expect(result.error).toContain('1 of them posts people commented on');
    expect(result.error).toContain('purgeCommentedPosts');
  });

  it('says the lines of field history it deleted, and keeps them in its output', async () => {
    const anonymize = vi.fn(async () => ({
      operationId: 'op-mask',
      result: maskingResult({ history: PURGED }),
    }));

    const result = await executorWith(runners({ anonymize })).execute(
      step('anonymize', { ...MASK, purgeHistory: true }),
      context(),
    );

    expect(result.status).toBe('completed');
    expect(result.summary).toContain(
      'Field history: 12 line(s) deleted for good (ContactHistory 12), 0 refused by the org, 0 ' +
        'left holding a value of a masked field.',
    );
    expect(result.output).toMatchObject({ purgeHistory: true, history: PURGED });
  });

  it('fails when lines of field history it was asked to delete still hold a value', async () => {
    const anonymize = vi.fn(async () => ({
      operationId: 'op-mask',
      result: maskingResult({
        history: {
          purge: true,
          objects: [{ ...PURGED.objects[0], deleted: 10, refused: 2, left: 2 }],
        },
      }),
    }));

    const result = await executorWith(runners({ anonymize })).execute(
      step('anonymize', { ...MASK, purgeHistory: true }),
      context(),
    );

    expect(result.status).toBe('failed');
    expect(result.error).toContain(
      'its field history still holds values it masked: 2 refused by the org, 2 left',
    );
  });

  it('fails, nothing masked, when the field history it would delete cannot be, with the code and the two gestures', async () => {
    const anonymize = vi.fn(async () => {
      throw Object.assign(
        new Error(
          'Nothing was written: the field history of what the run writes cannot be deleted by ' +
            'this user (ContactHistory). In Setup, turn on "Enable Delete from Field History" ' +
            '(User Interface), then give the user the "Delete From Field History" permission in a ' +
            'permission set. Or run it without deleting the history.',
        ),
        { code: 'HISTORY_NOT_DELETABLE' },
      );
    });
    const verifyMasking = vi.fn();

    const result = await executorWith(runners({ anonymize, verifyMasking })).execute(
      step('anonymize', { ...MASK, purgeHistory: true, verify: true }),
      context(),
    );

    expect(result.status).toBe('failed');
    expect(result.output).toMatchObject({ code: 'HISTORY_NOT_DELETABLE' });
    expect(result.error).toContain('Enable Delete from Field History');
    expect(verifyMasking).not.toHaveBeenCalled();
  });

  it('verifies the masking against the snapshot it took, and says the verdict after the history', async () => {
    const anonymize = vi.fn(async () => ({
      operationId: 'op-mask',
      result: maskingResult({ history: PURGED }),
    }));
    const verifyMasking = vi.fn(async () => verification());

    const result = await executorWith(runners({ anonymize, verifyMasking })).execute(
      step('anonymize', { ...MASK, purgeHistory: true, verify: true }),
      context(),
    );

    // On the step's signal: a Stop of the run stops the reads too.
    expect(verifyMasking).toHaveBeenCalledWith(
      { orgId: 'org-dev', backupId: 'snap-1' },
      expect.any(AbortSignal),
    );
    expect(result.status).toBe('completed');
    const summary = result.summary ?? '';
    expect(summary).toContain(
      'Verified against the snapshot snap-1: no value left, 6 of 6 records read again, and no ' +
        'line of field history holds one.',
    );
    expect(summary.indexOf('Field history:')).toBeLessThan(summary.indexOf('Verified against'));
    expect(result.output).toMatchObject({
      verify: true,
      verification: { verdict: 'clean', backup: { id: 'snap-1' }, totals: { verified: 6 } },
    });
  });

  it('fails on a value left, naming each by object and field in counts, and keeps no record Id in its output', async () => {
    const verifyMasking = vi.fn(async () =>
      verification({
        verdict: 'left',
        objects: [
          {
            ...verification().objects[0],
            fields: [
              {
                fieldApiName: 'Email',
                compared: 6,
                left: 1,
                asItsRuleWrites: 0,
                leftIds: [LEFT_ID],
              },
            ],
            elsewhere: [{ fieldApiName: 'Description', as: 'email', records: 3, ids: [LEFT_ID] }],
          },
        ],
        totals: { ...verification().totals, valuesLeft: 1, foundElsewhere: 3, historyLeft: 4 },
        history: [{ objectApiName: 'Contact', historyObject: 'ContactHistory', left: 4 }],
      }),
    );

    const result = await executorWith(runners({ verifyMasking })).execute(
      step('anonymize', { ...MASK, verify: true }),
      context(),
    );

    expect(result.status).toBe('failed');
    expect(result.error).toContain(
      'Verified against the snapshot snap-1: values left — Contact.Email on 1 record; an email ' +
        'address kept from a masked field in Contact.Description on 3 records; 4 lines of ' +
        'ContactHistory still hold a value of a masked field.',
    );
    expect(result.error).toContain('Backups tab');
    expect(result.error).toContain('sandforge dataops verify --org <alias> --backup snap-1');
    expect(JSON.stringify(result)).not.toContain(LEFT_ID);
  });

  it('fails on a verification that could not read every record, saying how many', async () => {
    const verifyMasking = vi.fn(async () =>
      verification({
        verdict: 'incomplete',
        totals: { ...verification().totals, verified: 4, gone: 1, notRead: 1 },
      }),
    );

    const result = await executorWith(runners({ verifyMasking })).execute(
      step('anonymize', { ...MASK, verify: true }),
      context(),
    );

    expect(result.status).toBe('failed');
    expect(result.error).toContain(
      'Verified against the snapshot snap-1: no value found left, but 4 of 6 records were read ' +
        'again — 1 gone since, 1 not read.',
    );
  });

  it('fails with the code of a verification refused, the masking done and its snapshot named', async () => {
    const verifyMasking = vi.fn(async () => {
      throw Object.assign(new Error('The masking run of backup snap-1 is still under way.'), {
        code: 'MASKING_STILL_RUNNING',
      });
    });

    const result = await executorWith(runners({ verifyMasking })).execute(
      step('anonymize', { ...MASK, verify: true }),
      context(),
    );

    expect(result.status).toBe('failed');
    expect(result.output).toMatchObject({ verifyRefused: { code: 'MASKING_STILL_RUNNING' } });
    expect(result.error).toContain('Masked 6 records in dev');
    expect(result.error).toContain(
      'its verification was refused (MASKING_STILL_RUNNING): The masking run of backup snap-1',
    );
  });

  it('has nothing to verify when it masked nothing, and says so', async () => {
    const anonymize = vi.fn(async () => ({
      operationId: 'op-mask',
      result: maskingResult({
        recordsProcessed: 0,
        objects: [{ objectApiName: 'Contact', total: 0, processed: 0, failed: 0, notMasked: 0 }],
        snapshot: undefined,
      }),
    }));
    const verifyMasking = vi.fn();

    const result = await executorWith(runners({ anonymize, verifyMasking })).execute(
      step('anonymize', { ...MASK, verify: true }),
      context(),
    );

    expect(result.status).toBe('completed');
    expect(result.summary).toContain('Nothing to verify: the run masked no record.');
    expect(verifyMasking).not.toHaveBeenCalled();
  });

  it('verifies a run that left rows too, and fails with both', async () => {
    const anonymize = vi.fn(async () => ({
      operationId: 'op',
      result: maskingResult({
        status: 'partial',
        recordsProcessed: 4,
        recordsFailed: 2,
        recordsNotMasked: 2,
        objects: [{ objectApiName: 'Contact', total: 6, processed: 4, failed: 2, notMasked: 2 }],
      }),
    }));
    const verifyMasking = vi.fn(async () =>
      verification({
        verdict: 'left',
        objects: [
          {
            ...verification().objects[0],
            fields: [{ fieldApiName: 'Email', compared: 6, left: 2, asItsRuleWrites: 0 }],
          },
        ],
        totals: { ...verification().totals, valuesLeft: 2 },
      }),
    );

    const result = await executorWith(runners({ anonymize, verifyMasking })).execute(
      step('anonymize', { ...MASK, verify: true }),
      context(),
    );

    expect(result.status).toBe('failed');
    expect(result.error).toContain('2 of Contact still hold their values');
    expect(result.error).toContain('values left — Contact.Email on 2 records');
  });
});

describe('the Checkpoint step', () => {
  it('runs on a development org, every object or the objects picked', () => {
    const executor = executorWith(runners());
    const everything = step('checkpoint', { orgId: 'org-dev', mode: 'everything' });
    expect(executor.check(everything)).toBeUndefined();
    const picked = step('checkpoint', { orgId: 'org-dev', mode: 'picked', objects: ['Account'] });
    expect(executor.check(picked)).toBeUndefined();
  });

  it('is refused on a production org, and with picked but no objects', () => {
    const executor = executorWith(runners());
    expect(executor.check(step('checkpoint', { orgId: 'org-prod', mode: 'everything' }))).toContain(
      'SandForge takes no checkpoint of one',
    );
    expect(executor.check(step('checkpoint', { orgId: 'org-dev', mode: 'picked' }))).toContain(
      'Name the objects with "picked"',
    );
  });

  it('says what it took and the space it takes, and hands on the checkpoint', async () => {
    const flows = runners();
    const result = await executorWith(flows).execute(
      step('checkpoint', { orgId: 'org-dev', mode: 'everything', name: 'Nightly {date}' }),
      context(),
    );
    expect(result.status).toBe('completed');
    expect(result.summary).toBe(
      "Took the checkpoint 'Nightly 2026-10-30 02:00 UTC' of dev: 1200 records of 3 objects, " +
        '3.0 MB on this machine, kept 30 days.',
    );
    expect(result.output).toMatchObject({ checkpointId: CHECKPOINT_ID, records: 1200 });
    expect(vi.mocked(flows.takeCheckpoint!).mock.calls[0][0].origin).toEqual({
      pipeline: 'Nightly reset',
      step: 'Step',
      trigger: 'schedule',
    });
  });

  it('fails with the words of a refused take', async () => {
    const takeCheckpoint = vi.fn(async () => {
      throw new CheckpointStepRefused('LOCKED', 'A rewind of dev runs: try again once it ends.');
    });
    const result = await executorWith(runners({ takeCheckpoint })).execute(
      step('checkpoint', { orgId: 'org-dev', mode: 'everything' }),
      context(),
    );
    expect(result.status).toBe('failed');
    expect(result.error).toBe('A rewind of dev runs: try again once it ends.');
  });
});

describe('the Rewind step', () => {
  it('runs once confirmed for its configuration, its checkpoint kept and of its org', () => {
    expect(executorWith(runners()).check(step('rewind', REWIND))).toBeUndefined();
  });

  it('is refused before the run, never confirmed, and confirmed before a change', () => {
    const executor = executorWith(runners());
    expect(executor.check(step('rewind', { ...REWIND, maxRecords: 50 }))).toBe(
      'Rewind step "Step" has never been confirmed: open it and type the org\'s alias, or, for an org that has none, its name or Organization Id. No record was written.',
    );
    expect(executor.check(step('rewind', { ...REWIND, maxRecords: 99 }))).toContain(
      'has not been confirmed since it was changed',
    );
  });

  it('is refused on a production org, without its bound, for latest, and with retries', () => {
    const executor = executorWith(runners());
    expect(executor.check(step('rewind', { ...REWIND, orgId: 'org-prod' }))).toContain(
      'SandForge rewinds none',
    );
    expect(
      executor.check(step('rewind', { orgId: 'org-dev', checkpointId: CHECKPOINT_ID })),
    ).toContain('maxRecords');
    expect(executor.check(step('rewind', { ...REWIND, checkpointId: 'latest' }))).toContain(
      'never latest',
    );
    expect(executor.check(step('rewind', REWIND, { retries: 1 }))).toContain(
      'Set its retries to 0',
    );
  });

  it.each([
    [{ kept: false } as RewindCheckpoint, 'not kept on this machine'],
    [
      {
        kept: true,
        organizationId: '00D000000000001',
        name: 'Baseline',
        valid: false,
        why: 'refreshed',
      },
      'before its refresh',
    ],
    [
      { kept: true, organizationId: '00D000000000009', name: 'Baseline', valid: true },
      'which was taken of another org',
    ],
  ] as Array<[RewindCheckpoint, string]>)('is refused for its checkpoint: %j', (kept, words) => {
    const executor = executorWith(runners({ checkpointKept: () => kept }));
    expect(executor.check(step('rewind', REWIND))).toContain(words);
  });

  it.each([
    [
      'refreshed',
      'Rewind step "Step" rewinds to the checkpoint \'Baseline\', of the org a sandbox was ' +
        'before its refresh: the sandbox is another org now, which the checkpoint no longer ' +
        'rewinds; exported, it is still replayed in another org. Take a checkpoint of the ' +
        'sandbox again, and choose it.',
    ],
    [
      'scratchExpired',
      'Rewind step "Step" rewinds to the checkpoint \'Baseline\', of a scratch org that has ' +
        'expired, which it no longer rewinds; exported, it is still replayed in another org.',
    ],
  ] as const)(
    'says a checkpoint %s no longer rewinds its org, and is still replayed in another',
    (why, said) => {
      const executor = executorWith(
        runners({
          checkpointKept: () => ({
            kept: true,
            organizationId: '00D000000000001',
            name: 'Baseline',
            valid: false,
            why,
          }),
        }),
      );
      expect(executor.check(step('rewind', REWIND))).toBe(said);
    },
  );

  it('leaves its checkpoint to the run when it was not read for the check', () => {
    const executor = executorWith(runners({ checkpointKept: () => undefined }));
    expect(executor.check(step('rewind', REWIND))).toBeUndefined();
  });

  it('refuses at the run, before any request, when its confirmation was taken back meanwhile', async () => {
    const rewind = vi.fn();
    const flows = runners({ rewind, rewindGrant: () => ({ refusal: 'changed' }) });
    const handler = new StepExecutor();
    registerPipelineSteps(handler, flows);
    const result = await handler.getExecutor('rewind')(step('rewind', REWIND), context());
    expect(rewind).not.toHaveBeenCalled();
    expect(result.status).toBe('failed');
    expect(result.output).toMatchObject({ code: 'NOT_CONFIRMED' });
  });

  it('rewinds with the confirmation it was given, and says what it did and until when Undo takes it back', async () => {
    const flows = runners();
    const result = await executorWith(flows).execute(step('rewind', REWIND), context());
    expect(result.status).toBe('completed');
    expect(result.summary).toBe(
      'Rewound dev to the checkpoint ck-20261030-020000-abcd: 2 deleted, 1 given their values ' +
        'back, 1 brought back from the recycle bin, with 12 API requests; Undo on the ' +
        'Checkpoints page reverses it until 2026-11-14T02:01:00.000Z.',
    );
    const request = vi.mocked(flows.rewind!).mock.calls[0][0];
    expect(request.grant.grantedAt).toBe('2026-10-29T09:00:00.000Z');
    expect(request.origin).toEqual({
      pipeline: 'Nightly reset',
      step: 'Step',
      trigger: 'schedule',
    });
  });

  it('fails with the bound it met, the rewind having written nothing', async () => {
    const rewind = vi.fn(async () => {
      throw new CheckpointStepRefused(
        'TOO_MANY_TO_REWIND',
        "Rewind refused; it would rewind 4 records, past this step's limit of 2. No record was written.",
      );
    });
    const result = await executorWith(runners({ rewind })).execute(
      step('rewind', REWIND),
      context(),
    );
    expect(rewind).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('failed');
    expect(result.output).toMatchObject({ code: 'TOO_MANY_TO_REWIND' });
    expect(result.error).toContain("past this step's limit of 2");
  });

  it('fails with every refusal its rewind met: under the first one’s code, each named, the others beside it with theirs', async () => {
    const people = {
      code: 'PEOPLE_ACTIVE' as const,
      message:
        '1 person other than the user the rewind writes as changed records. No record was written.',
    };
    const automation = {
      code: 'AUTOMATION' as const,
      message: 'dev: a flow runs on Account. No record was written.',
    };
    const said =
      "Rewind refused; it would rewind 4 records, past this step's limit of 2. No record was " +
      'written. 1 person other than the user the rewind writes as changed records. dev: a flow ' +
      'runs on Account.';
    const rewind = vi.fn(async () => {
      throw new CheckpointStepRefused('TOO_MANY_TO_REWIND', said, undefined, [people, automation]);
    });

    const result = await executorWith(runners({ rewind })).execute(
      step('rewind', REWIND),
      context(),
    );

    expect(result.status).toBe('failed');
    expect(result.error).toBe(said);
    expect(result.output).toMatchObject({
      code: 'TOO_MANY_TO_REWIND',
      alsoRefused: [people, automation],
    });
  });

  it('hands the rewind the emails its configuration accepts, none unless it says so, and fails on the refusal of those it does not', async () => {
    const said =
      'dev delivers every email its automation sends (Setup > Deliverability: All email). ' +
      'Nothing was written. Turn on acceptEmails in the step and confirm it again to rewind all ' +
      'the same.';
    const rewind = vi.fn<NonNullable<PipelineStepRunners['rewind']>>(async () => {
      throw new CheckpointStepRefused('EMAILS_DELIVERED', said);
    });

    const result = await executorWith(runners({ rewind })).execute(
      step('rewind', REWIND),
      context(),
    );

    expect(rewind.mock.calls[0][0].config.acceptEmails).toBe(false);
    expect(result.status).toBe('failed');
    expect(result.error).toBe(said);
    expect(result.output).toMatchObject({ code: 'EMAILS_DELIVERED' });

    const accepted = runners();
    await executorWith(accepted).execute(
      step('rewind', { ...REWIND, acceptEmails: true }),
      context(),
    );
    expect(vi.mocked(accepted.rewind!).mock.calls[0][0].config.acceptEmails).toBe(true);
  });

  it('fails with the counts of a rewind left untouched where nobody could be asked', async () => {
    const rewind = vi.fn(async () => {
      throw new CheckpointStepRefused(
        'UNDELETABLE_UNATTENDED',
        'The user may not delete the Account (2) record(s). No record was written.',
        rewindResult({ status: 'partial', deleted: [] }),
      );
    });
    const result = await executorWith(runners({ rewind })).execute(
      step('rewind', REWIND),
      context(),
    );
    expect(result.status).toBe('failed');
    expect(result.output).toMatchObject({ code: 'UNDELETABLE_UNATTENDED', deleted: 0 });
  });

  it('says what the mute assigned, and that it was not taken back, of a rewind left untouched where nobody could be asked after its first pass wrote', async () => {
    const mutedAutomation = {
      state: 'muted' as const,
      assigned: ['Skip_Account_Set'],
      held: [],
      permissions: ['Skip_Account'],
      silenced: [
        {
          objectApiName: 'Account',
          kind: 'flow' as const,
          name: 'Account changed',
          permission: 'Skip_Account',
        },
      ],
      stillRan: [],
      released: false,
      reason: 'the assignments could not be taken back (INVALID_SESSION_ID: Session expired)',
    };
    const rewind = vi.fn(async () => {
      throw new CheckpointStepRefused(
        'UNDELETABLE_UNATTENDED',
        'The user may not delete the Account (2) record(s). What the rewind’s first pass wrote stays.',
        rewindResult({ status: 'partial', mutedAutomation }),
      );
    });

    const result = await executorWith(runners({ rewind })).execute(
      step('rewind', { ...REWIND, muteAutomation: true }),
      context(),
    );

    expect(result.status).toBe('failed');
    expect(result.output).toMatchObject({
      code: 'UNDELETABLE_UNATTENDED',
      mutedAutomation: { state: 'muted', released: false },
    });
    expect(result.error).toContain(
      'mute: assigned Skip_Account_Set to the user the run writes as in dev, for the run alone',
    );
    expect(result.error).toContain(
      'not taken back: the assignments could not be taken back (INVALID_SESSION_ID: Session expired)',
    );
  });

  it('says what the mute assigned, and that it was not taken back, of a rewind that threw under it', async () => {
    const rewind = vi.fn(async () => {
      throw Object.assign(new Error('INVALID_SESSION_ID: Session expired or invalid'), {
        mutedAutomation: {
          state: 'muted',
          assigned: ['Skip_Account_Set'],
          held: [],
          permissions: ['Skip_Account'],
          silenced: [],
          stillRan: [],
          released: false,
          reason: 'the assignments could not be taken back (INVALID_SESSION_ID)',
        },
      });
    });

    const result = await executorWith(runners({ rewind })).execute(
      step('rewind', { ...REWIND, muteAutomation: true }),
      context(),
    );

    expect(rewind).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('failed');
    expect(result.output).toMatchObject({ mutedAutomation: { released: false } });
    expect(result.error).toBe(
      'INVALID_SESSION_ID: Session expired or invalid. mute: assigned Skip_Account_Set to the ' +
        'user the run writes as in dev, for the run alone; not taken back: the assignments ' +
        'could not be taken back (INVALID_SESSION_ID).',
    );
  });

  it('fails, with what still differs, on a rewind that did not complete', async () => {
    const rewind = vi.fn(async () => ({
      operationId: 'op',
      checkpointId: CHECKPOINT_ID,
      result: rewindResult({
        status: 'partial',
        residual: [{ objectApiName: 'Case', reason: 'refused', count: 3, ids: [] }],
      } as Partial<RewindResult>),
      notes: [],
      estimate: {} as never,
    }));
    const result = await executorWith(runners({ rewind })).execute(
      step('rewind', REWIND),
      context(),
    );
    expect(result.status).toBe('failed');
    expect(result.error).toContain('3 records still differ from the checkpoint');
  });

  it('says why a rewind nothing differs after did not complete: what someone changed as it wrote may be lost', async () => {
    const over = { by: '005000000000003AAA', byName: 'Grace Tester', ids: [] };
    const rewind = vi.fn(async () => ({
      operationId: 'op',
      checkpointId: CHECKPOINT_ID,
      result: rewindResult({
        status: 'unstable',
        writtenOver: [
          { ...over, objectApiName: 'Account', count: 1 },
          { ...over, objectApiName: 'Case', count: 2 },
        ],
      } as Partial<RewindResult>),
      notes: [],
      estimate: {} as never,
    }));
    const result = await executorWith(runners({ rewind })).execute(
      step('rewind', REWIND),
      context(),
    );
    expect(result.status).toBe('failed');
    expect(result.error).toContain(
      '0 records still differ from the checkpoint, and what someone changed on 3 records in the second before the rewind wrote them may have been written over; ',
    );
    expect(result.error).not.toContain('Grace Tester');
  });

  it('says why a rewind that did not complete kept the records it left, each reason once, and none of the org’s words', async () => {
    const kept = (objectApiName: string, count: number, message: string) => ({
      objectApiName,
      reason: 'kept',
      count,
      ids: [],
      message,
    });
    const rewind = vi.fn(async () => ({
      operationId: 'op',
      checkpointId: CHECKPOINT_ID,
      result: rewindResult({
        status: 'partial',
        residual: [
          kept('Account', 2, DELETED_BEFORE_MASKING_WORDS),
          kept('Lead', 1, 'Left converted.'),
          kept('Contact', 1, DELETED_BEFORE_MASKING_WORDS),
          { objectApiName: 'Case', reason: 'refused', count: 3, ids: [], message: 'Jane Roe' },
        ],
      } as Partial<RewindResult>),
      notes: [],
      estimate: {} as never,
    }));

    const result = await executorWith(runners({ rewind })).execute(
      step('rewind', REWIND),
      context(),
    );

    expect(result.status).toBe('failed');
    expect(result.error).toContain('7 records still differ from the checkpoint');
    expect(result.error).toContain(
      `Account (2), Contact (1): ${DELETED_BEFORE_MASKING_WORDS} Lead (1): Left converted.`,
    );
    expect(result.error).toContain('rewind to a checkpoint taken after the masking');
    expect(result.error).not.toContain('Jane Roe');
  });

  it('ends cancelled when a Stop ended the rewind once it had written', async () => {
    const rewind = vi.fn(async () => ({
      operationId: 'op',
      checkpointId: CHECKPOINT_ID,
      result: rewindResult({ status: 'cancelled' }),
      notes: [],
      estimate: {} as never,
    }));
    const result = await executorWith(runners({ rewind })).execute(
      step('rewind', REWIND),
      context(),
    );
    expect(result.status).toBe('stopped');
    expect(result.error).toContain('Undo on the Checkpoints page reverses it');
  });

  it('lets a stop before it wrote end the step cancelled, never tried again', async () => {
    const rewind = vi.fn(async () => {
      throw new StepCancelledError('The rewind was stopped before it wrote anything.');
    });
    const result = await executorWith(runners({ rewind })).execute(
      step('rewind', REWIND),
      context(),
    );
    expect(rewind).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('stopped');
  });
});

describe('the templates and steps the page checks against', () => {
  it('describes each Seed template, saved ones first, with whether it reads and holds an AI rule', () => {
    const described = describeSeedTemplates(runners());
    expect(described.slice(0, 3)).toEqual([
      { id: 'tpl-saved', name: 'Saved', builtIn: false, valid: true, usesAi: false },
      { id: 'tpl-ai', name: 'With AI', builtIn: false, valid: true, usesAi: true },
      { id: 'tpl-broken', name: 'Broken', builtIn: false, valid: false, usesAi: false },
    ]);
    expect(described.slice(3).map((template) => template.id)).toEqual(
      PREBUILT_SEED_TEMPLATES.map((template) => template.id),
    );
    expect(described.slice(3).every((t) => t.builtIn && t.valid && !t.usesAi)).toBe(true);
  });

  it('describes each masking template with the objects its rules name', () => {
    expect(describeMaskingTemplates(runners())).toEqual([
      {
        id: 'tpl-gdpr-standard',
        name: 'GDPR Standard',
        builtIn: true,
        objects: ['Contact', 'Lead'],
      },
      { id: 'tpl-mine', name: 'Mine', builtIn: false, objects: ['Case'] },
    ]);
  });

  it('says what a step that muted assigned, silenced and took back, and hands the rewind its configuration', async () => {
    const flows = runners({
      rewind: vi.fn(async () => ({
        operationId: 'op-rewind',
        checkpointId: CHECKPOINT_ID,
        result: rewindResult({
          mutedAutomation: {
            state: 'muted',
            assigned: ['Skip_Account_Set'],
            held: [],
            permissions: ['Skip_Account'],
            silenced: [
              {
                objectApiName: 'Account',
                kind: 'flow',
                name: 'Account changed',
                permission: 'Skip_Account',
              },
            ],
            stillRan: [],
            released: true,
          },
        }),
        notes: [],
        estimate: {} as never,
      })),
    });

    const result = await executorWith(flows).execute(
      step('rewind', { ...REWIND, muteAutomation: true }),
      context(),
    );

    expect(vi.mocked(flows.rewind!).mock.calls[0][0].config.muteAutomation).toBe(true);
    expect(result.status).toBe('completed');
    expect(result.output).toMatchObject({ mutedAutomation: { state: 'muted' } });
    expect(result.summary).toContain(
      'mute: assigned Skip_Account_Set to the user the run writes as in dev, for the run alone; ' +
        'silenced: Account: flow "Account changed" (bypass Skip_Account); taken back: ' +
        'Skip_Account_Set, as the run ended.',
    );
  });

  it('describes a Rewind step with its checkpoint and its confirmation', () => {
    const flows = runners();
    expect(
      rewindStepInfo(flows, step('rewind', REWIND), KEPT[CHECKPOINT_ID], {
        grantedAt: '2026-10-29T09:00:00.000Z',
        matches: false,
      }),
    ).toEqual({
      stepId: 's-rewind',
      checkpointId: CHECKPOINT_ID,
      valid: true,
      granted: { at: '2026-10-29T09:00:00.000Z', digestMatches: false },
    });
    expect(rewindStepInfo(flows, step('rewind', REWIND), { kept: false }, undefined)).toEqual({
      stepId: 's-rewind',
      checkpointId: CHECKPOINT_ID,
      valid: false,
      why: 'missing',
    });
    expect(
      rewindStepInfo(flows, step('rewind', { orgId: 'org-dev' }), undefined, undefined),
    ).toEqual({ stepId: 's-rewind', valid: false, why: 'config' });
  });
});
