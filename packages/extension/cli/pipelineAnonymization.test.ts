import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', async (original) => ({
  ...(await original<typeof import('./sfSession.js')>()),
  loadOrg: vi.fn(),
  makeConn: vi.fn(),
}));
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(),
}));
vi.mock('../src/modules/forge/ForgeRunRemoval.js', async (original) => ({
  ...(await original<typeof import('../src/modules/forge/ForgeRunRemoval.js')>()),
  removalOrg: vi.fn(),
}));
vi.mock('../src/core/connection/ConnectionHelper.js', async (original) => ({
  ...(await original<typeof import('../src/core/connection/ConnectionHelper.js')>()),
  getJsforceConnection: vi.fn(),
}));

import { ANONYMIZATION_ENV, type PipelineFileSyncConfig } from '@sandforge/shared';
import { anonymizationWords } from './anonymizationWords.js';
import { RELAYED_BY_VARIABLE } from './scriptRunner.js';
import type { PlanRefusal } from './sandforge-pipeline.js';
import { loadOrg } from './sfSession.js';
import { PipelineWorld, WORLD_TARGET_ID, step } from './testing/pipelineWorld.js';

/*
 * `SANDFORGE_ANONYMIZATION` and the steps of a pipeline: a value it does not
 * take stops the command, and `everything` reaches the Sync steps whose
 * configuration does not say whether it anonymizes.
 */

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-pipeline-mode-'));
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(dir, 'journal'));
  vi.stubEnv('SANDFORGE_FROZEN_SALT', '');
  vi.stubEnv(RELAYED_BY_VARIABLE, '');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const ORGS = {
  'reg-uat': {
    alias: 'UAT',
    organizationId: WORLD_TARGET_ID,
    kind: 'sandbox' as const,
    staging: false,
  },
  'reg-src': {
    alias: 'SRC',
    organizationId: '00D000000000008SRC',
    kind: 'sandbox' as const,
    staging: false,
  },
};

/** A Sync configuration that inserts the accounts of SRC into UAT, and what it says besides. */
function accounts(id: string, said: Record<string, unknown> = {}): PipelineFileSyncConfig {
  return {
    id,
    name: id,
    description: '',
    sourceOrgId: 'reg-src',
    targetOrgId: 'reg-uat',
    direction: 'source_to_target',
    mode: 'full',
    objects: [
      {
        objectApiName: 'Account',
        operation: 'insert',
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
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...said,
  };
}

/** A pipeline of a Sync step per configuration, named after it, in a world that holds two accounts. */
function pipelineOf(...configs: PipelineFileSyncConfig[]): { world: PipelineWorld; file: string } {
  const world = new PipelineWorld(dir, [
    { alias: 'UAT', organizationId: WORLD_TARGET_ID },
    { alias: 'SRC', organizationId: '00D000000000008SRC' },
  ]);
  world.env.copyIn('Account', [{ Name: 'Held one' }, { Name: 'Held two' }]);
  const file = world.file({
    orgs: ORGS,
    steps: configs.map(({ id }) => step(`step-${id}`, `Push ${id}`, 'sync', { configId: id })),
    syncConfigs: Object.fromEntries(configs.map((config) => [config.id, config])),
  });
  return { world, file };
}

interface Answer {
  notes: string[];
  refusals?: PlanRefusal[];
  steps: Array<{ name: string; status?: string }>;
}

const EVERYTHING_LEAVES = anonymizationWords('everything');

describe('a value SANDFORGE_ANONYMIZATION does not take', () => {
  it('refuses plan, run and its dry run, exit 2, before any org is reached, naming the two it takes', async () => {
    const { world, file } = pipelineOf(accounts('one'));
    for (const line of [['plan'], ['run'], ['run', '--dry-run'], ['run', '--json']]) {
      for (const value of ['all', 'true', '1']) {
        vi.stubEnv(ANONYMIZATION_ENV, value);
        const run = await world.run([...line, '--file', file]);
        expect(run.code, line.join(' ')).toBe(2);
        expect(run.stderr).toBe(
          `SANDFORGE_ANONYMIZATION is "${value}": everything has each Sync step whose ` +
            'configuration does not say whether it anonymizes go as with anonymize: true, ' +
            'standard or leaving it out has each go as the file says. Nothing was run. ' +
            'Run with --help.\n',
        );
        expect(run.stdout).toBe('');
        expect(loadOrg).not.toHaveBeenCalled();
      }
    }
    expect(world.env.records('Account')).toHaveLength(2);
  });

  it('goes on once one of the two is given, as its refusal says', async () => {
    const { world, file } = pipelineOf(accounts('one'));
    for (const value of ['standard', 'everything', ' Everything ', '']) {
      vi.stubEnv(ANONYMIZATION_ENV, value);
      const plan = await world.run(['plan', '--file', file]);
      expect(plan.stderr).toBe('');
      expect(plan.code).toBe(0);
    }
  });

  it('stops neither the history nor a confirmation, which copy no record', async () => {
    const { world, file } = pipelineOf(accounts('one'));
    vi.stubEnv(ANONYMIZATION_ENV, 'all');
    expect((await world.run(['history', '--file', file])).code).toBe(0);
    const confirmed = await world.run(['confirm', '--file', file]);
    expect(confirmed.stderr).not.toContain(ANONYMIZATION_ENV);
  });
});

describe('the mode everything asked of a pipeline by the variable', () => {
  it('has a Sync step whose configuration does not say anonymize what it writes, and its plan says so', async () => {
    vi.stubEnv(ANONYMIZATION_ENV, 'everything');
    const { world, file } = pipelineOf(accounts('one'));

    const plan = JSON.parse((await world.run(['plan', '--file', file, '--json'])).stdout) as Answer;
    expect(plan.notes).toEqual([
      'Sync "Push one": personal data in the mode everything, as SANDFORGE_ANONYMIZATION asks. ' +
        `${EVERYTHING_LEAVES} The field an upsert matches on stays as read. ` +
        'SANDFORGE_FROZEN_SALT is not set: the runs of this machine share a salt kept here, and ' +
        'a run elsewhere, on a CI runner say, gives the same values other pseudonyms, and ' +
        'reads every record of a delta configuration again.',
    ]);

    const run = await world.run(['run', '--file', file, '--json']);

    expect(run.code).toBe(0);
    expect((JSON.parse(run.stdout) as Answer).notes).toEqual(plan.notes);
    const names = world.env.records('Account').map((row) => row['Name']);
    expect(names).toHaveLength(4);
    expect(names.filter((name) => name === 'Held one' || name === 'Held two')).toHaveLength(2);
  });

  it('copies as before without it, and its plan says so, with how to have it anonymized', async () => {
    const { world, file } = pipelineOf(accounts('one'));
    const copied =
      'Sync "Push one": personal data copied as the source holds it, but for emails and phone ' +
      'numbers unless kept: its configuration does not say whether it anonymizes, and ' +
      'SANDFORGE_ANONYMIZATION does not ask for it. To have it anonymized, set ' +
      'SANDFORGE_ANONYMIZATION=everything where the run starts, and SANDFORGE_FROZEN_SALT for ' +
      'the same pseudonyms on every run.';

    for (const value of ['', 'standard']) {
      vi.stubEnv(ANONYMIZATION_ENV, value);
      const plan = await world.run(['plan', '--file', file, '--json']);
      expect(plan.code).toBe(0);
      expect((JSON.parse(plan.stdout) as Answer).notes).toEqual([copied]);
      expect((await world.run(['plan', '--file', file])).stdout).toContain(`  ${copied}\n`);
    }

    const run = await world.run(['run', '--file', file, '--json']);

    expect(run.code).toBe(0);
    expect((JSON.parse(run.stdout) as Answer).notes).toEqual([copied]);
    const names = world.env.records('Account').map((row) => row['Name']);
    expect(names.sort()).toEqual(['Held one', 'Held one', 'Held two', 'Held two']);
  });

  it('says nothing of a configuration that says itself whether it anonymizes, without the variable', async () => {
    const { world, file } = pipelineOf(
      accounts('on', { anonymize: true }),
      accounts('off', { anonymize: false }),
    );

    const plan = JSON.parse((await world.run(['plan', '--file', file, '--json'])).stdout) as Answer;

    expect(plan.notes).toEqual([]);
  });

  it('says on a CI runner that no salt is kept there, and to give one from a secret of the job', async () => {
    vi.stubEnv(ANONYMIZATION_ENV, 'everything');
    vi.stubEnv('CI', 'true');
    const { world, file } = pipelineOf(accounts('one'));

    const said = (await world.run(['plan', '--file', file])).stdout;

    expect(said).toContain('SANDFORGE_FROZEN_SALT is not set, and a CI runner keeps no salt: ');
    expect(said).toContain('Keep a salt in a secret of the job, and give it in that variable.');
    expect(said).not.toContain('kept here');
  });

  it('says nothing of the salt when the environment holds one', async () => {
    vi.stubEnv(ANONYMIZATION_ENV, 'everything');
    vi.stubEnv('SANDFORGE_FROZEN_SALT', 'a-salt-of-the-tests-alone-0123456789');
    const { world, file } = pipelineOf(accounts('one'));

    const run = await world.run(['plan', '--file', file]);

    expect(run.stdout).toContain('as SANDFORGE_ANONYMIZATION asks. ');
    expect(run.stdout).not.toContain('SANDFORGE_FROZEN_SALT');
  });

  it('says, of a plan the MCP server relays, that the run a person starts needs the variable too', async () => {
    vi.stubEnv(ANONYMIZATION_ENV, 'everything');
    vi.stubEnv(RELAYED_BY_VARIABLE, 'sandforge mcp');
    const { world, file } = pipelineOf(accounts('one'));

    const plan = JSON.parse((await world.run(['plan', '--file', file, '--json'])).stdout) as Answer;

    expect(plan.notes).toEqual([
      expect.stringContaining(
        'as SANDFORGE_ANONYMIZATION asks, which the terminal its run is started from must hold too. ',
      ),
    ]);
  });

  it('leaves what a configuration says of itself, and the template of an Anonymize step, each said', async () => {
    vi.stubEnv(ANONYMIZATION_ENV, 'everything');
    const world = new PipelineWorld(dir, [
      { alias: 'UAT', organizationId: WORLD_TARGET_ID },
      { alias: 'SRC', organizationId: '00D000000000008SRC' },
    ]);
    world.env.copyIn('Account', [{ Name: 'Held one' }]);
    const file = world.file({
      orgs: ORGS,
      steps: [
        step('s1', 'As held', 'sync', { configId: 'off' }),
        step('s2', 'Replaced', 'sync', { configId: 'on' }),
        step('s3', 'Mask', 'anonymize', { orgId: 'reg-uat', templateId: 'tpl-gdpr-standard' }),
      ],
      syncConfigs: {
        off: accounts('off', { anonymize: false }),
        on: accounts('on', { anonymize: true }),
      },
    });

    const plan = JSON.parse((await world.run(['plan', '--file', file, '--json'])).stdout) as Answer;

    expect(plan.notes).toEqual([
      expect.stringMatching(
        /^Sync "Replaced": personal data in the mode everything, as its configuration says anonymize: true\. /,
      ),
      'Sync "As held": personal data copied as the source holds it, but for emails and phone ' +
        'numbers unless kept: its configuration says anonymize: false, which ' +
        'SANDFORGE_ANONYMIZATION does not change. To have it anonymized, tick it under Options ' +
        'on the Sync page, save, and export the pipeline again, or set anonymize to true in its ' +
        'configuration in this file.',
      'Anonymize "Mask": masked with the template the step names, which SANDFORGE_ANONYMIZATION ' +
        'does not change.',
    ]);
  });

  it('refuses before the first step a Sync that would then anonymize records and copy their files unaccepted', async () => {
    const files = { maxFileSizeMB: 5, maxRunMB: 50 };
    const { world, file } = pipelineOf(accounts('one'), accounts('two', { files }));
    expect((await world.run(['plan', '--file', file])).code).toBe(0);
    vi.stubEnv(ANONYMIZATION_ENV, 'everything');

    const run = await world.run(['run', '--file', file, '--json']);

    expect(run.code).toBe(2);
    expect((JSON.parse(run.stdout) as Answer).refusals).toEqual([
      {
        code: 'FILES_NOT_ACCEPTED',
        step: 'Push two',
        message:
          'Sync step "Push two" copies the files of its records, and anonymizes the records: a ' +
          'file cannot be anonymized, its content and its name go as the source holds them.',
        wayOut:
          'Accept under Options on the Sync page that the files are copied as they are, or turn ' +
          'the copy off, save, and export the pipeline again; or in this file, set ' +
          "files.acceptedAsIs to true in the Sync's configuration.",
      },
    ]);
    expect(world.env.records('Account')).toHaveLength(2);

    const accepted = pipelineOf(accounts('two', { files: { ...files, acceptedAsIs: true } }));
    expect((await accepted.world.run(['plan', '--file', accepted.file])).code).toBe(0);
  });
});
