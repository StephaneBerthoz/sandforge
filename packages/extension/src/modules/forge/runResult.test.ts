import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ForgeGraph } from '@sandforge/shared';
import type { ExecutionSummary } from './ForgeExecutor.js';
import { finishedRunStatus, forgeRunResult, valuesToVerify } from './runResult.js';

const GRAPH: ForgeGraph = {
  nodes: [],
  edges: [],
  totalRecords: 3,
  estimatedSizeMB: 0.1,
  estimatedDurationSeconds: 4,
};

/** A run that created an Account and a Contact, and linked an Account the target held. */
function summary(overrides: Partial<ExecutionSummary> = {}): ExecutionSummary {
  return {
    successCount: 2,
    updatedCount: 0,
    linkedCount: 1,
    wouldInsertCount: 0,
    failedCount: 0,
    skippedCount: 0,
    remapCount: 3,
    errors: [],
    truncatedObjects: [],
    remapTable: {
      '001000000000001SRC': '001000000000001AAA',
      '001000000000002SRC': '001000000000002AAA',
      '003000000000001SRC': '003000000000001AAA',
    },
    existingRecords: [{ objectApiName: 'Account', linked: 1, unidentified: 0 }],
    existingSourceIds: ['001000000000002SRC'],
    updatedSourceIds: [],
    remapByObject: [
      { objectApiName: 'Account', created: 1, linked: 1 },
      { objectApiName: 'Contact', created: 1, linked: 0 },
    ],
    createdByObject: [
      { objectApiName: 'Account', sourceIds: ['001000000000001SRC'] },
      { objectApiName: 'Contact', sourceIds: ['003000000000001SRC'] },
    ],
    readByObject: [
      { objectApiName: 'Account', read: 2 },
      { objectApiName: 'Contact', read: 1 },
    ],
    failedReads: [],
    ...overrides,
  };
}

describe('finishedRunStatus', () => {
  it('calls a run with no failure a success', () => {
    expect(finishedRunStatus(summary())).toBe('success');
  });

  it('calls a run taken up partial when a part before it lost rows it does not send again', () => {
    const earlier = {
      objectApiName: 'OrderItem',
      stage: 'scope' as const,
      failedCount: 0,
      attemptedCount: 0,
      samples: [],
    };

    expect(
      finishedRunStatus(
        summary({ errors: [{ ...earlier, refusedEarlier: { rows: 1, codes: [] } }] }),
      ),
    ).toBe('partial');
    // The same report without the rows is a note, and costs a run nothing.
    expect(finishedRunStatus(summary({ errors: [earlier] }))).toBe('success');
  });

  it('calls a run taken up partial when its source no longer holds what it was to copy', () => {
    const gone = {
      objectApiName: 'Account',
      stage: 'scope' as const,
      failedCount: 0,
      attemptedCount: 0,
      samples: [],
      goneFromSource: { rows: 0, ids: [], startedFrom: ['001000000000001AAA'] },
    };

    expect(finishedRunStatus(summary({ errors: [gone] }))).toBe('partial');
  });

  it('calls a run that failed some records and settled others partial, however it settled them', () => {
    const failing = {
      successCount: 0,
      updatedCount: 0,
      linkedCount: 0,
      failedCount: 3,
      failedReads: [],
    };

    expect(finishedRunStatus({ ...failing, successCount: 1 })).toBe('partial');
    expect(finishedRunStatus({ ...failing, updatedCount: 1 })).toBe('partial');
    expect(finishedRunStatus({ ...failing, linkedCount: 1 })).toBe('partial');
  });

  it('does not count a missing parent it brought along as a record it was asked for', () => {
    const failing = { ...summary(), successCount: 0, linkedCount: 0, failedCount: 1 };
    const brought = (rows: number) => ({
      orphanParentsCopied: [{ objectApiName: 'Project__c', rows }],
    });

    // The one record asked for was refused: its parent alone went in.
    expect(finishedRunStatus({ ...failing, successCount: 1, ...brought(1) })).toBe('failure');
    expect(finishedRunStatus({ ...failing, wouldInsertCount: 1, ...brought(1) })).toBe('failure');
    expect(finishedRunStatus({ ...failing, successCount: 3, ...brought(2) })).toBe('partial');
    expect(finishedRunStatus({ ...failing, linkedCount: 1, ...brought(0) })).toBe('partial');
  });

  it('calls a run that settled none of the records it tried a failure', () => {
    expect(
      finishedRunStatus({
        successCount: 0,
        updatedCount: 0,
        linkedCount: 0,
        failedCount: 3,
        failedReads: [],
      }),
    ).toBe('failure');
  });

  it('calls a run whose reads failed a failure, though a failed read counts no record', () => {
    // A record-scoped clone never learns how many rows the object it could not
    // read held: none is counted as failed, and the run did not succeed.
    const unread = { successCount: 0, updatedCount: 0, linkedCount: 0, failedCount: 0 };

    expect(finishedRunStatus({ ...unread, failedReads: ['Opportunity'] })).toBe('failure');
    expect(finishedRunStatus({ ...unread, successCount: 2, failedReads: ['Contact'] })).toBe(
      'partial',
    );
  });

  it('calls a run that could not read the names it reads its texts for partial, a bound met alone a success', () => {
    const names = { people: 2, companies: 1 };
    const ran = {
      successCount: 0,
      updatedCount: 0,
      linkedCount: 0,
      failedCount: 0,
      failedReads: [],
    };
    const unread = [{ objectApiName: 'Contact', code: 'ECONNRESET' }];

    expect(finishedRunStatus({ ...ran, namesInTexts: { ...names, unread } })).toBe('partial');
    expect(finishedRunStatus({ ...ran, successCount: 3, namesInTexts: { ...names, unread } })).toBe(
      'partial',
    );
    expect(
      finishedRunStatus({ ...ran, namesInTexts: { ...names, past: { most: 2, people: true } } }),
    ).toBe('success');
    expect(finishedRunStatus({ ...ran, failedCount: 1, namesInTexts: { ...names, unread } })).toBe(
      'failure',
    );
  });

  it('calls a simulation that would have created records and failed others partial', () => {
    const simulated = {
      successCount: 0,
      updatedCount: 0,
      linkedCount: 0,
      failedCount: 2,
      failedReads: [],
    };

    expect(finishedRunStatus({ ...simulated, wouldInsertCount: 3 })).toBe('partial');
    expect(finishedRunStatus({ ...simulated, wouldInsertCount: 0 })).toBe('failure');
  });

  it('calls a run that skipped an object whole partial, though its report counts no record', () => {
    // The target takes no insert of the object, and the run read one row of
    // it only to know: nothing is counted as failed, and the object is lost.
    const skipped = {
      objectApiName: 'Case',
      stage: 'scope' as const,
      failedCount: 0,
      attemptedCount: 0,
      skipped: true,
      samples: [],
    };

    expect(finishedRunStatus(summary({ errors: [skipped] }))).toBe('partial');
    expect(
      finishedRunStatus(
        summary({ successCount: 0, linkedCount: 0, remapCount: 0, errors: [skipped] }),
      ),
    ).toBe('failure');
    // A note counts no record and loses no object: the run still succeeded.
    expect(finishedRunStatus(summary({ errors: [{ ...skipped, skipped: undefined }] }))).toBe(
      'success',
    );
  });

  it('calls a run that left orders it activates as drafts partial, though every one was created', () => {
    const drafts = {
      objectApiName: 'Order',
      stage: 'insert' as const,
      failedCount: 1,
      attemptedCount: 2,
      samples: [],
    };

    expect(finishedRunStatus(summary({ errors: [{ ...drafts, leftDraft: true }] }))).toBe(
      'partial',
    );
    // Left drafts for want of what the user excluded: their choice, and no mark.
    expect(finishedRunStatus(summary({ errors: [drafts] }))).toBe('success');
  });

  it('calls a run whose second pass left lookups empty partial, though no object counts a failure', () => {
    // Every record went in; two of the lookups owed after the insert did not.
    // The pass reports them under its own entry, in no object's failures, and
    // the run ended a success beside a warning.
    const leftEmpty = {
      objectApiName: '__pass2__',
      stage: 'insert' as const,
      failedCount: 2,
      attemptedCount: 3,
      samples: [],
    };

    expect(finishedRunStatus(summary({ errors: [leftEmpty] }))).toBe('partial');
    // A pass that filled every lookup it owed leaves no entry with a failure.
    expect(finishedRunStatus(summary({ errors: [{ ...leftEmpty, failedCount: 0 }] }))).toBe(
      'success',
    );
  });
});

describe('forgeRunResult', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-23T10:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('records what the run created, what it linked and where each record went', () => {
    const startedAt = Date.parse('2026-09-23T09:59:30.000Z');

    expect(forgeRunResult(summary(), GRAPH, { startedAt, status: 'success' })).toEqual({
      forgeId: `forge-${Date.parse('2026-09-23T10:00:00.000Z')}`,
      status: 'success',
      graph: GRAPH,
      duration: 30_000,
      timestamp: '2026-09-23T10:00:00.000Z',
      idRemapCount: 3,
      idRemapTable: summary().remapTable,
      idRemapExisting: ['001000000000002SRC'],
      createdCount: 2,
      linkedExistingCount: 1,
      existingRecords: [{ objectApiName: 'Account', linked: 1, unidentified: 0 }],
      idRemapByObject: summary().remapByObject,
      idRemapCreated: summary().createdByObject,
      readByObject: summary().readByObject,
      failedReads: [],
      errors: [],
      truncatedObjects: [],
    });
  });

  it('names the objects whose read failed, which what it read leaves out', () => {
    // A record-scoped clone whose read of Opportunity failed: it read the
    // account and the contact, and never learned how many opportunities its
    // scope held, so the records it read are not the whole clone.
    const result = forgeRunResult(summary({ failedReads: ['Opportunity'] }), GRAPH, {
      startedAt: Date.now(),
      status: 'partial',
    });

    expect(result.failedReads).toEqual(['Opportunity']);
    expect(result.readByObject?.map((r) => r.objectApiName)).toEqual(['Account', 'Contact']);
  });

  it('keeps the parents it brought along from outside the run, by object', () => {
    const orphanParentsCopied = [{ objectApiName: 'Contact', rows: 1 }];
    const kept = (more: Partial<ExecutionSummary>) =>
      forgeRunResult(summary(more), GRAPH, { startedAt: 0, status: 'success' });

    expect(kept({ orphanParentsCopied }).orphanParentsCopied).toEqual(orphanParentsCopied);
    expect(kept({})).not.toHaveProperty('orphanParentsCopied');
  });

  it('says per object what the run read, which the counts of the graph it ran do not', () => {
    // The graph's counts are discovery's, of whole tables: the clone of one
    // opportunity was measured against every row of each table it touched.
    const tables: ForgeGraph = { ...GRAPH, totalRecords: 48_000 };

    const result = forgeRunResult(summary(), tables, { startedAt: Date.now(), status: 'success' });

    expect(result.readByObject).toEqual([
      { objectApiName: 'Account', read: 2 },
      { objectApiName: 'Contact', read: 1 },
    ]);
    expect(result.graph.totalRecords).toBe(48_000);
  });

  it('says how many records an upsert wrote over only for a run that did', () => {
    const run = { startedAt: Date.now(), status: 'success' as const };

    expect(forgeRunResult(summary(), GRAPH, run)).not.toHaveProperty('updatedCount');
    expect(forgeRunResult(summary({ updatedCount: 4 }), GRAPH, run).updatedCount).toBe(4);
  });

  it('says how many calls the run made where it counted them, and nothing where it did not', () => {
    const run = { startedAt: Date.now(), status: 'success' as const };

    expect(forgeRunResult(summary({ apiCalls: 64 }), GRAPH, run).apiCalls).toBe(64);
    expect(forgeRunResult(summary(), GRAPH, run)).not.toHaveProperty('apiCalls');
  });

  it('keeps the picklist values the run replaced or left out, for the results and the history', () => {
    const run = { startedAt: Date.now(), status: 'success' as const };
    const picklistValuesChanged = [
      {
        objectApiName: 'Order__c',
        field: 'Status__c',
        reason: 'record-type' as const,
        values: ['Old'],
        rows: 2,
        recordType: 'Retail',
        replacedBy: 'New',
        replacement: 'default' as const,
      },
    ];

    expect(
      forgeRunResult(summary({ picklistValuesChanged }), GRAPH, run).picklistValuesChanged,
    ).toEqual(picklistValuesChanged);
    expect(forgeRunResult(summary(), GRAPH, run)).not.toHaveProperty('picklistValuesChanged');
  });

  it('keeps the encrypted fields the run left out, read masked, for the results and the history', () => {
    const run = { startedAt: Date.now(), status: 'success' as const };
    const encryptedFieldsLeftOut = [{ objectApiName: 'Contact', fields: ['SSN__c'] }];

    expect(
      forgeRunResult(summary({ encryptedFieldsLeftOut }), GRAPH, run).encryptedFieldsLeftOut,
    ).toEqual(encryptedFieldsLeftOut);
    expect(forgeRunResult(summary(), GRAPH, run)).not.toHaveProperty('encryptedFieldsLeftOut');
  });

  it('keeps the fields the target took none of the values of, and why, for the results and the history', () => {
    const run = { startedAt: Date.now(), status: 'success' as const };
    const fieldsNotWritten = [
      { objectApiName: 'Account', field: 'Region__c', reason: 'hidden' as const, rows: 2 },
    ];

    expect(forgeRunResult(summary({ fieldsNotWritten }), GRAPH, run).fieldsNotWritten).toEqual(
      fieldsNotWritten,
    );
    expect(forgeRunResult(summary(), GRAPH, run)).not.toHaveProperty('fieldsNotWritten');
  });

  it('keeps the rows the run wrote in another currency, for the results and the history', () => {
    const run = { startedAt: Date.now(), status: 'success' as const };
    const currenciesReplaced = [
      {
        objectApiName: 'Opportunity',
        from: 'GBP',
        to: 'USD',
        chosenBy: 'corporate' as const,
        rows: 1,
        fields: ['Amount'],
      },
    ];

    expect(forgeRunResult(summary({ currenciesReplaced }), GRAPH, run).currenciesReplaced).toEqual(
      currenciesReplaced,
    );
    expect(forgeRunResult(summary(), GRAPH, run)).not.toHaveProperty('currenciesReplaced');
    expect(forgeRunResult(summary({ listPricesLeftOut: 2 }), GRAPH, run).listPricesLeftOut).toBe(2);
  });

  it('keeps the record type the target gave the records created without one, predicted and read back, for the results and the history', () => {
    const run = { startedAt: Date.now(), status: 'success' as const };
    const recordTypesGiven = [
      {
        objectApiName: 'Opportunity',
        rows: 23,
        why: { masterInSource: 23 },
        predicted: {
          developerName: 'SFX_Retail',
          label: 'SFX Retail',
          basis: 'onlyOneOpen' as const,
        },
        readBack: {
          read: 23,
          types: [{ developerName: 'SFX_Retail', label: 'SFX Retail', rows: 23 }],
        },
      },
    ];

    expect(forgeRunResult(summary({ recordTypesGiven }), GRAPH, run).recordTypesGiven).toEqual(
      recordTypesGiven,
    );
    expect(forgeRunResult(summary(), GRAPH, run)).not.toHaveProperty('recordTypesGiven');
  });

  it('says which fields the rows a validation rule refused went in without, only for a run that wrote some so', () => {
    const run = { startedAt: Date.now(), status: 'success' as const };
    const writtenWithoutFields = [
      {
        objectApiName: 'Contact',
        rows: 1,
        fields: [
          { field: 'Phone', reason: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Bad phone', rows: 1 },
        ],
      },
    ];

    expect(
      forgeRunResult(summary({ writtenWithoutFields }), GRAPH, run).writtenWithoutFields,
    ).toEqual(writtenWithoutFields);
    expect(forgeRunResult(summary(), GRAPH, run)).not.toHaveProperty('writtenWithoutFields');
  });

  it('says what went again for a record lock, only for a run that met one', () => {
    const sentAgainForALock = [
      {
        objectApiName: 'FeedItem',
        write: 'insert' as const,
        rows: 2006,
        written: 2006,
        stillLocked: 0,
        tries: 2,
      },
    ];
    const run = { startedAt: Date.now(), status: 'success' } as const;

    expect(forgeRunResult(summary({ sentAgainForALock }), GRAPH, run).sentAgainForALock).toEqual(
      sentAgainForALock,
    );
    expect(forgeRunResult(summary(), GRAPH, run)).not.toHaveProperty('sentAgainForALock');
  });

  it('says the Knowledge articles published and left drafts, only for a run that wrote some', () => {
    const articles = [{ objectApiName: 'Knowledge__kav', published: 12, asInSource: 3 }];
    const run = { startedAt: Date.now(), status: 'success' } as const;

    expect(forgeRunResult(summary({ articles }), GRAPH, run).articles).toEqual(articles);
    expect(forgeRunResult(summary(), GRAPH, run)).not.toHaveProperty('articles');
  });

  it('keeps what a run of a sample wrote of its plan, for the results and the history', () => {
    // The page's line per object, "712 written of 712 in the sample", reads it
    // from the result alone: dropped here, a sample's run said nothing of it.
    const run = { startedAt: Date.now(), status: 'success' as const };
    const sample = {
      seed: 1,
      draw: 'uniform' as const,
      share: 0.25,
      sha256: 'a'.repeat(64),
      drawnAt: '2026-09-23T09:58:00.000Z',
      objects: [
        {
          objectApiName: 'Account',
          sourceRows: 8,
          kept: 2,
          roots: 2,
          below: 0,
          asParents: 0,
          written: 2,
          goneSinceTheSample: 0,
          changedSinceTheSample: 0,
        },
      ],
    };

    expect(forgeRunResult(summary({ sample }), GRAPH, run).sample).toEqual(sample);
    expect(forgeRunResult(summary(), GRAPH, run)).not.toHaveProperty('sample');
  });

  it('keeps what a clone from records did of its roots, and what its read sent the source', () => {
    // "37 roots of 37 written" is read from the result alone, by the results,
    // the history and the command line.
    const run = { startedAt: Date.now(), status: 'success' as const };
    const roots = {
      objectApiName: 'Account',
      from: 'query' as const,
      query: { where: "Industry = 'Energy'" },
      cap: 200,
      asked: 37,
      read: 37,
      gone: [],
      written: 37,
      linked: 0,
      failed: [],
      sha256: 'a'.repeat(64),
      readAt: '2026-11-14T10:00:00.000Z',
    };
    const result = forgeRunResult(summary({ roots, reads: { source: 84 } }), GRAPH, run);
    expect(result.roots).toEqual(roots);
    expect(result.reads).toEqual({ source: 84 });
    expect(forgeRunResult(summary(), GRAPH, run)).not.toHaveProperty('roots');
    expect(forgeRunResult(summary(), GRAPH, run)).not.toHaveProperty('reads');
  });

  it('keeps whether the run neutralized the contact points, and how many, for the results and the history', () => {
    const run = { startedAt: Date.now(), status: 'success' as const };
    const contactPoints = {
      neutralized: true,
      fields: [{ objectApiName: 'Contact', field: 'Email', kind: 'email' as const, values: 2 }],
      values: 2,
    };

    expect(forgeRunResult(summary({ contactPoints }), GRAPH, run).contactPoints).toEqual(
      contactPoints,
    );
    expect(forgeRunResult(summary(), GRAPH, run)).not.toHaveProperty('contactPoints');
  });

  it('keeps the fields the run anonymized as it wrote, for the verification of its values', () => {
    const run = { startedAt: Date.now(), status: 'success' as const };
    const anonymizedAsWritten = [{ objectApiName: 'Invoice__c', fields: ['Billing_Email__c'] }];

    expect(
      forgeRunResult(summary({ anonymizedAsWritten }), GRAPH, run).anonymizedAsWritten,
    ).toEqual(anonymizedAsWritten);
    expect(forgeRunResult(summary(), GRAPH, run)).not.toHaveProperty('anonymizedAsWritten');
  });

  it('keeps the short texts the run read, for the verification of its values in the panel', () => {
    // The command line's summary named them; the panel's result did not, and
    // Verify the values refused a run that had read short texts alone.
    const run = { startedAt: Date.now(), status: 'success' as const };
    const shortTexts = [{ objectApiName: 'Case', fields: ['Subject'] }];

    expect(forgeRunResult(summary({ shortTexts }), GRAPH, run).shortTexts).toEqual(shortTexts);
    expect(forgeRunResult(summary(), GRAPH, run)).not.toHaveProperty('shortTexts');
    const namesInTexts = { people: 2, companies: 1 };
    expect(forgeRunResult(summary({ namesInTexts }), GRAPH, run).namesInTexts).toEqual(
      namesInTexts,
    );
    expect(forgeRunResult(summary(), GRAPH, run)).not.toHaveProperty('namesInTexts');
    // And the keys it wrote as read that hold personal data, which the results name.
    const heldInKeys = { Contact: { Legacy_Id__c: 2 } };
    expect(forgeRunResult(summary({ heldInKeys }), GRAPH, run).heldInKeys).toEqual(heldInKeys);
    expect(forgeRunResult(summary(), GRAPH, run)).not.toHaveProperty('heldInKeys');
    // And the texts it cut to the length of their field.
    const textsCut = { Case: { Subject: 3 } };
    expect(forgeRunResult(summary({ textsCut }), GRAPH, run).textsCut).toEqual(textsCut);
    expect(forgeRunResult(summary(), GRAPH, run)).not.toHaveProperty('textsCut');
  });

  it('keeps whose the records went in as, for the results and the history', () => {
    const run = { startedAt: Date.now(), status: 'success' as const };
    const owners = {
      choice: 'same' as const,
      kept: 3,
      byUsername: 1,
      toRunningUser: 1,
      reasons: { notInTarget: 0, inactive: 0, queueMissing: 1 },
    };

    expect(forgeRunResult(summary({ owners }), GRAPH, run).owners).toEqual(owners);
    expect(forgeRunResult(summary(), GRAPH, run)).not.toHaveProperty('owners');
  });

  it('says which linked records go with a record the run created, only for a run that linked some', () => {
    // Read as kept, a removal's confirmation said they stayed in the org.
    const run = { startedAt: Date.now(), status: 'success' as const };
    const withTheirRecord = summary({
      existingSourceIds: ['001000000000002SRC', '003000000000002SRC'],
      withTheirRecordSourceIds: ['003000000000002SRC'],
    });

    expect(forgeRunResult(withTheirRecord, GRAPH, run).idRemapWithTheirRecord).toEqual([
      '003000000000002SRC',
    ]);
    expect(forgeRunResult(summary(), GRAPH, run)).not.toHaveProperty('idRemapWithTheirRecord');
  });

  it('counts the linked records that go with a record the run created, of a run whose ids are in its journal', () => {
    const run = { startedAt: Date.now(), status: 'success' as const };
    const inJournal = summary({ remapInJournal: true, linkedCount: 3, withTheirRecordCount: 2 });

    expect(forgeRunResult(inJournal, GRAPH, run)).toMatchObject({
      remapInJournal: true,
      withTheirRecordCount: 2,
    });
    expect(forgeRunResult(summary(), GRAPH, run)).not.toHaveProperty('withTheirRecordCount');
  });

  it('counts the linked records that go with a record the run created itself, of a run whose ids are in its journal', () => {
    const run = { startedAt: Date.now(), status: 'success' as const };
    const inJournal = summary({ remapInJournal: true, linkedCount: 13, linkedToCreatedCount: 10 });

    expect(forgeRunResult(inJournal, GRAPH, run)).toMatchObject({
      linkedExistingCount: 13,
      linkedToCreatedCount: 10,
    });
    expect(forgeRunResult(summary(), GRAPH, run)).not.toHaveProperty('linkedToCreatedCount');
  });

  it('counts the linked records the platform wrote with one the run created, for the results to say them apart', () => {
    const run = { startedAt: Date.now(), status: 'success' as const };
    const written = summary({
      linkedCount: 9,
      writtenByThePlatform: [
        { objectApiName: 'AccountContactRelation', rows: 3 },
        { objectApiName: 'EventRelation', rows: 2 },
      ],
    });

    expect(forgeRunResult(written, GRAPH, run)).toMatchObject({
      linkedExistingCount: 9,
      writtenByThePlatformCount: 5,
    });
    expect(forgeRunResult(summary(), GRAPH, run)).not.toHaveProperty('writtenByThePlatformCount');
  });

  it('says a simulation is one, with what it would have created and the gaps it found', () => {
    const gaps = [
      {
        id: 'currency_inactive|Opportunity|CurrencyIsoCode||USD',
        kind: 'currency_inactive' as const,
        severity: 'blocking' as const,
        source: 'simulation' as const,
        objectApiName: 'Opportunity',
        field: 'CurrencyIsoCode',
        value: 'USD',
        rows: 2,
        decisions: ['map_value' as const],
      },
    ];
    const result = forgeRunResult(
      summary({ successCount: 0, wouldInsertCount: 5, dryRun: true, gaps }),
      GRAPH,
      { startedAt: Date.now(), status: 'success' },
    );

    expect(result).toMatchObject({ dryRun: true, wouldInsertCount: 5, createdCount: 0, gaps });
    expect(
      forgeRunResult(summary(), GRAPH, { startedAt: Date.now(), status: 'success' }),
    ).not.toHaveProperty('dryRun');
  });

  it('keeps the decisions the run applied and the rows a call may have written, only when there are some', () => {
    const decisionsApplied = [
      {
        kind: 'set_default' as const,
        objectApiName: 'Case',
        field: 'Region__c',
        to: 'North',
        rows: 2,
      },
    ];
    const mayHaveBeenWritten = [{ objectApiName: 'Case', sourceIds: ['500000000000001AAA'] }];
    const run = { startedAt: Date.now(), status: 'partial' as const };

    expect(
      forgeRunResult(summary({ decisionsApplied, mayHaveBeenWritten }), GRAPH, run),
    ).toMatchObject({
      decisionsApplied,
      mayHaveBeenWritten,
    });
    const plain = forgeRunResult(summary(), GRAPH, run);
    expect(plain).not.toHaveProperty('decisionsApplied');
    expect(plain).not.toHaveProperty('mayHaveBeenWritten');
  });

  it('keeps what a run that stopped part way created, under the status it is given', () => {
    const stopped = forgeRunResult(summary({ failedCount: 5 }), GRAPH, {
      startedAt: Date.now(),
      status: 'failure',
    });

    expect(stopped.status).toBe('failure');
    expect(stopped.idRemapCreated).toEqual(summary().createdByObject);
  });
});

describe('valuesToVerify', () => {
  it('names apart the fields the target did not show as the run wrote, which no copy holds', () => {
    const asWritten = [
      { objectApiName: 'Contact', fields: ['Email'], notInTarget: ['Birthdate'] },
      { objectApiName: 'Account', fields: ['Name'] },
    ];
    expect(
      valuesToVerify({ Contact: ['Email', 'Birthdate'], Account: ['Name'] }, undefined, asWritten),
    ).toEqual({
      anonymized: { Contact: ['Email', 'Birthdate'], Account: ['Name'] },
      notInTarget: { Contact: ['Birthdate'] },
    });
  });

  it('gives the fields a run anonymized and the short texts it read per object, an object with none left out', () => {
    expect(
      valuesToVerify({ Contact: ['FirstName'] }, [
        { objectApiName: 'Case', fields: ['Subject', 'Reason__c'] },
        { objectApiName: 'Asset', fields: [] },
      ]),
    ).toEqual({
      anonymized: { Contact: ['FirstName'] },
      shortTexts: { Case: ['Subject', 'Reason__c'] },
    });
  });

  it('compares a run that read short texts alone, and one recorded before it kept them by its fields', () => {
    expect(valuesToVerify({}, [{ objectApiName: 'Case', fields: ['Subject'] }])).toEqual({
      anonymized: {},
      shortTexts: { Case: ['Subject'] },
    });
    expect(valuesToVerify({ Contact: ['Email'] }, undefined)).toEqual({
      anonymized: { Contact: ['Email'] },
    });
  });

  it('gives nothing to compare of a run that names neither', () => {
    expect(
      valuesToVerify({ Contact: [] }, [{ objectApiName: 'Case', fields: [] }]),
    ).toBeUndefined();
    expect(valuesToVerify({}, undefined)).toBeUndefined();
  });
});
