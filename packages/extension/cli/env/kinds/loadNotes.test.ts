import { describe, expect, it } from 'vitest';
import type { EnvRunResult, EnvStepResult } from '@sandforge/shared';

import { runResultLines } from '../envApply.js';
import { frozenDryRunCount, readFrozenDryRun, readFrozenRun } from './frozen.js';
import { readReplayRun } from './replay.js';

/*
 * What a load, or a replay, says beside its counts: the plan of an
 * environment and its apply said nothing of the real addresses a dataset
 * holds, which `frozen load` says of both.
 */

const KEPT = [{ field: 'EmailMessage.ValidatedFromAddress', kind: 'email', values: 12 }];
const KEPT_LINE =
  '! the dataset holds, as its source does: 12 email address(es) in ' +
  'EmailMessage.ValidatedFromAddress. The version that froze it kept what this one does not. ' +
  'Extract it again, and replace the copies already shared.';

/** A record the load filled a required picklist of, as its report lists it. */
const FILLED = {
  objectApiName: 'Opportunity',
  field: 'StageName',
  referenceId: 'Opportunity-000001',
  value: '',
  rule: { action: 'replace', value: 'Prospecting' },
  scope: 'empty',
};
const REPORT = {
  alignment: { adjustments: [FILLED, { ...FILLED, referenceId: 'Opportunity-000002' }] },
  requiredDefaults: [{ objectApiName: 'Contact', field: 'Site__c', affectedRecords: 3 }],
};
/** What a step says of that report, with the way to choose the value a record was given. */
const reportLines = (chooseIt: string) => [
  '      a picklist the target requires — Opportunity.StageName: 2 record(s), left empty, ' +
    `written with "Prospecting" (to choose it, ${chooseIt})`,
  '      declared in requiredFieldDefaults — default for Contact.Site__c: 3 record(s)',
];

/** The step an apply keeps of a run, its answer as read. */
const lines = (step: Partial<EnvStepResult>): string[] =>
  runResultLines(
    {
      steps: [
        { resource: 'claims', phase: 'run', run: 1, exitCode: 0, status: 'applied', ...step },
      ],
      status: 'success',
      state: { serial: 2 },
    } as unknown as EnvRunResult,
    'apply',
  );

const ranFrozen = (report: Record<string, unknown>) =>
  lines({
    script: 'sandforge-frozen',
    objects: [{ object: 'EmailMessage', created: 12, refused: 0, deleted: 0, kept: 0 }],
    answer: readFrozenRun(
      JSON.stringify({
        tool: 'sandforge-frozen',
        step: 'load',
        posted: [{ type: 'frozen:load:response', payload: { report } }],
      }),
    ),
  });

describe('what an environment says of a frozen load beside its counts', () => {
  it('says in its plan that the dataset holds the real addresses its source does, and the way out', () => {
    const count = frozenDryRunCount(
      readFrozenDryRun(
        JSON.stringify({
          tool: 'sandforge-frozen',
          step: 'load',
          objects: [
            {
              objectApiName: 'EmailMessage',
              fromFiles: 12,
              toInsert: 12,
              toLink: 0,
              notSent: 0,
              toPurge: 0,
              toDeactivate: 0,
            },
          ],
          posted: [
            {
              type: 'frozen:load:preview:response',
              payload: { plan: { perObject: [], contactPointsKept: KEPT } },
            },
          ],
        }),
      ),
    );

    expect(count.refusal).toBeUndefined();
    expect(count.notes).toEqual([KEPT_LINE]);
  });

  it('says under the step of its apply those addresses, and by field what a record was given', () => {
    expect(ranFrozen({ ...REPORT, contactPointsKept: KEPT })).toEqual([
      '',
      '  claims run 1: exit 0, applied  EmailMessage 12 created',
      `      ${KEPT_LINE}`,
      ...reportLines('declare it in requiredFieldDefaults'),
      'apply: success; state serial 2',
    ]);
  });

  it('says nothing more of a load whose dataset holds none, nor of an answer without its report', () => {
    expect(ranFrozen({ alignment: { adjustments: [] }, requiredDefaults: [] })).toHaveLength(3);
    expect(lines({ script: 'sandforge-frozen', objects: [], answer: undefined })).toHaveLength(3);
  });

  it('says under the step of a replay by field what a record was given, and that its configuration goes with its own command', () => {
    expect(
      lines({
        script: 'sandforge-checkpoint',
        objects: [],
        answer: readReplayRun(
          JSON.stringify({
            command: 'replay',
            action: 'replay',
            checkpoint: { id: 'cp-1', organizationId: 'org-src' },
            target: { alias: 'uat' },
            exit: 0,
            result: REPORT,
          }),
        ),
      }).slice(2, -1),
    ).toEqual(
      reportLines(
        'replay the checkpoint on its own, with a --replay-config file whose ' +
          'requiredFieldDefaults declares it',
      ),
    );
  });
});
