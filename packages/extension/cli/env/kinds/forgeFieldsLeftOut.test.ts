import { describe, expect, it } from 'vitest';
import type { EnvRunResult, EnvStepResult, ForgeFieldNotWritten } from '@sandforge/shared';
import { runResultLines } from '../envApply.js';
import { forgeDryRunCount, forgeRunCount, readForgeDryRun, readForgeRun } from './forge.js';
import { forgeFieldLines } from './forgeFieldsLeftOut.js';

/*
 * An apply of a `forge` resource whose org hides a field, or lacks it: the
 * clone named it under `result.fieldsNotWritten`, the environment read its
 * answer without the key, and the step said "applied" of records whose field
 * is empty. What the clone prints of itself is read in
 * `sandforge-clone.fieldsNotWritten.test.ts`.
 */

const hidden = (field: string, rows: number, objectApiName = 'Account'): ForgeFieldNotWritten => ({
  objectApiName,
  field,
  reason: 'hidden',
  rows,
});

/** The answer `sandforge clone --json` prints of a run, its result as given. */
const ran = (over: Record<string, unknown>): string =>
  JSON.stringify({
    tool: 'sandforge-clone',
    version: 1,
    dryRun: false,
    result: {
      successCount: 12,
      failedCount: 0,
      createdByObject: [],
      remapInJournal: true,
      createdCountByObject: [{ objectApiName: 'Account', created: 12 }],
      errors: [],
      ...over,
    },
  });

/** The same of a dry run. */
const dryRan = (result: Record<string, unknown>): string =>
  JSON.stringify({
    tool: 'sandforge-clone',
    version: 1,
    dryRun: true,
    result: { wouldInsertCount: 12, failedCount: 0, ...result },
    writePlan: {
      totalRows: 12,
      storageBytes: 24_576,
      objects: [{ objectApiName: 'Account', rows: 12, storageBytes: 24_576 }],
    },
  });

/** What an apply prints of a step that ran `stdout`. */
function said(stdout: string, over: Partial<EnvStepResult> = {}): string[] {
  const answer = readForgeRun(stdout);
  const step = {
    resource: 'example',
    phase: 'run',
    run: 1,
    script: 'sandforge-clone',
    exitCode: 0,
    status: 'applied',
    objects: forgeRunCount(answer).objects,
    answer,
    ...over,
  };
  const result = { steps: [step], status: 'success', state: { serial: 2 } };
  return runResultLines(result as unknown as EnvRunResult, 'apply');
}

describe('the fields an org took no value of from a forge resource', () => {
  it('are named by the apply together where the same thing kept them out, each with its rows', () => {
    const fieldsNotWritten: ForgeFieldNotWritten[] = [
      hidden('Region__c', 12),
      { objectApiName: 'Account', field: 'Legacy__c', reason: 'absent', rows: 3 },
      hidden('Tier__c', 1),
      { objectApiName: 'Account', field: 'Old__c', reason: 'absent', rows: 2 },
      { objectApiName: 'Account', field: 'CurrencyIsoCode', reason: 'absent', rows: 4 },
      { objectApiName: 'Case', field: 'Score__c', reason: 'not-creatable', rows: 2 },
      {
        objectApiName: 'Case',
        field: 'Kind__c',
        reason: 'unclassified',
        rows: 1,
        unclassifiedBecause: 'INSUFFICIENT_ACCESS: FieldDefinition',
      },
    ];

    expect(said(ran({ fieldsNotWritten }))).toEqual([
      '',
      '  example run 1: exit 0, applied  Account 12 created',
      '      Account: sent without Region__c on 12 rows, Tier__c on 1 row: hidden from the user the run writes as by field-level security; give that user Edit on them',
      '      Account: sent without Legacy__c on 3 rows, Old__c on 2 rows: not in the target; deploy them there to copy their values',
      '      Account: sent without CurrencyIsoCode on 4 rows: the target has no such field: the feature that gives it is off there',
      '      Case: sent without Score__c on 2 rows: read only for the user the run writes as',
      '      Case: sent without Kind__c on 1 row: left out of what the target shows the user the run writes as; hidden there or missing, its FieldDefinition could not tell (INSUFFICIENT_ACCESS: FieldDefinition)',
      'apply: success; state serial 2',
    ]);
  });

  it('are named whatever their number: every one of them is empty in the org', () => {
    const fields = Array.from({ length: 60 }, (_, at) => hidden(`Field_${at + 1}__c`, 1));

    const [, , line, ...others] = said(ran({ fieldsNotWritten: fields }));

    for (const { field } of fields) expect(line).toContain(`${field} on 1 row`);
    expect(others).toHaveLength(1);
  });

  it('are named of the relations of contacts with their own accounts, what the clone gave them beside', () => {
    const directRelations = {
      records: 4,
      given: 2,
      without: { records: 1, fields: ['Roles'], refusal: 'FIELD_INTEGRITY_EXCEPTION' },
      filled: { records: 1, relations: [{ id: '07k000000000001AAA', fields: ['Roles'] }] },
    };

    const lines = said(ran({ directRelations }));

    expect(lines).toContainEqual(
      expect.stringMatching(/^ {6}AccountContactRelation: 4 record\(s\) linked to the relation/),
    );
    expect(lines).toContain(
      '      AccountContactRelation: 1 of them given without Roles, which the target refused (FIELD_INTEGRITY_EXCEPTION).',
    );
    expect(lines.join()).not.toContain('07k000000000001AAA');
  });

  it('are named of a run that ended in part too', () => {
    expect(
      said(ran({ fieldsNotWritten: [hidden('Region__c', 12)] }), {
        exitCode: 3,
        status: 'partial',
      } as Partial<EnvStepResult>),
    ).toContainEqual(expect.stringContaining('Account: sent without Region__c on 12 rows: hidden'));
  });

  it('are named by the plan as what the run would leave out, beside its counts and refusing nothing', () => {
    const counted = forgeDryRunCount(
      readForgeDryRun(
        dryRan({ fieldsNotWritten: [hidden('Region__c', 12), hidden('Tier__c', 1)] }),
      ),
    );

    expect(counted.notes).toEqual([
      'Account: would be sent without Region__c on 12 rows, Tier__c on 1 row: hidden from the user the run writes as by field-level security; give that user Edit on them',
    ]);
    expect(counted).toMatchObject({ total: 12, created: 12 });
    expect(counted).not.toHaveProperty('refusal');
  });

  it('go unsaid of a clone that names none, as one before they were named answers', () => {
    expect(said(ran({}))).toEqual([
      '',
      '  example run 1: exit 0, applied  Account 12 created',
      'apply: success; state serial 2',
    ]);
    expect(Object.keys(readForgeRun(ran({})).result)).toEqual(
      Object.keys((JSON.parse(ran({})) as { result: object }).result),
    );
    expect(forgeDryRunCount(readForgeDryRun(dryRan({})))).not.toHaveProperty('notes');
  });

  it('are named when they hold a file’s content, which the clone never copies, by the plan and the apply', () => {
    const fileContentFieldsLeftOut = [{ objectApiName: 'Contract__c', fields: ['Scan__c'] }];

    expect(said(ran({ fileContentFieldsLeftOut }))).toContain(
      "      Contract__c: left empty, as they hold a file's content: Scan__c",
    );
    expect(forgeDryRunCount(readForgeDryRun(dryRan({ fileContentFieldsLeftOut }))).notes).toEqual([
      "Contract__c: would be left empty, as they hold a file's content: Scan__c",
    ]);
  });

  it('are named beside the links whose record is not in the clone, of a step that stays applied', () => {
    const errors = [
      {
        objectApiName: 'Contact',
        stage: 'scope',
        failedCount: 0,
        attemptedCount: 0,
        samples: [
          {
            recordSummary: 'AccountId → Account (2 records)',
            messages: [
              'Written with the lookup empty: the Account record it points at is not in the clone.',
            ],
          },
        ],
      },
    ];

    expect(said(ran({ errors }))).toEqual([
      '',
      '  example run 1: exit 0, applied  Account 12 created',
      '      Contact: written without AccountId on 2 rows: the Account it names is not in the clone',
      'apply: success; state serial 2',
    ]);
    expect(forgeDryRunCount(readForgeDryRun(dryRan({ errors }))).notes).toEqual([
      'Contact: would be written without AccountId on 2 rows: the Account it names is not in the clone',
    ]);
  });

  it('are named beside the orders given their status short of a product the org refused', () => {
    const errors = [
      {
        objectApiName: 'Order',
        stage: 'scope',
        failedCount: 0,
        attemptedCount: 0,
        samples: [
          {
            recordSummary: 'Order 801000000000001AAA Status=Activated',
            messages: [
              'Given this status without 1 of the OrderItem records it has in the source, which did ' +
                'not go in: it is not whole. Settle why first.',
            ],
          },
        ],
      },
    ];
    expect(said(ran({ errors }))).toContain(
      '      Order: 1 given its status without every OrderItem record it has in the source, ' +
        'which the org refused or the clone held back',
    );
  });

  it('are read of a run’s answer alone', () => {
    expect(forgeFieldLines({ tool: 'sandforge-seed', result: { objectResults: [] } })).toEqual([]);
    expect(forgeFieldLines(undefined)).toEqual([]);
  });
});
