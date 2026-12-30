import { describe, expect, it, vi } from 'vitest';
import type {
  CheckpointEstimate,
  CompareResult,
  GuardTier,
  PipelineDefinition,
  PipelineRun,
  PipelineStep,
  PipelineStepType,
  SyncSimulationResult,
} from '@sandforge/shared';
import {
  COMPARE_DIFFERENCE_COUNT,
  PREBUILT_SEED_TEMPLATES,
  pipelineRewindStepConfigSchema,
  rewindGrantDigest,
} from '@sandforge/shared';

import { CheckpointStepRefused } from '../../bridge/handlers/CheckpointHandler.js';
import type { HealthSignalName } from '../monitor/MonitorOpsFactory.js';
import { heavyReadAdvice } from '../sync/syncReadCap.js';
import { registerPipelineSteps } from '../../bridge/handlers/pipelineSteps.js';
import type { PipelineStepRunners } from '../../bridge/handlers/pipelineSteps.js';
import { ConditionalRouter } from './ConditionalRouter.js';
import { PipelineBuilder } from './PipelineBuilder.js';
import { PipelineHistory } from './PipelineHistory.js';
import { PipelineOrchestrator } from './PipelineOrchestrator.js';
import { StepExecutor } from './StepExecutor.js';
import { TriggerEngine } from './TriggerEngine.js';
import { grantRefusalWords } from './RewindGrants.js';
import { applyDryRun } from './pipelineDryRun.js';

/** The orgs of the registry, by id: their names and the guard's tier of each. */
const ORGS: Record<string, { name: string; tier: GuardTier; organizationId: string }> = {
  'org-src': { name: 'source', tier: 'development', organizationId: '00D000000000005AAA' },
  'org-dev': { name: 'dev', tier: 'development', organizationId: '00D000000000001AAA' },
};

const CHECKPOINT_ID = 'ck-20261030-020000-abcd';

/** A saved Sync configuration, as the Sync page stores one: a delta of accounts. */
const SAVED_SYNC = {
  id: 'cfg-1',
  name: 'Accounts to dev',
  description: '',
  sourceOrgId: 'org-src',
  targetOrgId: 'org-dev',
  direction: 'source_to_target',
  mode: 'delta',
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
};

/** A comparison of two orgs that differ on `differences` components. */
function comparison(differences: number): CompareResult {
  return {
    configId: 'cfg-compare',
    sourceOrgId: 'org-src',
    targetOrgId: 'org-dev',
    mode: 'metadata',
    summary: {
      totalItems: differences + 4,
      added: differences,
      removed: 0,
      modified: 0,
      unchanged: 4,
      notCompared: 0,
      byType: {},
    },
    content: {
      compared: differences + 4,
      notCompared: { unreadable: 0, read_failed: 0, over_budget: 0 },
      budget: { components: 400, seconds: 120 },
    },
    diffs: [],
    timestamp: '2026-11-14T02:00:00.000Z',
    duration: 10,
  };
}

/** What Sync's simulation answers for the saved configuration: a first run from this store. */
function simulation(overrides: Partial<SyncSimulationResult> = {}): SyncSimulationResult {
  return {
    configId: 'cfg-1',
    operationId: 'sim-1',
    direction: 'source_to_target',
    conflictStrategy: 'source_wins',
    objects: [
      {
        objectApiName: 'Account',
        operation: 'upsert',
        read: 1000,
        insert: 400,
        update: 600,
        delete: 0,
        skipped: 0,
        refused: 0,
        conflicts: 0,
        conflictFields: [],
        notes: [],
        delta: {
          read: 'full',
          reason: 'first_run',
          changed: 1000,
          deletionsChecked: false,
          deleted: 0,
          deleteFailed: 0,
        },
      },
    ],
    duration: 10,
    timestamp: '2026-11-14T02:00:00.000Z',
    readCap: 1000,
    cutAtReadCap: ['Account'],
    ...overrides,
  } as SyncSimulationResult;
}

const ESTIMATE: CheckpointEstimate = {
  records: 1200,
  apiRequests: 14,
  apiRequestsLeft: 14_000,
  seconds: 30,
  bytes: 2 * 1024 * 1024,
};

/** What Seed's gates read of the org a template would seed: 2 MB of its 5 MB left. */
const SEED_PREVIEW = {
  records: 1000,
  objects: 2,
  storage: { verdict: 'fits' as const, estimateMB: 2, maxMB: 5, remainingMB: 5 },
  apiRequests: { verdict: 'fits' as const, estimate: 12, max: 15_000, remaining: 14_000 },
  automation: [],
  warnings: [],
};

/** The flows of the steps, each that writes, waits, asks or tells a spy that must stay silent. */
function runners(overrides: Partial<PipelineStepRunners> = {}): PipelineStepRunners {
  return {
    orgName: (orgId) => ORGS[orgId]?.name,
    newId: () => 'snap-1',
    backup: vi.fn(),
    compare: vi.fn(async () => comparison(3)),
    readOrgHealth: vi.fn(async (_orgId: string, signals: readonly HealthSignalName[]) =>
      signals.map((name) => ({ name, status: 'ok' as const, score: 100, message: 'fine' })),
    ),
    notify: vi.fn(),
    askApproval: vi.fn(),
    orgTier: (orgId) => ORGS[orgId]?.tier,
    organizationIdsOf: (orgId) => (ORGS[orgId] ? [ORGS[orgId].organizationId] : []),
    pipelineId: 'p-1',
    trigger: 'schedule',
    savedSyncConfig: (id) => (id === 'cfg-1' ? SAVED_SYNC : undefined),
    listSyncConfigs: () => [SAVED_SYNC],
    syncGuard: () => ({ decision: 'allowed' }),
    runSync: vi.fn(),
    savedSeedTemplate: () => undefined,
    listSeedTemplates: () => [],
    seed: vi.fn(),
    maskingTemplates: () => [
      {
        id: 'tpl-gdpr-standard',
        name: 'GDPR Standard',
        builtIn: true,
        rules: [{ fieldPattern: 'Contact.Email' }],
      },
    ],
    anonymize: vi.fn(),
    takeCheckpoint: vi.fn(),
    rewindGrant: vi.fn((_pipelineId, step) => {
      const config = pipelineRewindStepConfigSchema.parse(step.config);
      return {
        grant: {
          organizationId: '00D000000000001AAA',
          checkpointId: CHECKPOINT_ID,
          digest: rewindGrantDigest(config),
          grantedAt: '2026-10-29T09:00:00.000Z',
        },
      };
    }),
    checkpointKept: () => ({
      kept: true,
      organizationId: '00D000000000001',
      name: 'Baseline',
      valid: true,
    }),
    rewind: vi.fn(),
    simulateSync: vi.fn(async () => simulation()),
    previewSeed: vi.fn(async () => SEED_PREVIEW),
    previewMasking: vi.fn(async () => ({
      objects: [{ objectApiName: 'Contact', records: 6, fields: ['Email'] }],
      records: 6,
    })),
    estimateTake: vi.fn(async () => ({
      objects: 3,
      records: 1200,
      leftOut: 0,
      estimate: ESTIMATE,
    })),
    previewRewind: vi.fn(async () => ({
      checkpointId: CHECKPOINT_ID,
      toDelete: 2,
      toGiveBack: 1,
      toBringBack: 1,
      toRecreate: 0,
      estimate: { ...ESTIMATE, apiRequests: 12 },
    })),
    ...overrides,
  };
}

/** The spies of the flows that write, wait for a person, or tell one: none may be called in a dry run. */
function writes(flows: PipelineStepRunners): Array<ReturnType<typeof vi.fn>> {
  return [
    flows.backup,
    flows.notify,
    flows.askApproval,
    flows.runSync,
    flows.seed,
    flows.anonymize,
    flows.takeCheckpoint,
    flows.rewind,
  ].map((spy) => spy as unknown as ReturnType<typeof vi.fn>);
}

function step(
  id: string,
  type: PipelineStepType,
  config: Record<string, unknown>,
  extra: Partial<PipelineStep> = {},
): PipelineStep {
  return { id, name: id, type, config, continueOnError: false, ...extra };
}

/** A nightly pipeline: approve, compare, go on when they differ, then every step that writes. */
function nightly(): PipelineDefinition {
  return {
    id: 'p-1',
    name: 'Nightly reset',
    description: '',
    version: 1,
    steps: [
      step('Go?', 'approval', {}),
      step('Diff', 'compare', {
        sourceOrgId: 'org-src',
        targetOrgId: 'org-dev',
        types: ['ApexClass'],
      }),
      step(
        'Differs',
        'condition',
        {},
        {
          condition: { field: COMPARE_DIFFERENCE_COUNT, operator: 'gt', value: '0' },
        },
      ),
      step('Copy', 'sync', { configId: 'cfg-1' }),
      step('Seed', 'seed', { orgId: 'org-dev', templateId: PREBUILT_SEED_TEMPLATES[0].id }),
      step('Mask', 'anonymize', {
        orgId: 'org-dev',
        templateId: 'tpl-gdpr-standard',
        object: 'Contact',
      }),
      step('Keep', 'checkpoint', { orgId: 'org-dev', mode: 'everything' }),
      step('Back', 'rewind', { orgId: 'org-dev', checkpointId: CHECKPOINT_ID, maxRecords: 100 }),
      step('Snap', 'backup', { orgId: 'org-dev', objects: ['Account', 'Contact'] }),
      step('Wait', 'delay', { seconds: 3600 }),
      step('Tell', 'notification', { message: 'Done.' }),
    ],
    triggers: [],
    variables: [],
    tags: [],
    createdAt: '2026-11-14T00:00:00.000Z',
    updatedAt: '2026-11-14T00:00:00.000Z',
  };
}

/** An orchestrator whose executor runs the flows given, as a dry run when asked. */
function orchestratorOf(flows: PipelineStepRunners, dryRun: boolean): PipelineOrchestrator {
  const stepExecutor = new StepExecutor();
  registerPipelineSteps(stepExecutor, flows);
  if (dryRun) applyDryRun(stepExecutor, flows);
  return new PipelineOrchestrator({
    builder: new PipelineBuilder(),
    triggerEngine: new TriggerEngine(),
    stepExecutor,
    conditionalRouter: new ConditionalRouter(),
    history: new PipelineHistory(),
  });
}

/** Each step of a run, by name, with its status and what it says. */
function said(run: PipelineRun): Record<string, { status: string; text: string }> {
  return Object.fromEntries(
    run.stepResults.map((result) => [
      result.stepName,
      { status: result.status, text: result.summary ?? result.error ?? '' },
    ]),
  );
}

describe('applyDryRun', () => {
  it('runs every step of a pipeline through its checks and its route, and writes, waits, asks and tells nothing', async () => {
    const flows = runners();

    const run = await orchestratorOf(flows, true).execute(nightly(), {}, 'manual');

    expect(run.status).toBe('completed');
    for (const spy of writes(flows)) expect(spy).not.toHaveBeenCalled();
    // What only reads runs, so the Condition tests what the orgs hold.
    expect(flows.compare).toHaveBeenCalledOnce();
    const steps = said(run);
    expect(steps['Differs'].status).toBe('completed');
    expect(steps['Go?'].text).toBe(
      'Not asked in a simulation: the route goes on as if it were approved.',
    );
    expect(steps['Copy'].text).toBe(
      'Would sync "Accounts to dev" into dev: 400 to create, 600 to update, 0 to delete, 0 ' +
        'skipped and 0 refused of 1000 read; first run from this store for Account: no ' +
        'watermark yet, every record is read; Account read only up to 1000 records ' +
        '(sync.maxRecordsPerObject): the run copies part of each. Nothing was written.',
    );
    expect(steps['Seed'].text).toBe(
      `Would seed "${PREBUILT_SEED_TEMPLATES[0].name}" into dev: 1000 records of 2 objects, as ` +
        'its template asks; data storage: about 2 MB to write, dev has 5 MB left of 5 MB; about ' +
        '12 API requests of the 14000 dev has left today. Nothing was written.',
    );
    expect(steps['Mask'].text).toBe(
      'Would mask 6 records in dev: 6 of Contact (Email), after a snapshot of them. Nothing was written.',
    );
    expect(steps['Keep'].text).toBe(
      'Would take a checkpoint of dev: 1200 records of 3 objects now, about 14 API requests of ' +
        'the 14000 the org has left today, about 30 s. Nothing was taken.',
    );
    expect(steps['Back'].text).toBe(
      'Would rewind dev to the checkpoint ck-20261030-020000-abcd: 2 to delete, 1 to give their ' +
        'values back, 1 to bring back from the recycle bin, about 12 API requests of the 14000 ' +
        'the org has left today, about 30 s. Nothing was written.',
    );
    expect(steps['Snap'].text).toBe(
      'Would take a snapshot of 2 objects of dev (Account, Contact): a simulation takes none.',
    );
    expect(steps['Wait'].text).toBe('Would wait 1.0 h: a simulation does not wait.');
    expect(steps['Tell'].text).toBe(
      'Not shown in a simulation; the run would show in VS Code: "Done."',
    );
    // Each result says it is a dry run's, but those that only read.
    expect(
      run.stepResults
        .filter((result) => result.output?.['dryRun'] !== true)
        .map((result) => result.stepName),
    ).toEqual(['Diff', 'Differs']);
  });

  it('says of a masking the emails no one may change, which its run leaves, and what can be done of them', async () => {
    const flows = runners({
      previewMasking: vi.fn(async () => ({
        objects: [
          { objectApiName: 'EmailMessage', records: 1, neverChanged: 2, fields: ['FromName'] },
        ],
        records: 1,
      })),
    });

    const run = await orchestratorOf(flows, true).execute(nightly(), {}, 'manual');

    const text = said(run)['Mask'].text;
    expect(text).toContain('Would mask 1 record in dev: 1 of EmailMessage (FromName)');
    expect(text).toContain(
      'EmailMessage: not masked: 2 email record(s) sent or received, which Salesforce lets no one ' +
        'change. Salesforce lets no one change an email sent or received: delete the emails of ' +
        'the org, all of them',
    );
  });

  it('passes the simulation the saved configuration, and the masking preview the step as its run would ask it', async () => {
    const flows = runners();

    await orchestratorOf(flows, true).execute(nightly(), {}, 'manual');

    // The answer of the Approval before it, which its run carries.
    expect(flows.simulateSync).toHaveBeenCalledWith(SAVED_SYNC, expect.any(AbortSignal), {
      approved: expect.any(Boolean),
    });
    expect(flows.previewMasking).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: 'org-dev',
        templateId: 'tpl-gdpr-standard',
        object: 'Contact',
        accord: { acceptAutomation: false, acceptEmails: false, muteAutomation: false },
      }),
      expect.any(AbortSignal),
    );
    expect(flows.previewRewind).toHaveBeenCalledWith(
      expect.objectContaining({
        grant: expect.objectContaining({ checkpointId: CHECKPOINT_ID }),
        origin: { pipeline: 'Nightly reset', step: 'Back', trigger: 'schedule' },
      }),
      expect.any(AbortSignal),
    );
  });

  it('says of the records a rewind would make again those Salesforce will refuse', async () => {
    const flows = runners({
      previewRewind: vi.fn(async () => ({
        checkpointId: CHECKPOINT_ID,
        toDelete: 0,
        toGiveBack: 0,
        toBringBack: 0,
        toRecreate: 3,
        remakesRefused: 2,
        estimate: { ...ESTIMATE, apiRequests: 12 },
      })),
    });

    const run = await orchestratorOf(flows, true).execute(nightly(), {}, 'manual');

    expect(said(run)['Back']?.text).toContain(
      ', 3 to make again with new Ids — 2 of them Salesforce will refuse for a required field the ' +
        'rewind leaves out, which its preview names, in the Checkpoint panel or by sandforge ' +
        'checkpoint rewind --dry-run, ',
    );
  });

  it('says the mode a Sync would go in, when the editor asks for everything, a configuration that does not anonymize named', async () => {
    const copied = async (over: Partial<PipelineStepRunners>): Promise<string | undefined> =>
      said(
        await orchestratorOf(runners({ syncMode: () => 'everything', ...over }), true).execute(
          nightly(),
          {},
          'manual',
        ),
      )['Copy']?.text;
    const anonymization = {
      fields: { Account: ['Name'] },
      saltFingerprint: '0123456789ab',
      saltSource: 'secretStorage' as const,
    };

    expect(
      await copied({ simulateSync: vi.fn(async () => simulation({ anonymization })) }),
    ).toContain(
      'the run copies part of each; personal data in the mode everything, as ' +
        'sandforge.anonymization.mode asks. Nothing was written.',
    );
    expect(
      await copied({ savedSyncConfig: () => ({ ...SAVED_SYNC, anonymize: false }) }),
    ).toContain(
      '; personal data copied as the source holds it, but for emails and phone numbers unless ' +
        'kept: its configuration says anonymize: false, which sandforge.anonymization.mode does ' +
        'not change. Nothing was written.',
    );
    expect(await copied({ syncMode: () => 'standard' })).not.toContain('personal data');

    // The records an earlier run copied, which the run would read past.
    const again = {
      simulateSync: vi.fn(async () => {
        const read = simulation();
        return { ...read, objects: read.objects.map((o) => ({ ...o, alreadyCopied: 2 })) };
      }),
    };
    expect(await copied(again)).toContain(
      '; 2 records an earlier run copied left as they are, not anonymized by this run: ',
    );
    expect(await copied({ ...again, syncMode: () => 'standard' })).not.toContain('earlier run');
  });

  it('says how many of the tasks a masking would write over the org archived', async () => {
    const flows = runners({
      previewMasking: vi.fn(async () => ({
        objects: [
          { objectApiName: 'Task', records: 30, archived: 12, fields: ['Description'] },
          { objectApiName: 'Contact', records: 6, fields: ['Email'] },
        ],
        records: 36,
      })),
    });

    const run = await orchestratorOf(flows, true).execute(nightly(), {}, 'manual');

    expect(said(run)['Mask'].text).toContain(
      '30 of Task, 12 of them archived by the org, which a run masks too (Description); ' +
        '6 of Contact (Email)',
    );
  });

  it('goes where the run would go: a Condition that does not hold passes over every step after it', async () => {
    const flows = runners({ compare: vi.fn(async () => comparison(0)) });

    const run = await orchestratorOf(flows, true).execute(nightly(), {}, 'manual');

    expect(said(run)['Differs'].status).toBe('completed');
    expect(said(run)['Copy'].status).toBe('skipped');
    expect(flows.simulateSync).not.toHaveBeenCalled();
    expect(flows.estimateTake).not.toHaveBeenCalled();
  });

  it('checks every step as the run does: the same refusals, before anything is read', () => {
    const flows = runners({ savedSyncConfig: () => undefined, askApproval: undefined });
    const pipeline = nightly();

    const refusedRun = orchestratorOf(flows, false).check(pipeline);
    const refusedDry = orchestratorOf(flows, true).check(pipeline);

    expect(refusedDry).toEqual(refusedRun);
    expect(refusedDry).toEqual([
      'Approval step "Go?" cannot ask anyone: there is no VS Code window to ask in.',
      'Sync step "Copy" names a Sync configuration that is no longer saved (cfg-1): choose another.',
    ]);
  });

  it("fails a step its run would be refused for, in the run's words, and the route stops there", async () => {
    const refusal = new CheckpointStepRefused(
      'MAX_RECORDS',
      'The rewind would write 1,200 records, past the 100 the step allows.',
    );
    const flows = runners({ previewRewind: vi.fn(async () => Promise.reject(refusal)) });

    const run = await orchestratorOf(flows, true).execute(nightly(), {}, 'manual');

    expect(said(run)['Back']).toEqual({
      status: 'failed',
      text:
        'Rewind step "Back" would be refused: The rewind would write 1,200 records, past the ' +
        '100 the step allows.',
    });
    expect(said(run)['Snap']).toBeUndefined();
    expect(run.status).toBe('failed');
    for (const spy of writes(flows)) expect(spy).not.toHaveBeenCalled();
  });

  it('fails a Sync step while another run of its configuration goes on, as the run is refused', async () => {
    const flows = runners({
      simulateSync: vi.fn(async () =>
        simulation({ runningNow: { startedAt: '2026-11-14T01:58:00.000Z', from: 'commandLine' } }),
      ),
    });

    const run = await orchestratorOf(flows, true).execute(nightly(), {}, 'manual');

    // It said "Would sync", and the step of the run was refused.
    expect(said(run)['Copy']).toEqual({
      status: 'failed',
      text:
        'Sync step "Copy" would be refused: A run of this configuration into this org, started ' +
        'at 2026-11-14T01:58:00.000Z from the command line, has not ended, and both would create ' +
        'the same records. Run this one once that run ends, or cancel that run first: with ' +
        'Ctrl+C where it runs.',
    });
    expect(run.stepResults.find((step) => step.stepName === 'Copy')?.output).toMatchObject({
      configId: 'cfg-1',
      code: 'SYNC_ALREADY_RUNNING',
    });
    expect(run.status).toBe('failed');
  });

  it('fails a Sync step its run would be stopped for at its gate, with the first reason and every code', async () => {
    const flows = runners({
      simulateSync: vi.fn(async () => ({
        ...simulation(),
        gateStops: [
          { code: 'SYNC_STORAGE_EXCEEDED' as const, message: 'dev has 5 MB left of 200 MB.' },
          { code: 'EMAILS_NOT_ACCEPTED' as const, message: 'dev delivers every email.' },
        ],
      })),
    });

    const run = await orchestratorOf(flows, true).execute(nightly(), {}, 'manual');

    // It said "Would sync", and the step of the run was refused.
    expect(said(run)['Copy']).toEqual({
      status: 'failed',
      text:
        'Sync step "Copy" would be refused: dev has 5 MB left of 200 MB. It would be refused too ' +
        '(EMAILS_NOT_ACCEPTED): dev delivers every email.',
    });
    expect(run.stepResults.find((step) => step.stepName === 'Copy')?.output).toMatchObject({
      configId: 'cfg-1',
      code: 'SYNC_STORAGE_EXCEEDED',
      codes: ['SYNC_STORAGE_EXCEEDED', 'EMAILS_NOT_ACCEPTED'],
      objects: [expect.objectContaining({ objectApiName: 'Account' })],
    });
    expect(run.status).toBe('failed');
  });

  it('fails a Sync step whose records could not be counted, in the words its run stops on', async () => {
    const flows = runners({
      simulateSync: vi.fn(async () =>
        simulation({
          writeCheckUnread:
            'QUERY_TIMEOUT: Your query request was running for too long.' +
            heavyReadAdvice('QUERY_TIMEOUT'),
        }),
      ),
    });

    const run = await orchestratorOf(flows, true).execute(nightly(), {}, 'manual');

    // It said "Would sync", and the step of the run stopped with nothing written.
    expect(said(run)['Copy']).toEqual({
      status: 'failed',
      text:
        'Sync step "Copy" would be refused: The records to write could not be counted ' +
        '(QUERY_TIMEOUT: Your query request was running for too long.), so nothing was written.' +
        heavyReadAdvice('QUERY_TIMEOUT'),
    });
    expect(run.stepResults.find((step) => step.stepName === 'Copy')?.output).toMatchObject({
      configId: 'cfg-1',
      code: 'SYNC_COUNT_UNREAD',
      objects: [expect.objectContaining({ objectApiName: 'Account' })],
    });
    expect(run.status).toBe('failed');
    expect(flows.runSync).not.toHaveBeenCalled();
  });

  it('fails a Sync step whose simulation finds records the target would refuse, as the run fails its step', async () => {
    const flows = runners({
      simulateSync: vi.fn(async () =>
        simulation({
          objects: [{ ...simulation().objects[0], insert: 399, refused: 1 }],
          cutAtReadCap: undefined,
        }),
      ),
    });

    const run = await orchestratorOf(flows, true).execute(nightly(), {}, 'manual');

    expect(said(run)['Copy']).toEqual({
      status: 'failed',
      text:
        'Sync step "Copy" would run "Accounts to dev" into dev and not complete: 399 to create, ' +
        '600 to update, 0 to delete, 0 skipped and 1 refused of 1000 read; first run from this ' +
        'store for Account: no watermark yet, every record is read. Nothing was written.',
    });
    expect(flows.runSync).not.toHaveBeenCalled();
  });

  it('says why the target would refuse the records it counts refused, with the code, and gives the code in its output', async () => {
    // Two leads read with one e-mail address, upserted on Email: the dry run
    // said "0 refused", the run had both refused with DUPLICATE_VALUE.
    const note =
      '2 record(s) carry the Email of another record of the same call: an upsert finds its ' +
      'record by its key, and the target refuses every record of a call whose key another ' +
      'carries (DUPLICATE_VALUE: Duplicate external id specified).';
    const flows = runners({
      simulateSync: vi.fn(async () =>
        simulation({
          objects: [
            {
              ...simulation().objects[0],
              objectApiName: 'Lead',
              read: 4,
              insert: 2,
              update: 0,
              refused: 2,
              refusedFor: [{ code: 'DUPLICATE_VALUE', rows: 2, note }],
              notes: [note],
              delta: undefined,
            },
          ],
          cutAtReadCap: undefined,
        }),
      ),
    });

    const run = await orchestratorOf(flows, true).execute(nightly(), {}, 'manual');

    expect(said(run)['Copy']).toEqual({
      status: 'failed',
      text:
        'Sync step "Copy" would run "Accounts to dev" into dev and not complete: 2 to create, ' +
        '0 to update, 0 to delete, 0 skipped and 2 refused of 4 read; refused: Lead, 2 ' +
        'record(s) carry the Email of another record of the same call: an upsert finds its ' +
        'record by its key, and the target refuses every record of a call whose key another ' +
        'carries (DUPLICATE_VALUE: Duplicate external id specified). Nothing was written.',
    });
    const copy = run.stepResults.find((result) => result.stepName === 'Copy');
    expect(copy?.output?.['objects']).toEqual([
      expect.objectContaining({
        objectApiName: 'Lead',
        refused: 2,
        refusedFor: [{ code: 'DUPLICATE_VALUE', rows: 2, note }],
      }),
    ]);
  });

  it('says a Sync step read from the last watermark as such', async () => {
    const flows = runners({
      simulateSync: vi.fn(async () =>
        simulation({
          objects: [
            {
              ...simulation().objects[0],
              read: 0,
              insert: 0,
              update: 0,
              delta: {
                read: 'delta',
                since: '2026-11-13T02:00:00.000Z',
                changed: 0,
                deletionsChecked: false,
                deleted: 0,
                deleteFailed: 0,
              },
            },
          ],
          cutAtReadCap: undefined,
        }),
      ),
    });

    const run = await orchestratorOf(flows, true).execute(nightly(), {}, 'manual');

    expect(said(run)['Copy'].text).toBe(
      'Would sync "Accounts to dev" into dev: 0 to create, 0 to update, 0 to delete, 0 skipped ' +
        "and 0 refused of 0 read; Account read from the last run's watermark. Nothing was written.",
    );
  });

  it('names, in a Sync step, the field that came since its object was last read whole', async () => {
    const flows = runners({
      simulateSync: vi.fn(async () =>
        simulation({
          objects: [
            {
              ...simulation().objects[0],
              read: 0,
              insert: 0,
              update: 0,
              delta: {
                read: 'delta',
                since: '2026-11-13T02:00:00.000Z',
                changed: 0,
                deletionsChecked: false,
                deleted: 0,
                deleteFailed: 0,
                fieldsSince: { fields: ['Region__c'], records: 1 },
              },
            },
          ],
          cutAtReadCap: undefined,
        }),
      ),
    });

    const run = await orchestratorOf(flows, true).execute(nightly(), {}, 'manual');

    expect(said(run)['Copy'].text).toContain(
      "Account read from the last run's watermark; the run writes Region__c of Account, which it " +
        'did not when it last read that object in full: 1 record not changed since holds a value ' +
        'there that no delta run writes',
    );
  });

  it("fails a Seed step whose records do not fit the org's data storage, in its run's words, and the run with it", async () => {
    // A seed of 3 000 accounts into a Developer Edition with 5 MB left, which
    // its run alone refused.
    const words =
      'The records to write take about 5.86 MB of data storage, and dev has 5 MB left of 5 MB: ' +
      'leave objects out, lower the records per object, or free data storage in dev. Nothing ' +
      'was written.';
    const flows = runners({
      previewSeed: vi.fn(async () =>
        Promise.reject(Object.assign(new Error(words), { code: 'SEED_STORAGE_EXCEEDED' })),
      ),
    });

    const run = await orchestratorOf(flows, true).execute(nightly(), {}, 'manual');

    expect(run.status).toBe('failed');
    expect(run.stepResults.find((r) => r.stepName === 'Seed')).toMatchObject({
      status: 'failed',
      error: `Seed step "Seed" would be refused: ${words}`,
      output: { code: 'SEED_STORAGE_EXCEEDED', dryRun: true },
    });
    // The route stops where the run would.
    expect(said(run)['Mask']).toBeUndefined();
    for (const spy of writes(flows)) expect(spy).not.toHaveBeenCalled();
  });

  it("asks Seed's gates as the run would, approved by the Approval before the step, and by none without one", async () => {
    const flows = runners();
    await orchestratorOf(flows, true).execute(nightly(), {}, 'manual');
    const alone = runners();
    const pipeline = nightly();
    pipeline.steps = pipeline.steps.filter((each) => each.type === 'seed');
    await orchestratorOf(alone, true).execute(pipeline, {}, 'manual');

    expect(flows.previewSeed).toHaveBeenCalledWith(
      {
        orgId: 'org-dev',
        templateId: PREBUILT_SEED_TEMPLATES[0].id,
        pipeline: { name: 'Nightly reset' },
        answer: { approved: true },
      },
      expect.any(AbortSignal),
    );
    expect(alone.previewSeed).toHaveBeenCalledWith(
      expect.objectContaining({ answer: { approved: false } }),
      expect.any(AbortSignal),
    );
  });

  it("says when what a Seed's org has left could not be read", async () => {
    const flows = runners({
      previewSeed: vi.fn(async () => ({
        ...SEED_PREVIEW,
        storage: { verdict: 'unread' as const, estimateMB: 2, unread: 'INSUFFICIENT_ACCESS' },
      })),
    });

    const run = await orchestratorOf(flows, true).execute(nightly(), {}, 'manual');

    expect(said(run)['Seed'].text).toContain(
      'data storage: about 2 MB to write; what dev has left could not be read (INSUFFICIENT_ACCESS)',
    );
  });

  it('fails a masking its run would refuse, with the code its run gives', async () => {
    const flows = runners({
      previewMasking: vi.fn(async () =>
        Promise.reject(
          Object.assign(new Error('Nothing was masked: Contact holds 60000 record(s).'), {
            code: 'SNAPSHOT_NOT_TAKEN',
          }),
        ),
      ),
    });

    const run = await orchestratorOf(flows, true).execute(nightly(), {}, 'manual');

    expect(run.stepResults.find((r) => r.stepName === 'Mask')).toMatchObject({
      status: 'failed',
      error:
        'Anonymize step "Mask" would be refused: Nothing was masked: Contact holds 60000 record(s).',
      output: { code: 'SNAPSHOT_NOT_TAKEN', dryRun: true },
    });
  });

  it('says what field history keeps of what a masking would write, that the step deletes it, and that it would verify, verifying nothing', async () => {
    const verifyMasking = vi.fn();
    const flows = runners({
      verifyMasking,
      previewMasking: vi.fn(async () => ({
        objects: [{ objectApiName: 'Contact', records: 6, fields: ['Email', 'Description'] }],
        records: 6,
        history: [
          {
            objectApiName: 'Contact',
            historyObject: 'ContactHistory',
            trackedFields: ['Email'],
            withoutValue: ['Description'],
            rows: 3,
            deletable: true,
          },
        ],
      })),
    });
    const pipeline = nightly();
    pipeline.steps = pipeline.steps.map((s) =>
      s.name === 'Mask' ? { ...s, config: { ...s.config, purgeHistory: true, verify: true } } : s,
    );

    const run = await orchestratorOf(flows, true).execute(pipeline, {}, 'manual');

    expect(said(run)['Mask']).toEqual({
      status: 'completed',
      text:
        'Would mask 6 records in dev: 6 of Contact (Email, Description), after a snapshot of ' +
        "them. Contact's field history (ContactHistory) keeps Email, 3 line(s) already holding " +
        'their values for these records: the masking adds a line per record and field it ' +
        'changes, the original value with it. Description is tracked without its value: those ' +
        'lines hold none. The step deletes those lines of the records it masks, for good, as it ' +
        'goes. Once it ended, the step would verify the masking against that snapshot: a value ' +
        'left fails it. Nothing was written.',
    });
    expect(flows.previewMasking).toHaveBeenCalledWith(
      expect.objectContaining({ purgeHistory: true }),
      expect.any(AbortSignal),
    );
    expect(verifyMasking).not.toHaveBeenCalled();
  });

  it('says the posts of the feed a masking would delete, and those it keeps for the comments under them', async () => {
    const posts = { ...{ objectApiName: 'Contact', historyObject: 'ContactFeed', feed: true } };
    const flows = runners({
      previewMasking: vi.fn(async () => ({
        ...{ template: 'GDPR', records: 6, objects: [] },
        history: [
          { ...posts, trackedFields: ['LastName'], rows: 4, commented: 1, deletable: true },
        ],
      })) as never,
    });
    const pipeline = nightly();
    pipeline.steps = pipeline.steps.map((s) =>
      s.name === 'Mask' ? { ...s, config: { ...s.config, purgeHistory: true } } : s,
    );

    const run = await orchestratorOf(flows, true).execute(pipeline, {}, 'manual');

    expect(said(run)['Mask']?.text).toContain(
      "Contact's feed (ContactFeed), 4 post(s) already holding values of LastName for these " +
        'records, 1 of them commented on by people: the masking asks for no post of what it ' +
        'writes; one is made all the same of a followed text of 255 ' +
        'characters or fewer it redacts, of a value that holds a control character, and of ' +
        'every record where the org refuses its SOAP API to the session. The step ' +
        'deletes those posts of the records it masks, for good, as it goes. ' +
        'Those people commented on are kept: purgeCommentedPosts deletes them too',
    );
  });

  it('fails a masking whose field history the step would delete and the user may not, with its code', async () => {
    const flows = runners({
      previewMasking: vi.fn(async () =>
        Promise.reject(
          Object.assign(
            new Error(
              'Nothing was written: the field history of what the run writes cannot be deleted ' +
                'by this user (ContactHistory).',
            ),
            { code: 'HISTORY_NOT_DELETABLE' },
          ),
        ),
      ),
    });
    const pipeline = nightly();
    pipeline.steps = pipeline.steps.map((s) =>
      s.name === 'Mask' ? { ...s, config: { ...s.config, purgeHistory: true } } : s,
    );

    const run = await orchestratorOf(flows, true).execute(pipeline, {}, 'manual');

    expect(run.stepResults.find((r) => r.stepName === 'Mask')).toMatchObject({
      status: 'failed',
      output: { code: 'HISTORY_NOT_DELETABLE', dryRun: true },
    });
  });

  it('fails a Rewind step no one confirmed, as the run does, without reading the org', async () => {
    const flows = runners({ rewindGrant: vi.fn(() => ({ refusal: 'never' as const })) });
    const executor = new StepExecutor();
    registerPipelineSteps(executor, flows);
    applyDryRun(executor, flows);
    const rewind = step('Back', 'rewind', {
      orgId: 'org-dev',
      checkpointId: CHECKPOINT_ID,
      maxRecords: 100,
    });

    const result = await executor.execute(rewind, {
      variables: {},
      previousResults: [],
      pipelineId: 'p-1',
      runId: 'r-1',
    });

    expect(result.status).toBe('failed');
    expect(result.error).toBe(grantRefusalWords('Back', 'never'));
    expect(flows.previewRewind).not.toHaveBeenCalled();
  });

  it('fails a Rewind step whose confirmation was taken back after the check, before reading the org', async () => {
    let checked = false;
    const confirmed = runners().rewindGrant;
    const flows = runners({
      rewindGrant: vi.fn((pipelineId, rewindStep) => {
        if (checked) return { refusal: 'changed' as const };
        checked = true;
        return confirmed!(pipelineId, rewindStep);
      }),
    });
    const executor = new StepExecutor();
    registerPipelineSteps(executor, flows);
    applyDryRun(executor, flows);

    const result = await executor.execute(
      step('Back', 'rewind', { orgId: 'org-dev', checkpointId: CHECKPOINT_ID, maxRecords: 100 }),
      { variables: {}, previousResults: [], pipelineId: 'p-1', runId: 'r-1' },
    );

    expect(result).toMatchObject({
      status: 'failed',
      error: grantRefusalWords('Back', 'changed'),
      output: { code: 'NOT_CONFIRMED', dryRun: true },
    });
    expect(flows.previewRewind).not.toHaveBeenCalled();
  });

  it('says a Notification of the command line would be printed', async () => {
    const flows = runners({ ranFrom: 'commandLine' });
    const executor = new StepExecutor();
    registerPipelineSteps(executor, flows);
    applyDryRun(executor, flows);

    const result = await executor.execute(step('Tell', 'notification', { message: 'Done.' }), {
      variables: {},
      previousResults: [],
      pipelineId: 'p-1',
      runId: 'r-1',
    });

    expect(result.summary).toBe('Not printed in a simulation; the run would print: "Done."');
    expect(flows.notify).not.toHaveBeenCalled();
  });

  it('refuses rather than writes where the host gives no preview of a step that writes', async () => {
    const flows = runners({ simulateSync: undefined, previewMasking: undefined });
    const executor = new StepExecutor();
    registerPipelineSteps(executor, flows);
    applyDryRun(executor, flows);
    const context = { variables: {}, previousResults: [], pipelineId: 'p-1', runId: 'r-1' };

    const sync = await executor.execute(step('Copy', 'sync', { configId: 'cfg-1' }), context);
    const mask = await executor.execute(
      step('Mask', 'anonymize', {
        orgId: 'org-dev',
        templateId: 'tpl-gdpr-standard',
        object: 'Contact',
      }),
      context,
    );

    expect(sync.error).toBe(
      'Sync step "Copy" cannot be simulated here: nothing can read what it would do. Nothing was written.',
    );
    expect(mask.status).toBe('failed');
    expect(flows.runSync).not.toHaveBeenCalled();
    expect(flows.anonymize).not.toHaveBeenCalled();
  });
});
