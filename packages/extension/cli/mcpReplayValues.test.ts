import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as z from 'zod';
import {
  REPLAY_VALUES,
  forgetReplayValues,
  keepReplayValues,
  replayConfigWords,
  replayValuesFlags,
  type ReplayValues,
} from './mcpReplayValues.js';
import { McpRuns, runsDirOf, stampedId, summaryPathOf } from './mcpRuns.js';

const REGION = { object: 'Account', field: 'Region__c', value: 'EMEA' };
const DESK = { object: 'Contact', field: 'Desk__c', name: 'Unknown desk' };

describe('what an agent may give a replay for the fields its target requires', () => {
  const values = z.strictObject(REPLAY_VALUES);

  it('takes a text, a number or a yes-no for a field, and a named record for a lookup', () => {
    const given = {
      defaultValues: [REGION, { ...REGION, field: 'Rank__c', value: 4 }],
      placeholders: [
        { ...DESK, recordTypeDeveloperName: 'pkg__Support', targetObjectApiName: 'Desk__c' },
      ],
    };
    expect(values.parse(given)).toEqual(given);
    expect(values.parse({})).toEqual({});
  });

  it('refuses a name that is no API name, a record with no name, and a field given twice', () => {
    const saidOf = (given: unknown): string =>
      (values.safeParse(given).error?.issues ?? []).map((issue) => issue.message).join('; ');

    expect(saidOf({ defaultValues: [{ ...REGION, field: 'Region c' }] })).toContain('field name');
    expect(saidOf({ placeholders: [{ ...DESK, object: 'Contact"]' }] })).toContain('an API name');
    expect(values.safeParse({ placeholders: [{ ...DESK, name: '' }] }).success).toBe(false);
    expect(saidOf({ defaultValues: [REGION, REGION] })).toBe(
      'Account.Region__c is given twice: give it once',
    );
    expect(saidOf({ placeholders: [DESK, { ...DESK, name: 'Another' }] })).toBe(
      'Contact.Desk__c is given twice: give it once',
    );
  });
});

describe('the file a replay reads the values of its call from', () => {
  let journalDir: string;
  let launch: { handle: string; summary: string };

  beforeEach(async () => {
    journalDir = await mkdtemp(join(tmpdir(), 'sandforge-replay-values-'));
    const handle = stampedId('mr', new Date());
    launch = { handle, summary: summaryPathOf(runsDirOf(journalDir), handle) };
  });
  afterEach(() => rm(journalDir, { recursive: true, force: true }));

  it('is its owner’s alone, named by the run, and taken away', async () => {
    const given: ReplayValues = { defaultValues: [REGION], placeholders: [DESK] };
    const [flag, file = ''] = replayValuesFlags(given, launch);
    await keepReplayValues(given, launch);

    expect(flag).toBe('--replay-config');
    expect(file).toBe(join(runsDirOf(journalDir), `${launch.handle}.config.json`));
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({
      requiredFieldDefaults: { 'Account.Region__c': 'EMEA' },
      requiredLookupPlaceholders: { 'Contact.Desk__c': { name: 'Unknown desk' } },
    });
    // Windows keeps no such mode.
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600);

    await forgetReplayValues(launch);
    expect(await readdir(runsDirOf(journalDir))).toEqual([]);
  });

  it('is none for a call that gave nothing', async () => {
    for (const given of [{}, { defaultValues: [], placeholders: [] }]) {
      expect(replayValuesFlags(given, launch)).toEqual([]);
      await keepReplayValues(given, launch);
    }
    expect(existsSync(runsDirOf(journalDir))).toBe(false);
    await expect(forgetReplayValues(launch)).resolves.toBeUndefined();
  });

  it('goes a day later when the server that wrote it was killed, by the sweep of the next one', async () => {
    const dir = runsDirOf(journalDir);
    const old = stampedId('mr', new Date(Date.now() - 48 * 60 * 60_000));
    await keepReplayValues({ placeholders: [DESK] }, launch);
    await keepReplayValues({ defaultValues: [REGION] }, { handle: old, summary: launch.summary });
    const longAgo = new Date(Date.now() - 24 * 60 * 60_000 - 1_000);
    await utimes(join(dir, `${old}.config.json`), longAgo, longAgo);

    await new McpRuns({ dir, holdMs: 10 }).sweep();

    expect(await readdir(dir)).toEqual([`${launch.handle}.config.json`]);
  });
});

describe('what a refusal for want of a configuration asks of an agent', () => {
  const region =
    '- requiredFieldDefaults["Account.Region__c"]: a string for this required field [LOAD_CONFIG]';
  const desk =
    '- requiredLookupPlaceholders["Contact.Desk__c"]: a placeholder (name + ' +
    'recordTypeDeveloperName) for this required lookup to Desk__c [LOAD_CONFIG]';

  it('names the parameter of each field once, however often its lines do', () => {
    expect(replayConfigWords({ target: 'SB' }, `${region}\n${region}`)).toBe(
      'SB requires the field LOAD_CONFIG names above, and the checkpoint leaves it empty. Ask ' +
        'the person using you for the value, then call checkpoint_replay again, its dry run ' +
        'first, with defaultValues: [{"object":"Account","field":"Region__c","value":"…"}].',
    );
  });

  it('has the values the call gave given again beside those it lacks', () => {
    expect(replayConfigWords({ target: 'SB', defaultValues: [REGION] }, desk)).toContain(
      'with placeholders: [{"object":"Contact","field":"Desk__c","name":"…"}], beside the ' +
        'others this call gave.',
    );
  });

  it('gives back a placeholder the target will not take with what is to correct', () => {
    const notThere =
      '- requiredLookupPlaceholders["Contact.Desk__c"]: record type Support is not on Desk__c ' +
      'in the target org — deploy it before loading [LOAD_CONFIG]';
    const noObject =
      '- requiredLookupPlaceholders["Case.Any__c"].targetObjectApiName: the target describe ' +
      'names no object this lookup points at [LOAD_CONFIG]';
    const placeholders = [
      { ...DESK, recordTypeDeveloperName: 'Support' },
      { object: 'Case', field: 'Any__c', name: 'Unknown' },
    ];
    expect(replayConfigWords({ target: 'SB', placeholders }, `${notThere}\n${noObject}`)).toContain(
      'with placeholders: [{"object":"Contact","field":"Desk__c","name":"Unknown desk",' +
        '"recordTypeDeveloperName":"…"},{"object":"Case","field":"Any__c","name":"Unknown",' +
        '"targetObjectApiName":"…"}].',
    );
  });

  it('says nothing of another refusal, nor of one that names no field', () => {
    expect(replayConfigWords({ target: 'SB' }, region.replace('LOAD_CONFIG', 'X'))).toBeUndefined();
    expect(
      replayConfigWords({ target: 'SB' }, 'Extract the dataset again. [LOAD_CONFIG]'),
    ).toBeUndefined();
  });
});
