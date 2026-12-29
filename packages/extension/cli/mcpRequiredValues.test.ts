import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { defaultValuesOf, requiredFieldWords, valuesKept } from './mcpRequiredValues.js';
import { runsDirOf, stampedId, summaryPathOf } from './mcpRuns.js';

const gap = (objectApiName: string, field: string, answeredBy?: string) => ({
  kind: 'required_field_missing',
  severity: 'blocking',
  objectApiName,
  field,
  ...(answeredBy !== undefined ? { answeredBy } : {}),
});

describe('what the answer of a clone says of a field only its target requires', () => {
  it('says a field only a person account holds refuses the person accounts alone', () => {
    const answer = {
      dryRun: true,
      writePlan: { objects: [{ objectApiName: 'Account', rows: 3 }] },
      targetGaps: {
        gaps: [{ ...gap('Account', 'Birth_Date__pc'), detail: { personAccountsOnly: true } }],
      },
    };

    expect(
      requiredFieldWords({ tool: 'clone_records', target: 'SB', dryRun: true }, answer)[0],
    ).toBe(
      'Account.Birth_Date__pc is a field SB requires that the clone does not write: a real run ' +
        "sees every person account refused, unless defaultValues gives it a value; a company's " +
        'account goes in without it.',
    );
  });

  const call = { tool: 'clone_records', target: 'SB', dryRun: true };
  const planned = {
    dryRun: true,
    writePlan: {
      objects: [
        { objectApiName: 'Account', rows: 3 },
        { objectApiName: 'Contact', rows: 6 },
      ],
    },
  };

  it('names each field with no value, the values to ask the person for, and the call that gives them', () => {
    const answer = {
      ...planned,
      targetGaps: {
        gaps: [
          gap('Account', 'Region__c'),
          gap('Contact', 'Code__c', 'default "C-1"'),
          gap('Contact', 'Badge__c'),
          { kind: 'validation_rule', objectApiName: 'Contact', field: 'Email' },
        ],
      },
    };

    expect(requiredFieldWords(call, answer)).toEqual([
      'Account.Region__c is a field SB requires that the clone does not write: a real run sees ' +
        'every record of Account refused, unless defaultValues gives it a value.',
      'Contact.Badge__c is a field SB requires that the clone does not write: a real run sees ' +
        'every record of Contact refused, unless defaultValues gives it a value.',
      'Ask the person using you for each value, then call clone_records again, its dry run ' +
        'first, with defaultValues: [{"object":"Account","field":"Region__c","value":"…"},' +
        '{"object":"Contact","field":"Badge__c","value":"…"}].',
    ]);
    const given = [{ object: 'Contact', field: 'Code__c', value: 'C-1' }];
    expect(requiredFieldWords({ ...call, defaultValues: given }, answer).at(-1)).toMatch(
      /, beside those this call gave\.$/,
    );
    // The plan of a whole org is its own dry run.
    expect(
      requiredFieldWords({ ...call, tool: 'clone_org_plan', kept: true }, answer).at(-1),
    ).toContain('then call clone_org_plan again with defaultValues: ');
  });

  it('says nothing of an object the clone writes no record of, dry run or run', () => {
    // Run for real, a clone of three leads said a field of Account, which the
    // graph reached and the clone wrote nothing of.
    const targetGaps = { gaps: [gap('Account', 'Region__c')] };
    const run = {
      targetGaps,
      result: { status: 'success', readByObject: [{ objectApiName: 'Lead', read: 3 }] },
    };
    const accounts = {
      targetGaps,
      result: { readByObject: [{ objectApiName: 'Account', read: 3 }] },
    };

    expect(
      requiredFieldWords(call, {
        targetGaps,
        writePlan: {
          objects: [
            { objectApiName: 'Lead', rows: 3 },
            { objectApiName: 'Account', rows: 0 },
          ],
        },
      }),
    ).toEqual([]);
    expect(requiredFieldWords({ ...call, dryRun: false }, run)).toEqual([]);
    expect(requiredFieldWords({ ...call, dryRun: false }, accounts)).toHaveLength(2);
  });

  it('asks the run for the values of its dry run, naming the fields and no value; a plan keeps them', () => {
    const defaultValues = [{ object: 'Account', field: 'Region__c', value: 'Quokka' }];
    const answer = { ...planned, targetGaps: { gaps: [gap('Account', 'Region__c', 'default')] } };

    const said = requiredFieldWords({ ...call, defaultValues }, answer);

    expect(said).toEqual([
      'This dry run was given defaultValues for Account.Region__c: give clone_records the same ' +
        'with dryRun: false, or its run goes without them.',
    ]);
    expect(requiredFieldWords({ ...call, defaultValues, dryRun: false }, answer)).toEqual([]);
    expect(requiredFieldWords({ ...call, defaultValues, kept: true }, answer)).toEqual([]);
  });

  it('says nothing of an answer that does not read as a clone’s', () => {
    for (const answer of [undefined, null, 'x', [], {}, { targetGaps: { gaps: 'x' } }]) {
      expect(requiredFieldWords(call, answer)).toEqual([]);
    }
  });
});

describe('the values a call gives', () => {
  let journalDir: string;
  beforeEach(async () => {
    journalDir = await mkdtemp(join(tmpdir(), 'sandforge-values-'));
  });
  afterEach(async () => {
    await rm(journalDir, { recursive: true, force: true });
  });

  it('are read as a Forge configuration reads them', () => {
    const values = [
      { object: 'Account', field: 'Region__c', value: 'EMEA' },
      { object: 'Account', field: 'Rank__c', value: 3 },
      { object: 'Account', field: 'Active__c', value: true },
    ];

    expect(defaultValuesOf().parse(values)).toEqual(values);
    expect(
      defaultValuesOf().safeParse([{ object: 'Account; DROP', field: 'X', value: 1 }]).success,
    ).toBe(false);
    expect(
      defaultValuesOf().safeParse([{ object: 'Account', field: 'X', value: null }]).success,
    ).toBe(false);
  });

  it('go to a file of their run alone, its owner’s, taken away once it has ended', async () => {
    const handle = stampedId('mr');
    const dir = runsDirOf(journalDir);
    const defaultValues = [{ object: 'Account', field: 'Region__c', value: 'Quokka' }];

    const kept = await valuesKept(defaultValues, { handle, summary: summaryPathOf(dir, handle) });

    const file = join(dir, `${handle}.config.json`);
    expect(kept.line).toEqual(['--config', file]);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ defaultValues });
    // Windows keeps no such mode.
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600);
    await kept.remove();
    expect(await readdir(dir)).toEqual([]);
    await kept.remove();
  });

  it('write nothing for a call that gives none', async () => {
    const handle = stampedId('mr');
    const launch = { handle, summary: summaryPathOf(runsDirOf(journalDir), handle) };

    for (const none of [undefined, []]) {
      const kept = await valuesKept(none, launch);
      expect(kept.line).toEqual([]);
      await kept.remove();
    }
    expect(existsSync(runsDirOf(journalDir))).toBe(false);
  });
});
