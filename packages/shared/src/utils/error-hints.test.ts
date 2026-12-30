import { describe, it, expect } from 'vitest';
import {
  FORGE_GUIDE_URL,
  bannerHintOf,
  cataloguedErrorCodes,
  guideAnchorOf,
  helpSearchUrlOf,
  isForgeRefusal,
  isCataloguedErrorCode,
  panelWordingOf,
  activatedRecordHints,
  translateError,
} from './error-hints.js';

/** What Forge makes of a message. */
const forge = (raw: string, code?: string) => translateError(raw, { code, module: 'forge' });

/**
 * A trigger whose update met a lock, as the platform refuses the row it ran
 * for: over REST, from a Bulk API job, and over several lines, as a delete's
 * trigger words it.
 */
const NESTED_LOCKS: readonly string[] = [
  'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: ParentRollup: execution of AfterInsert caused by: ' +
    'System.DmlException: Update failed. First exception on row 0 with id 001000000000009AAA; ' +
    'first error: UNABLE_TO_LOCK_ROW, unable to obtain exclusive access to this record: []',
  'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY:ParentRollup: execution of AfterInsert caused by: ' +
    'System.DmlException: Update failed. First exception on row 0 with id 001000000000009AAA; ' +
    'first error: UNABLE_TO_LOCK_ROW, unable to obtain exclusive access to this record: []:--',
  'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: LogGuard: execution of AfterDelete\n\ncaused by: ' +
    'System.DmlException: Update failed. First exception on row 0 with id a01000000000009AAA; ' +
    'first error: UNABLE_TO_LOCK_ROW, unable to obtain exclusive access to this record: []\n\n' +
    'Trigger.LogGuard: line 6, column 1',
];

/**
 * The ten codes a clone met with nothing said under them but "look up this
 * error code": one message each, as the target words it, with the hint it
 * gets and how much it costs the clone.
 */
const TEN_CODES: ReadonlyArray<{
  raw: string;
  code: string;
  hint: string;
  severity: 'info' | 'warning' | 'error';
}> = [
  {
    raw: 'FIELD_FILTER_VALIDATION_EXCEPTION: Value does not exist or does not match filter criteria. [AccountId]',
    code: 'FIELD_FILTER_VALIDATION_EXCEPTION',
    hint: 'lookupFilter',
    severity: 'warning',
  },
  {
    raw: 'DUPLICATES_DETECTED: Use one of these records?',
    code: 'DUPLICATES_DETECTED',
    hint: 'duplicateRule',
    severity: 'warning',
  },
  {
    raw: 'INACTIVE_OWNER_OR_USER: operation performed with inactive user [005000000000001AAA] as owner of [case]',
    code: 'INACTIVE_OWNER_OR_USER',
    hint: 'inactiveUser',
    severity: 'error',
  },
  {
    raw: 'ENTITY_IS_DELETED: entity is deleted [ParentId]',
    code: 'ENTITY_IS_DELETED',
    hint: 'entityDeleted',
    severity: 'warning',
  },
  {
    raw: 'UNABLE_TO_LOCK_ROW: unable to obtain exclusive access to this record or 200 records',
    code: 'UNABLE_TO_LOCK_ROW',
    hint: 'rowLocked',
    severity: 'warning',
  },
  {
    raw: 'REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.',
    code: 'REQUEST_LIMIT_EXCEEDED',
    hint: 'requestLimit',
    severity: 'error',
  },
  {
    raw: 'INSUFFICIENT_ACCESS_ON_CROSS_REFERENCE_ENTITY: insufficient access rights on cross-reference id: 001000000000001AAA',
    code: 'INSUFFICIENT_ACCESS_ON_CROSS_REFERENCE_ENTITY',
    hint: 'crossReferenceAccess',
    severity: 'error',
  },
  {
    raw: 'NUMBER_OUTSIDE_VALID_RANGE: Discount: value outside of valid range on numeric field: 123456 [Discount__c]',
    code: 'NUMBER_OUTSIDE_VALID_RANGE',
    hint: 'numberOutOfRange',
    severity: 'warning',
  },
  {
    raw: 'MALFORMED_ID: Region: id value of incorrect type: North [Region__c]',
    code: 'MALFORMED_ID',
    hint: 'malformedId',
    severity: 'error',
  },
  {
    raw:
      'CANNOT_EXECUTE_FLOW_TRIGGER: We can’t save this record because the “Case Created” process failed. ' +
      'Give your Salesforce admin these details. An error occurred when executing a flow interview.',
    code: 'CANNOT_EXECUTE_FLOW_TRIGGER',
    hint: 'flowFailed',
    severity: 'error',
  },
];

/**
 * SandForge's own refusals of a Forge run before it wrote anything, as the
 * extension sends them: the message it words, and the code beside it.
 */
const REFUSALS: ReadonlyArray<{
  message: string;
  code: string;
  hint: string;
  severity: 'info' | 'warning' | 'error';
}> = [
  {
    message: 'Operation blocked by Production Guard: insert is not allowed on production org',
    code: 'GUARD_BLOCKED',
    hint: 'guardBlocked',
    severity: 'error',
  },
  {
    message: 'Operation cancelled by user (confirmation declined).',
    code: 'GUARD_DECLINED',
    hint: 'guardDeclined',
    severity: 'info',
  },
  {
    message: 'Production Guard is not initialized — infrastructure services missing',
    code: 'NOT_INITIALIZED',
    hint: 'notInitialized',
    severity: 'error',
  },
  {
    message:
      'Another Forge run is still under way in this window: start this one once it has ended. A run asked to stop ends once the step under way is done.',
    code: 'FORGE_RUNNING',
    hint: 'forgeRunning',
    severity: 'warning',
  },
  {
    message:
      'The same run was sent again while it was still under way, or within a minute of writing its records. It was refused so that they are not written twice: this one wrote nothing.',
    code: 'DUPLICATE',
    hint: 'duplicateRun',
    severity: 'warning',
  },
  {
    message:
      'The records the run to retry created were deleted on 2026-10-02T08:00:00.000Z: there is nothing to retry against. Run the clone again from Review.',
    code: 'RETRY_UNAVAILABLE',
    hint: 'retryUnavailable',
    severity: 'warning',
  },
  {
    message:
      'This run anonymizes its records, and the content of a file cannot be anonymized: files are copied only once you accept that they are copied as they are. Nothing was read or written.',
    code: 'FILES_NOT_ACCEPTED',
    hint: 'filesNotAccepted',
    severity: 'warning',
  },
  {
    message:
      'Owners given to users the target holds inactive: Former Admin (005000000000003), given the records of 005000000000001AAA. Nothing was read or written.',
    code: 'OWNER_MAP_INACTIVE',
    hint: 'ownerMapInactive',
    severity: 'warning',
  },
  {
    message:
      'Owners given to users the target does not hold: 005000000000004AAA, given the records of 005000000000001AAA. Nothing was read or written.',
    code: 'OWNER_MAP_UNKNOWN',
    hint: 'ownerMapUnknown',
    severity: 'warning',
  },
  {
    message:
      'A clone of the whole org is not started by Clone directly: Review lists what it leaves out and the personal fields it copies as they are. Open Review and execute it from there. Nothing was read or written.',
    code: 'WHOLE_ORG_DIRECT',
    hint: 'wholeOrgDirect',
    severity: 'warning',
  },
  {
    message:
      'A clone of the whole org is not rehearsed: a rehearsal holds every row it prepares. Simulate it, which stops at its gate, and its confirmation lists what it writes. Nothing was read or sent.',
    code: 'WHOLE_ORG_REHEARSAL',
    hint: 'wholeOrgRehearsal',
    severity: 'warning',
  },
  {
    message:
      'This graph is the one the history keeps of a clone of the whole org, without the relations between its objects, and cannot be run as it is. Discover the org again from the Forge panel. Nothing was read or written.',
    code: 'GRAPH_WITHOUT_EDGES',
    hint: 'graphWithoutEdges',
    severity: 'warning',
  },
  {
    message: 'Forge execution was aborted before it started. Nothing was written.',
    code: 'ABORTED_BEFORE_START',
    hint: 'abortedBeforeStart',
    severity: 'info',
  },
  {
    message:
      'The journal of this run does not say how it was set up: run its failures again from its line in Forge → History.',
    code: 'RESUME_UNAVAILABLE',
    hint: 'resumeUnavailable',
    severity: 'warning',
  },
  {
    message:
      'DEV is no longer the org this run wrote to — refreshed or replaced since: what the run wrote is not there.',
    code: 'RESUME_TARGET_CHANGED',
    hint: 'resumeTargetChanged',
    severity: 'warning',
  },
  {
    message:
      'The clone on this page is set up otherwise than the run to resume: its objects, filters or decisions changed since.',
    code: 'RESUME_PAGE_CHANGED',
    hint: 'resumePageChanged',
    severity: 'warning',
  },
  {
    message: 'sandforge.forge.maxRecordsPerObject changed since this run stopped.',
    code: 'RESUME_CHANGED',
    hint: 'resumeChanged',
    severity: 'warning',
  },
  {
    message: 'The run to retry was gone on with since, by the run of 2026-10-02T08:00:00.000Z.',
    code: 'RETRIED_SINCE',
    hint: 'runWentOnSince',
    severity: 'info',
  },
  {
    message:
      'The run of 2026-10-02T08:00:00.000Z went on from the run to retry, and records of this clone were deleted or rewound since.',
    code: 'RETRIED_SINCE_DELETED',
    hint: 'retriedSinceDeleted',
    severity: 'warning',
  },
  {
    message: 'The run to retry wrote to another org than this one.',
    code: 'RETRY_OTHER_ORG',
    hint: 'retryOtherOrg',
    severity: 'warning',
  },
  {
    message: 'Nothing to clone: no object of the source holds records the target can take.',
    code: 'NOTHING_HELD_TO_CLONE',
    hint: 'nothingHeldToClone',
    severity: 'warning',
  },
  {
    message: 'This run is no longer in the Forge history.',
    code: 'RUN_NOT_IN_HISTORY',
    hint: 'runNotInHistory',
    severity: 'warning',
  },
  {
    message:
      'The records of this run are being deleted already: its result shows under the run once it ends.',
    code: 'REMOVAL_RUNNING',
    hint: 'removalRunning',
    severity: 'info',
  },
  {
    message: 'The records of this run are being verified already.',
    code: 'VERIFY_RUNNING',
    hint: 'verifyRunning',
    severity: 'info',
  },
  {
    message:
      "The ids of this run's records were kept in its journal, which is gone: they can no longer be deleted, verified, retried against or exported from here.",
    code: 'JOURNAL_GONE',
    hint: 'journalGone',
    severity: 'warning',
  },
  {
    message:
      'DEV could not be read for the insert calls this run had under way when it stopped (socket hang up): removed without them, the records those calls wrote would stay behind. Nothing was deleted.',
    code: 'IN_FLIGHT_UNREAD',
    hint: 'inFlightUnread',
    severity: 'warning',
  },
  {
    message:
      'Bulk API job 750000000000001AAA is still writing 600 Contact row(s): run the removal again once it has ended, which deletes what it wrote. Nothing was deleted.',
    code: 'JOB_UNDERWAY',
    hint: 'jobUnderway',
    severity: 'warning',
  },
  {
    message:
      '10 Contact row(s) went in a call sent at 2026-01-05T14:00:00.000Z, which DEV may still be running: run the removal again from 2026-01-05T14:10:00.000Z, in about 7 minute(s), which deletes what it wrote. Nothing was deleted.',
    code: 'CALL_UNDERWAY',
    hint: 'callUnderway',
    severity: 'warning',
  },
  {
    message:
      'A clone of the whole org keeps its journal on disk, in /storage/forge-runs, which could not be opened (ENOSPC: no space left on device). Nothing was written.',
    code: 'JOURNAL_UNAVAILABLE',
    hint: 'journalUnavailable',
    severity: 'error',
  },
  {
    message:
      'DEV could not be read for the insert calls the run had under way when it stopped (socket hang up). Nothing was written.',
    code: 'RESUME_TARGET_UNREAD',
    hint: 'resumeTargetUnread',
    severity: 'warning',
  },
  {
    message: 'The org this run wrote to is no longer registered.',
    code: 'ORG_NOT_FOUND',
    hint: 'runOrgUnregistered',
    severity: 'warning',
  },
];

describe('what a retry or a resume was refused for', () => {
  it('leaves the wait for a call or a run to its own message, which says the hour or the run', () => {
    // A retry asked too soon was told that what the run wrote was not known,
    // and to clone again: the clone wrote it a second time.
    const said = '6 Contact row(s) went in a call: retry the run from 10:28:23.';
    for (const code of ['RETRY_TOO_SOON', 'RUN_WRITING']) {
      expect(forge(said, code)).toBeNull();
      expect(isForgeRefusal(code)).toBe(true);
    }
  });

  it('says one that lifts the same way in the same words, a retry or a resume', () => {
    const hintOf = (code: string) => forge('Nothing was written.', code)?.actionKey;
    expect(hintOf('RESUME_REMOVED')).toBe(hintOf('RETRY_UNAVAILABLE'));
    expect(hintOf('RESUME_ENDED')).toBe(hintOf('RETRIED_SINCE'));
    expect(hintOf('RESUME_TARGET_CHANGED')).toBe(hintOf('RETRY_TARGET_CHANGED'));
    expect(hintOf('RESUME_SOURCE_CHANGED')).toBe(hintOf('RETRY_SOURCE_CHANGED'));
  });

  it('sends one stopped at the guard back to the run it goes on from, and a first run to Review', () => {
    for (const code of ['GUARD_BLOCKED', 'GUARD_DECLINED', 'ABORTED_BEFORE_START']) {
      const first = translateError('x', { code, module: 'forge' });
      const goingOn = translateError('x', { code, module: 'forge', goingOn: true });
      expect(first?.actionKey).toMatch(/\.action$/);
      expect(goingOn?.actionKey).toMatch(/\.goingOnAction$/);
      expect(goingOn?.explanationKey).toBe(first?.explanationKey);
    }
    // Its next step is the same either way.
    expect(
      translateError('x', { code: 'FORGE_RUNNING', module: 'forge', goingOn: true })?.actionKey,
    ).toBe('errors.forgeRunning.action');
  });

  it('says of a verification it can no longer make nothing of taking the records back', () => {
    for (const code of ['VERIFY_JOURNAL_GONE', 'VERIFY_NOT_RECORDED', 'VERIFY_NOT_IN_HISTORY']) {
      expect(forge('x', code)?.actionKey).toBe('errors.verifyImpossible.action');
    }
  });

  it('knows a refusal from a run that wrote before it stopped', () => {
    expect(isForgeRefusal('RETRY_UNAVAILABLE')).toBe(true);
    for (const code of ['RUN_FILE_UNWRITTEN', 'EXECUTE_ERROR', undefined, null]) {
      expect(isForgeRefusal(code)).toBe(false);
    }
  });
});

/** The session an org's request went with, refused: the platform's words, its code in front. */
const SESSION_REFUSED = 'INVALID_SESSION_ID: Session expired or invalid';

describe('translateError in Forge', () => {
  it('returns null on empty input', () => {
    expect(forge('')).toBeNull();
    expect(forge('   ')).toBeNull();
  });

  it('translates DUPLICATE_VALUE to Forge’s own keys (warning severity)', () => {
    const result = forge('DUPLICATE_VALUE: duplicate value found: ExternalId__c');
    expect(result?.code).toBe('DUPLICATE_VALUE');
    expect(result?.severity).toBe('warning');
    expect(result?.explanationKey).toBe('errors.duplicateValue.forge.explanation');
    expect(result?.actionKey).toBe('errors.duplicateValue.forge.action');
  });

  it('translates INVALID_CROSS_REFERENCE_KEY as info', () => {
    const result = forge('INVALID_CROSS_REFERENCE_KEY: Owner ID: cannot be blank');
    expect(result?.code).toBe('INVALID_CROSS_REFERENCE_KEY');
    expect(result?.severity).toBe('info');
    expect(result?.explanationKey).toBe('errors.invalidCrossReferenceKey.forge.explanation');
  });

  it('explains REQUIRED_FIELD_MISSING without saying the org’s line again', () => {
    // The line is shown right above the hint; Forge's wording interpolated it
    // and the reader read the same fields twice.
    const result = forge('REQUIRED_FIELD_MISSING: Required fields are missing: [NameInsuredId]');
    expect(result?.code).toBe('REQUIRED_FIELD_MISSING');
    expect(result?.severity).toBe('error');
    expect(result?.explanationKey).toBe('errors.requiredFieldMissing.forge.explanation');
    expect(result?.vars).toBeUndefined();
  });

  it('still reads the code of a refusal followed by the fields it named', () => {
    const result = forge(
      'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: Gold [Rating__c]',
    );
    expect(result?.code).toBe('INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST');
    expect(result?.explanationKey).toBe('errors.invalidPicklist.forge.explanation');
  });

  it('explains FIELD_INTEGRITY_EXCEPTION and STRING_TOO_LONG without saying the org’s line again', () => {
    const integrity = forge(
      'FIELD_INTEGRITY_EXCEPTION: Every asset needs an account, a contact, or both.: Account ID, Contact ID',
    );
    expect(integrity?.code).toBe('FIELD_INTEGRITY_EXCEPTION');
    expect(integrity?.severity).toBe('error');
    expect(integrity?.vars).toBeUndefined();
    const tooLong = forge('STRING_TOO_LONG: Name: data value too large: Acme (max length=5)');
    expect(tooLong?.explanationKey).toBe('errors.stringTooLong.forge.explanation');
    expect(tooLong?.vars).toBeUndefined();
  });

  it('translates an object that takes no insert as info', () => {
    const result = forge(
      'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: entity type cannot be inserted: Case History',
    );
    expect(result?.code).toBe('CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY');
    expect(result?.severity).toBe('info');
    expect(result?.explanationKey).toBe('errors.cannotInsertEntity.forge.explanation');
  });

  it("explains the same code from the target's automation as that automation failing", () => {
    const result = forge(
      'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: CaseTrigger: execution of BeforeInsert caused by: ' +
        'System.NullPointerException: Attempt to de-reference a null object: Trigger.CaseTrigger: line 12, column 1',
    );
    expect(result?.code).toBe('CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY');
    expect(result?.severity).toBe('error');
    expect(result?.explanationKey).toBe('errors.automationRefused.forge.explanation');
    expect(result?.actionKey).toBe('errors.automationRefused.forge.action');
  });

  it("explains a trigger's refusal whose update met a lock as that lock, not as the trigger failing", () => {
    for (const raw of NESTED_LOCKS) {
      expect(forge(raw)).toEqual({
        code: 'UNABLE_TO_LOCK_ROW',
        explanationKey: 'errors.rowLocked.metByTrigger.forge.explanation',
        actionKey: 'errors.rowLocked.forge.action',
        severity: 'warning',
        docUrl: `${FORGE_GUIDE_URL}#${guideAnchorOf('UNABLE_TO_LOCK_ROW')}`,
        docKind: 'guide',
      });
      // The code sent beside the message reaches the same hint.
      expect(forge(raw, 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY')?.explanationKey).toBe(
        'errors.rowLocked.metByTrigger.forge.explanation',
      );
    }
  });

  it("leaves a trigger's refusal whose update met another error to the automation's own hint", () => {
    const result = forge(
      'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: ParentRollup: execution of AfterInsert caused by: ' +
        'System.DmlException: Update failed. First exception on row 0 with id 001000000000009AAA; ' +
        'first error: FIELD_CUSTOM_VALIDATION_EXCEPTION, Region is required: [Region__c]',
    );
    expect(result?.code).toBe('CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY');
    expect(result?.explanationKey).toBe('errors.automationRefused.forge.explanation');
    expect(result?.actionKey).toBe('errors.automationRefused.forge.action');
  });

  /**
   * A limit the target's automation hit, as a trap org answered an insert and
   * a delete of it (one line, under CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY);
   * the longer form over several lines, under DELETE_FAILED; and a Flow's.
   */
  const LIMIT_REFUSALS: ReadonlyArray<readonly [code: string, raw: string]> = [
    [
      'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
      'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: Item_Trigger: System.LimitException: Too many SOQL queries: 101',
    ],
    [
      'DELETE_FAILED',
      'DELETE_FAILED: Item_Trigger: execution of BeforeDelete\n\ncaused by: ' +
        'System.LimitException: Too many SOQL queries: 101\n\nTrigger.Item_Trigger: line 12, column 1',
    ],
    [
      'CANNOT_EXECUTE_FLOW_TRIGGER',
      "CANNOT_EXECUTE_FLOW_TRIGGER: We can't save this record because the “Item Sync” process failed. " +
        'Error: Apex CPU time limit exceeded',
    ],
  ];

  it.each(LIMIT_REFUSALS)(
    "explains a limit the target's automation hit under %s as a call too large for it, not as the record's fault",
    (code, raw) => {
      const result = forge(raw);
      expect(result).toMatchObject({
        code,
        severity: 'error',
        explanationKey: 'errors.governorLimit.forge.explanation',
        actionKey: 'errors.governorLimit.forge.action',
      });
      // The code sent beside the message reaches the same hint.
      expect(forge(raw, code)?.explanationKey).toBe('errors.governorLimit.forge.explanation');
    },
  );

  it('keeps the guide row of the code a limit came under', () => {
    expect(forge(LIMIT_REFUSALS[0][1])?.docUrl).toBe(
      `${FORGE_GUIDE_URL}#${guideAnchorOf('CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY')}`,
    );
  });

  it("leaves a trigger's recursion, which each record runs into on its own, to the automation's own hint", () => {
    for (const raw of [
      'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: CaseTrigger: execution of AfterUpdate caused by: ' +
        'System.LimitException: Maximum trigger depth exceeded',
      'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: CaseTrigger: execution of AfterUpdate caused by: ' +
        'System.LimitException: Maximum stack depth reached: 1001',
    ]) {
      expect(forge(raw)?.explanationKey).toBe('errors.automationRefused.forge.explanation');
    }
  });

  it('leaves a request limit, and a refusal that names no limit, to their own hints', () => {
    expect(forge('REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.')?.explanationKey).toBe(
      'errors.requestLimit.forge.explanation',
    );
    expect(
      forge('DELETE_FAILED: your entity cannot be deleted because it is referenced')
        ?.explanationKey,
    ).toBe('errors.deleteFailed.explanation');
  });

  it('explains a lookup left empty because its record is not in the clone, as a note', () => {
    for (const raw of [
      'Written with the lookup empty: the InsurancePolicy record it points at is not in the clone.',
      'Written with the lookup empty: the record it points at is not in the clone.',
    ]) {
      const result = forge(raw);
      expect(result?.code).toBe('LOOKUP_OUTSIDE_THE_CLONE');
      expect(result?.severity).toBe('info');
      expect(result?.explanationKey).toBe('errors.lookupOutsideClone.explanation');
      expect(result?.actionKey).toBe('errors.lookupOutsideClone.action');
    }
  });

  it('explains an object the target describes but takes no insert of, skipped whole', () => {
    const result = forge('Object is not createable on target org');
    expect(result?.code).toBe('NOT_CREATEABLE_ON_TARGET');
    expect(result?.severity).toBe('warning');
    expect(result?.explanationKey).toBe('errors.notCreateable.explanation');
  });

  it('explains an object the target org does not have, or does not show the user the run writes as', () => {
    const result = forge(
      'Object is not in the target org, or the user the run writes as cannot see it: ' +
        'none of its records can be written there',
    );
    expect(result?.code).toBe('NOT_IN_TARGET_ORG');
    expect(result?.severity).toBe('error');
    expect(result?.explanationKey).toBe('errors.notInTarget.explanation');
  });

  it('translates Cycle FK with field name + source ref', () => {
    const result = forge(
      "Cycle FK 'PrimaryContactId' could not be resolved — referenced parent (source 003ABC123) was not cloned",
    );
    expect(result?.code).toBe('CYCLE_FK_UNRESOLVED');
    expect(result?.severity).toBe('warning');
    expect(result?.vars?.fieldName).toBe('PrimaryContactId');
    expect(result?.vars?.sourceRefId).toBe('003ABC123');
  });

  it('explains a lookup left empty at a record the run says it did not write, its object known or not', () => {
    for (const named of ['Contact', 'record']) {
      const result = forge(
        `Lookup 'WhoId' left empty: the ${named} it points at (source 003ABC123) was not written by this run.`,
      );
      expect(result?.code).toBe('CYCLE_FK_UNRESOLVED');
      expect(result?.explanationKey).toBe('errors.cycleFkUnresolved.explanation');
      expect(result?.vars).toEqual({ fieldName: 'WhoId', sourceRefId: '003ABC123' });
    }
  });

  it('explains an object the run held back over a record type the running user cannot use', () => {
    const result = forge(
      'RECORD_TYPE_UNAVAILABLE: 2 Case records use record type Partner_Case (Partner Case), ' +
        'which the running user cannot use in the target org.',
    );
    expect(result?.code).toBe('RECORD_TYPE_UNAVAILABLE');
    expect(result?.severity).toBe('error');
    expect(result?.explanationKey).toBe('errors.recordTypeHeldBack.forge.explanation');
    expect(result?.actionKey).toBe('errors.recordTypeHeldBack.forge.action');
    // A code of SandForge's own: there is nothing to search Salesforce Help for.
    expect(result?.docUrl).toBeUndefined();
  });

  it('translates out-of-scope messages as info', () => {
    const result = forge('no parent in cache and not the root');
    expect(result?.code).toBe('OUT_OF_SCOPE');
    expect(result?.severity).toBe('info');
  });

  it('returns null when message has no recognizable format', () => {
    expect(forge('not a salesforce error')).toBeNull();
  });

  it.each(TEN_CODES)(
    'says what $code means and what to do about it, as a $severity, with its row in the guide',
    ({ raw, code, hint, severity }) => {
      expect(forge(raw)).toEqual({
        code,
        explanationKey: `errors.${hint}.forge.explanation`,
        actionKey: `errors.${hint}.forge.action`,
        vars: undefined,
        severity,
        docUrl: `${FORGE_GUIDE_URL}#${guideAnchorOf(code)}`,
        docKind: 'guide',
      });
    },
  );

  it('says an expired session is fixed by reconnecting the org, with its row in the guide', () => {
    expect(forge(SESSION_REFUSED)).toEqual({
      code: 'INVALID_SESSION_ID',
      explanationKey: 'errors.sessionExpired.explanation',
      actionKey: 'errors.sessionExpired.action',
      vars: undefined,
      severity: 'error',
      docUrl: `${FORGE_GUIDE_URL}#${guideAnchorOf('INVALID_SESSION_ID')}`,
      docKind: 'guide',
    });
  });

  it.each(REFUSALS)(
    'says what SandForge’s own $code refusal means by its code, whatever its message says',
    ({ message, code, hint, severity }) => {
      expect(forge(message)?.code).not.toBe(code);
      expect(forge(message, code)).toEqual({
        code,
        explanationKey: `errors.${hint}.explanation`,
        actionKey: `errors.${hint}.action`,
        severity,
      });
    },
  );

  /*
   * A run the history dropped was refused under NOT_FOUND, whose Forge
   * wording told the user to check a record's id in the source org; a removal
   * or a verification under way under DUPLICATE, whose wording is of a clone
   * sent twice.
   */
  it('says of a run, never of a record or of a clone sent twice, what refused its removal or its verification', () => {
    expect(
      forge('This run is no longer in the Forge history.', 'RUN_NOT_IN_HISTORY')?.actionKey,
    ).toBe('errors.runNotInHistory.action');
    expect(
      forge(
        'The records of this run are being deleted already: its result shows under the run once it ends.',
        'REMOVAL_RUNNING',
      )?.actionKey,
    ).not.toBe('errors.duplicateRun.action');
  });

  it('says what to do about a run recorded before runs kept what they created, as of a run whose journal is gone', () => {
    expect(
      forge(
        'This run was recorded before Forge kept what a run created: its records cannot be deleted from the history.',
        'NOT_RECORDED',
      ),
    ).toEqual({
      code: 'NOT_RECORDED',
      explanationKey: 'errors.notRecorded.explanation',
      actionKey: 'errors.journalGone.action',
      severity: 'warning',
    });
  });

  // The panel never meets it: the command line alone refuses a resume for
  // the rows a call under way may have left, and says so with its flag.
  it('keeps no wording of a refusal only the command line makes', () => {
    expect(forge('200 row(s) may already be in DEV.', 'RESUME_UNCERTAIN')).toBeNull();
  });

  it('reads the message as before when the code the error carries is not a refusal of its own', () => {
    // A run that failed once it had started is sent as EXECUTE_ERROR: what
    // stopped it is in its message.
    expect(forge(SESSION_REFUSED, 'EXECUTE_ERROR')).toEqual(forge(SESSION_REFUSED));
    expect(forge('not a salesforce error', 'EXECUTE_ERROR')).toBeNull();
  });

  it('leaves the run gate’s codes to the Review notice that says them', () => {
    for (const code of [
      'PRODUCTION_TARGET',
      'AUTOMATION_DECLINED',
      'READ_DECLINED',
      'WRITE_DECLINED',
      'STORAGE_EXCEEDED',
      'CONFIRMATION_UNAVAILABLE',
    ]) {
      expect(forge('Nothing was written.', code)).toBeNull();
    }
  });
});

describe('translateError in every other module', () => {
  it('words a code both Forge and the others meet in the shared wording, which names no clone', () => {
    const raw = 'DUPLICATE_VALUE: duplicate value found: ExternalId__c';
    expect(translateError(raw)).toEqual({
      code: 'DUPLICATE_VALUE',
      explanationKey: 'errors.duplicateValue.explanation',
      actionKey: 'errors.duplicateValue.action',
      severity: 'warning',
      docUrl: helpSearchUrlOf('DUPLICATE_VALUE'),
      docKind: 'search',
    });
  });

  it("words a limit the org's automation hit in the shared wording, for a seed as for the others", () => {
    const raw =
      'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: LeadTrigger: System.LimitException: Too many DML statements: 151';
    for (const module of [undefined, 'seed'] as const) {
      expect(translateError(raw, { module })).toMatchObject({
        code: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
        explanationKey: 'errors.governorLimit.explanation',
        actionKey: 'errors.governorLimit.action',
        severity: 'error',
        docKind: 'search',
      });
    }
  });

  it("words a trigger's refusal whose update met a lock as a lock, for a seed as for the others", () => {
    for (const raw of NESTED_LOCKS) {
      for (const module of [undefined, 'seed'] as const) {
        expect(translateError(raw, { module })).toEqual({
          code: 'UNABLE_TO_LOCK_ROW',
          explanationKey: 'errors.rowLocked.metByTrigger.explanation',
          actionKey: 'errors.rowLocked.action',
          severity: 'warning',
          docUrl: helpSearchUrlOf('UNABLE_TO_LOCK_ROW'),
          docKind: 'search',
        });
      }
    }
    // A banner whose host sent the trigger's code says the same.
    expect(bannerHintOf(NESTED_LOCKS[0], 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY')?.actionKey).toBe(
      'errors.rowLocked.action',
    );
  });

  it("keeps the automation's own hint for every other refusal of a trigger", () => {
    expect(
      translateError(
        'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: CaseTrigger: execution of BeforeInsert caused by: ' +
          'System.NullPointerException: Attempt to de-reference a null object',
      ),
    ).toMatchObject({
      code: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
      explanationKey: 'errors.automationRefused.explanation',
      actionKey: 'errors.automationRefused.action',
      severity: 'error',
    });
  });

  it('reads the code in front of a message that runs over several lines with no full stop on its first', () => {
    expect(
      translateError('DELETE_FAILED: AccountGuard: execution of BeforeDelete\n\ncaused by: refused')
        ?.explanationKey,
    ).toBe('errors.deleteFailed.explanation');
  });

  it('gives a seed what a seed does about it, under the shared explanation', () => {
    const result = translateError('REQUIRED_FIELD_MISSING: Required fields are missing: [Name]', {
      module: 'seed',
    });
    expect(result?.explanationKey).toBe('errors.requiredFieldMissing.explanation');
    expect(result?.actionKey).toBe('errors.requiredFieldMissing.seed.action');
    // The org's line is shown right above the hint: no wording says it again.
    expect(result?.vars).toBeUndefined();
  });

  it.each([
    ['ERROR_HTTP_414', 'ERROR_HTTP_414: URI Too Long'],
    // What a scratch org answered a query of 15 487 characters with.
    ['ERROR_HTTP_431', 'ERROR_HTTP_431: <html><head><title>Request Header Fields Too Large'],
  ])(
    'explains %s, a query the org refused for a URI too long, in Forge as in every other module',
    (code, raw) => {
      // What jsforce makes of the status when the answer is no API error.
      for (const hint of [translateError(raw), forge(raw)]) {
        expect(hint).toMatchObject({
          code,
          explanationKey: 'errors.uriTooLong.explanation',
          actionKey: 'errors.uriTooLong.action',
          severity: 'error',
        });
      }
    },
  );

  it.each([
    [
      'ENTITY_IS_LOCKED: Unable to modify activated Order: cannot delete Order, or add or remove Order Products',
      'errors.activatedOrder',
    ],
    [
      'DELETE_FAILED: unable to modify activated order:  cannot delete order, or add or remove order products',
      'errors.activatedOrder',
    ],
    [
      'FIELD_INTEGRITY_EXCEPTION: unable to modify activated or superseded order',
      'errors.activatedOrder',
    ],
    ['ENTITY_IS_LOCKED: Unable to modify activated Contract', 'errors.activatedContract'],
  ])('tells a record activated from one an approval locks: %s', (raw, keys) => {
    for (const hint of [translateError(raw), forge(raw)]) {
      expect(hint).toMatchObject({
        code: 'ENTITY_IS_LOCKED',
        explanationKey: `${keys}.explanation`,
        actionKey: `${keys}.action`,
        docKind: 'search',
      });
    }
    expect(activatedRecordHints([raw, 'ENTITY_IS_LOCKED: locked for editing', raw])).toEqual([
      translateError(raw),
    ]);
  });

  it('keeps the approval for a lock that names no activated record', () => {
    const raw = 'ENTITY_IS_LOCKED: the entity is locked for editing';
    expect(translateError(raw)?.explanationKey).toBe('errors.entityLocked.explanation');
    expect(activatedRecordHints([raw])).toEqual([]);
  });

  it('falls back to the shared action for a code a seed has no wording of its own for', () => {
    const result = translateError('ENTITY_IS_LOCKED: entity is locked', { module: 'seed' });
    expect(result?.actionKey).toBe('errors.entityLocked.action');
  });

  it('keeps Forge’s refusals to Forge: another module’s panel words the guard itself', () => {
    expect(
      translateError('Operation blocked by Production Guard: delete', { code: 'GUARD_BLOCKED' }),
    ).toBeNull();
  });

  it('links a code it does not know to a search of Salesforce Help, and repeats nothing', () => {
    // The fallback was "{{detail}}": the raw line, said again under itself,
    // and an action telling the reader to look the code up, with no link.
    expect(translateError('SOMETHING_NEW: details about the new error')).toEqual({
      code: 'SOMETHING_NEW',
      severity: 'error',
      docUrl: helpSearchUrlOf('SOMETHING_NEW'),
      docKind: 'search',
    });
    expect(helpSearchUrlOf('SOMETHING_NEW')).toBe(
      'https://help.salesforce.com/s/search-result?language=en_US#q=SOMETHING_NEW',
    );
  });

  it('says nothing of a code that names no reason, which a search cannot answer', () => {
    expect(translateError('UNKNOWN_ERROR: No result returned for the record')).toBeNull();
  });

  it('reads the code the host sent before the message', () => {
    const result = translateError('FLS violation on Account: fields [Rating] are not updateable', {
      code: 'CRUD_FLS_DENIED',
    });
    expect(result?.explanationKey).toBe('errors.permissionDenied.explanation');
    // SandForge's own code: there is nothing of it in Salesforce Help.
    expect(result?.docUrl).toBeUndefined();
  });

  it('reads the message when the code the host sent is one it does not know', () => {
    expect(
      translateError('REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.', { code: 'UNKNOWN' })
        ?.code,
    ).toBe('REQUEST_LIMIT_EXCEEDED');
    expect(translateError('Something broke', { code: 'SFDX_IMPORT_FAILED' })).toBeNull();
  });

  it('finds a code it knows after a sentence of SandForge’s own, as a connection failure says it', () => {
    const result = translateError(
      'Connection failed for "Dev": API_DISABLED_FOR_ORG: API is not enabled for this Organization or Partner',
    );
    expect(result?.code).toBe('API_DISABLED_FOR_ORG');
    expect(result?.explanationKey).toBe('errors.apiDisabledForOrg.explanation');
  });

  it('takes no word in capitals inside a sentence for a code it does not know', () => {
    expect(translateError('Pipeline did not start: SOME_STEP: is not allowed')).toBeNull();
  });

  it('explains the codes the connect flow meets: an edition without the API, a user without API Enabled', () => {
    expect(translateError('API_DISABLED_FOR_ORG: API is not enabled')?.actionKey).toBe(
      'errors.apiDisabledForOrg.action',
    );
    expect(translateError('API_CURRENTLY_DISABLED: API is disabled for this User')?.actionKey).toBe(
      'errors.apiDisabledForUser.action',
    );
  });

  it('explains every code the extension’s table answered, and the ones neither answered', () => {
    for (const code of [
      'DELETE_FAILED',
      'INVALID_EMAIL_ADDRESS',
      'SERVER_UNAVAILABLE',
      'REQUEST_RUNNING_TOO_LONG',
      'ALL_OR_NONE_OPERATION_ROLLED_BACK',
      'INVALID_FIELD',
      'LIMIT_EXCEEDED',
      'CIRCULAR_DEPENDENCY',
      'INVALID_OPERATION',
      'TRANSFER_REQUIRES_READ',
      'ENTITY_IS_LOCKED',
      'API_DISABLED_FOR_ORG',
      'API_CURRENTLY_DISABLED',
      'CANNOT_UPDATE_CONVERTED_LEAD',
      'LICENSE_LIMIT_EXCEEDED',
      'DUPLICATE_USERNAME',
      'ORG_AUTH_EXPIRED',
      'ORG_TEMPORARILY_UNREACHABLE',
      'PROXY_REFUSED',
      'NO_CLI_ORGS',
      'CLI_LOGIN_ENDED',
    ]) {
      expect({ code, known: isCataloguedErrorCode(code) }).toEqual({ code, known: true });
    }
    expect(isCataloguedErrorCode('constructor')).toBe(false);
  });

  it('says of a record changed while its update waited to go again that it was left as it is, and searches no help', () => {
    const hint = translateError(
      'CHANGED_SINCE_SENT: This record was changed in the org before its call could go again',
    );
    expect(hint).toMatchObject({
      code: 'CHANGED_SINCE_SENT',
      severity: 'warning',
      explanationKey: 'errors.changedSinceSent.explanation',
      actionKey: 'errors.changedSinceSent.action',
    });
    expect(JSON.stringify(hint)).not.toContain('help.salesforce.com');
  });

  it('says of a delete not sent, the org silent on who changed the record, that it can go again', () => {
    const hint = translateError('NOT_LOOKED_AT: Not deleted: just before its delete, the org ...');
    expect(hint).toMatchObject({
      code: 'NOT_LOOKED_AT',
      severity: 'warning',
      explanationKey: 'errors.notLookedAt.explanation',
      actionKey: 'errors.notLookedAt.action',
    });
    expect(JSON.stringify(hint)).not.toContain('help.salesforce.com');
  });

  it('says of one whose first answer was lost that it may hold the values of the run', () => {
    expect(translateError('MAY_BE_WRITTEN_THEN_CHANGED: The answer was lost')).toMatchObject({
      code: 'MAY_BE_WRITTEN_THEN_CHANGED',
      severity: 'warning',
      explanationKey: 'errors.mayBeWrittenThenChanged.explanation',
      actionKey: 'errors.mayBeWrittenThenChanged.action',
    });
  });

  /*
   * A read of a large table meets both, and neither was catalogued: the
   * banner showed the platform's English with a search of Salesforce Help.
   */
  it('says what to do about a query the org stopped for its time, or refused for its size', () => {
    expect(translateError('QUERY_TIMEOUT: Your query request was running for too long.')).toEqual({
      code: 'QUERY_TIMEOUT',
      explanationKey: 'errors.queryTimeout.explanation',
      actionKey: 'errors.queryTimeout.action',
      severity: 'error',
      docUrl: helpSearchUrlOf('QUERY_TIMEOUT'),
      docKind: 'search',
    });
    expect(
      translateError('OPERATION_TOO_LARGE: exceeded 100000 distinct ids', { module: 'forge' })
        ?.actionKey,
    ).toBe('errors.operationTooLarge.action');
  });

  it('explains Autopilot’s own reasons for holding a record back', () => {
    for (const code of [
      'PARENT_REFUSED',
      'PARENT_NOT_WRITTEN',
      'PARENT_OUTSIDE_RUN',
      'PARENT_WRITTEN_AFTER',
      'PERSON_ACCOUNT_NOT_WRITTEN',
      'PERSON_CONTACT_NOT_LOOKED_UP',
    ]) {
      const hint = translateError(`${code}: held back`);
      expect(hint?.explanationKey).toMatch(/^errors\.\w+\.explanation$/);
      expect(hint?.docUrl).toBeUndefined();
    }
  });

  it('says the way out of a key a Sync finds no record by, with no search of the Salesforce help', () => {
    for (const [code, name] of [
      ['MATCH_KEY_EMPTY', 'matchKeyEmpty'],
      ['MATCH_KEY_AMBIGUOUS', 'matchKeyAmbiguous'],
      ['MATCH_KEY_REPEATED', 'matchKeyRepeated'],
      ['MATCH_KEY_NOT_FOUND', 'matchKeyNotFound'],
    ]) {
      const hint = translateError(`${code}: its key (Name) finds none. Not written.`);
      expect(hint).toMatchObject({
        code,
        explanationKey: `errors.${name}.explanation`,
        actionKey: `errors.${name}.action`,
        severity: 'warning',
      });
      expect(hint?.docUrl).toBeUndefined();
    }
  });

  it('names another key for an account whose kind leaves its key empty: no value of the source fills it', () => {
    const said = (filter: string) =>
      translateError(
        'MATCH_KEY_EMPTY: Name is empty as the run writes it, so no Account record of the target ' +
          'can be found by its key (Name). Not written. Match Account on an External ID field, or ' +
          `give those accounts a configuration of their own, filtered by IsPersonAccount = ${filter}.`,
      );
    expect(said('true')).toMatchObject({
      code: 'MATCH_KEY_EMPTY',
      actionKey: 'errors.matchKeyEmpty.person.action',
    });
    expect(said('false')).toMatchObject({
      code: 'MATCH_KEY_EMPTY',
      actionKey: 'errors.matchKeyEmpty.business.action',
    });
    expect(said('true')?.docUrl).toBeUndefined();
  });

  it('says of a key that names a parent the target lacks how to have it there, with no search of the Salesforce help', () => {
    const hint = translateError(
      'MATCH_KEY_PARENT_NOT_FOUND: its key (AccountId, LastName) names by AccountId a record of ' +
        'Account the target does not hold. Copy that Account record in the same run, or take ' +
        'AccountId out of the key. Not written.',
    );
    expect(hint).toMatchObject({
      code: 'MATCH_KEY_PARENT_NOT_FOUND',
      explanationKey: 'errors.matchKeyParentNotFound.explanation',
      actionKey: 'errors.matchKeyParentNotFound.action',
      severity: 'warning',
    });
    expect(hint?.docUrl).toBeUndefined();
  });

  it('gives of a lookup at the record’s own object the way out that writes it, not the copy of the one it names', () => {
    const hint = translateError(
      'MATCH_KEY_PARENT_NOT_FOUND: its key (ParentId, Name) names by ParentId a record of Account ' +
        'the target does not hold. Take ParentId out of the key, or match Account on an External ' +
        'ID field. Not written.',
    );
    expect(hint).toMatchObject({
      code: 'MATCH_KEY_PARENT_NOT_FOUND',
      explanationKey: 'errors.matchKeyParentNotFound.explanation',
      actionKey: 'errors.matchKeyParentNotFound.ofItself.action',
      severity: 'warning',
    });
    expect(hint?.docUrl).toBeUndefined();
  });

  it('says a lookup left empty at a record outside what the run read as a warning of its own, with no search of the Salesforce help', () => {
    // Without an entry, the panel showed it as an error and offered to look
    // the code up in the Salesforce help, which has never heard of it.
    const hint = translateError(
      'PARENT_OUTSIDE_RUN: the Account record its AccountId names is not among the Account ' +
        'records this run read, and this record keeps its AccountId empty: the run copied the ' +
        'first 5 Account records by Id; copy more of them per object to take it in.',
    );
    expect(hint).toMatchObject({
      code: 'PARENT_OUTSIDE_RUN',
      explanationKey: 'errors.parentOutsideRun.explanation',
      actionKey: 'errors.parentOutsideRun.action',
      severity: 'warning',
    });
    expect(hint?.docUrl).toBeUndefined();
  });

  it('says a lookup a record went in without, its parent written after or left to the platform, as a warning of its own', () => {
    // Emptied without a word before: given a code, the panel would have
    // offered to look it up in the Salesforce help.
    const writtenAfter = translateError(
      'PARENT_WRITTEN_AFTER: the Contact record its ContactId names had no copy in the target ' +
        'yet when this record went in, and the target lets the user the run writes as set ' +
        'ContactId on a new record only: this record keeps its ContactId empty.',
    );
    const platform = translateError(
      'PARENT_NOT_WRITTEN: the FeedItem record its Post__c names was not written: it is a ' +
        'tracked change, which the platform writes itself, and this record keeps its Post__c empty.',
    );
    expect(writtenAfter).toMatchObject({
      code: 'PARENT_WRITTEN_AFTER',
      explanationKey: 'errors.parentWrittenAfter.explanation',
      actionKey: 'errors.parentWrittenAfter.action',
      severity: 'warning',
    });
    expect(platform).toMatchObject({
      code: 'PARENT_NOT_WRITTEN',
      explanationKey: 'errors.parentNotWritten.platform.explanation',
      actionKey: 'errors.parentNotWritten.platform.action',
      severity: 'warning',
    });
    expect([writtenAfter?.docUrl, platform?.docUrl]).toEqual([undefined, undefined]);
  });

  it('says a record written before the parent it names keeps the lookup empty, not that it was held back', () => {
    // The second pass's words, on a record that is in the target: read as one
    // held back, the hint denied the line above it.
    const refusedParent = translateError(
      'PARENT_REFUSED: the Account record its ParentId names was refused in this run, and this ' +
        'record, written before it, keeps its ParentId empty.',
    );
    const skippedParent = translateError(
      'PARENT_NOT_WRITTEN: the Account record its ParentId names was not written: Account was ' +
        'skipped in this run, and this record, written before it, keeps its ParentId empty.',
    );
    expect(refusedParent).toMatchObject({
      code: 'PARENT_REFUSED',
      explanationKey: 'errors.parentRefused.keptEmpty.explanation',
      actionKey: 'errors.parentRefused.keptEmpty.action',
      severity: 'warning',
    });
    expect(skippedParent).toMatchObject({
      code: 'PARENT_NOT_WRITTEN',
      explanationKey: 'errors.parentNotWritten.keptEmpty.explanation',
      actionKey: 'errors.parentNotWritten.keptEmpty.action',
    });
    expect([refusedParent?.docUrl, skippedParent?.docUrl]).toEqual([undefined, undefined]);
  });

  it('says why the parent of a record held back was not written, as Autopilot said it', () => {
    // The message names the parent's object and why in English; the hint
    // says which of the two in the panel's language, and what to do.
    const skipped = translateError(
      'PARENT_NOT_WRITTEN: the Account record its AccountId names was not written: Account ' +
        'was skipped in this run, and written without it this record would stand without its Account.',
    );
    const failed = translateError(
      "PARENT_NOT_WRITTEN: the Opportunity record its OpportunityId names was not written: the run's " +
        'write of Opportunity failed, and written without it this record would stand without its ' +
        'Opportunity.',
    );
    expect(skipped).toMatchObject({
      code: 'PARENT_NOT_WRITTEN',
      explanationKey: 'errors.parentNotWritten.skipped.explanation',
      actionKey: 'errors.parentNotWritten.skipped.action',
      severity: 'warning',
    });
    expect(failed).toMatchObject({
      code: 'PARENT_NOT_WRITTEN',
      explanationKey: 'errors.parentNotWritten.failed.explanation',
      actionKey: 'errors.parentNotWritten.failed.action',
    });
    expect([skipped?.docUrl, failed?.docUrl]).toEqual([undefined, undefined]);
  });
});

describe('the connection errors a panel words by their code', () => {
  it('words a call a proxy refused by what the proxy answered, its message said in full', () => {
    const PROXY = 'http://proxy.example:8080 (HTTPS_PROXY)';
    const refused = (status: number): string =>
      `PROXY_REFUSED: "UAT" was not reached. The proxy refused the call to host.example (HTTP ${status} Said).`;
    for (const [status, words, action] of [
      [407, 'errors.proxyRefused.signIn', 'errors.proxyRefused.signIn.action'],
      [502, 'errors.proxyRefused.beyond', 'errors.proxyRefused.beyond.action'],
      [403, 'errors.proxyRefused.notAllowed', 'errors.proxyRefused.notAllowed.action'],
    ] as const) {
      const facts = { org: 'UAT', proxy: PROXY, status };
      expect(panelWordingOf('PROXY_REFUSED', facts)).toEqual({
        explanationKey: `${words}.named`,
        actionKey: action,
        vars: facts,
      });
      // A record's line, a log's: the hint says the same thing to do under it.
      expect(translateError(refused(status))).toMatchObject({
        severity: 'error',
        code: 'PROXY_REFUSED',
        actionKey: action,
      });
      expect(bannerHintOf(refused(status), 'PROXY_REFUSED')).toBeNull();
    }
    // Nothing said of the answer: the three things to do, by their status.
    expect(panelWordingOf('PROXY_REFUSED')).toEqual({
      explanationKey: 'errors.proxyRefused.explanation',
      actionKey: 'errors.proxyRefused.action',
    });
  });

  it('names the org, or the proxy, of a connection that failed only where the host said it', () => {
    const facts = { org: 'UAT', why: 'SELF_SIGNED_CERT_IN_CHAIN' };
    expect(panelWordingOf('CERTIFICATE_NOT_TRUSTED', facts)).toEqual({
      explanationKey: 'errors.certificateNotTrusted.named',
      actionKey: 'errors.certificateNotTrusted.action',
      vars: facts,
    });
    expect(panelWordingOf('CERTIFICATE_NOT_TRUSTED')).toEqual({
      explanationKey: 'errors.certificateNotTrusted.explanation',
      actionKey: 'errors.certificateNotTrusted.action',
    });
    // Its proxy's address could not be told from its password: the org alone is known.
    expect(panelWordingOf('PROXY_NOT_REACHED', { org: 'UAT', why: 'ECONNREFUSED' })).toEqual({
      explanationKey: 'errors.proxyNotReached.explanation',
      actionKey: 'errors.proxyNotReached.action',
    });
    expect(panelWordingOf('ORG_UNAVAILABLE', { org: 'UAT', status: 503 })?.explanationKey).toBe(
      'errors.orgUnavailable.named',
    );
  });

  it.each([
    [
      'request to https://x.example/ failed, reason: self signed certificate; if the root CA is installed locally, try running Node.js with --use-system-ca',
      'CERTIFICATE_NOT_TRUSTED',
    ],
    ['certificate has expired', 'CERTIFICATE_EXPIRED'],
    ["Hostname/IP does not match certificate's altnames: Host: x.", 'CERTIFICATE_WRONG_NAME'],
    ['write EPROTO 00:error:SSL routines:wrong version number', 'TLS_FAILED'],
    [
      'UAT could not be reached (getaddrinfo ENOTFOUND). Check the network of this machine, then try again.',
      'ORG_NOT_REACHED',
    ],
    [
      'The connection to UAT was lost before the call was sent: ECONNRESET. Check the network.',
      'ORG_NOT_REACHED',
    ],
    [
      'The proxy HTTPS_PROXY names, http://proxy.example:8080, did not answer (ECONNREFUSED). Check it.',
      'PROXY_NOT_REACHED',
    ],
    [
      'The proxy HTTPS_PROXY names, http://proxy.example:8080, hung up without an answer. Check it.',
      'PROXY_NOT_REACHED',
    ],
    [
      'The proxy HTTPS_PROXY names was not called: the user or the password in its address holds a special character.',
      'PROXY_ADDRESS_UNREADABLE',
    ],
    [
      'x.example refused the call: HTTP 503 Service Unavailable, with a web page in place of data.',
      'ORG_UNAVAILABLE',
    ],
    ['HTTP 404 Not Found, with a web page in place of the data.', 'ORG_ADDRESS_EMPTY'],
    ['HTTP 403 Forbidden, with a web page in place of the data.', 'ORG_ANSWERED_PAGE'],
  ])('explains "%s", which names no code of SandForge’s, as %s', (said, code) => {
    expect(translateError(said)?.code).toBe(code);
  });

  it('does not take what Salesforce answers of a certificate for a connection that failed', () => {
    expect(
      translateError(
        'Certificate Login__c is used by a connected app; its certificate has expired',
      ),
    ).toBeNull();
  });

  it('gives the keys the panel words an expired session, an unreachable org and an empty CLI with', () => {
    expect(panelWordingOf('ORG_AUTH_EXPIRED')).toEqual({
      explanationKey: 'errors.orgAuthExpired.explanation',
      actionKey: 'errors.orgAuthExpired.action',
    });
    // Of two orgs, the one whose session ended is the one to reconnect.
    expect(panelWordingOf('ORG_AUTH_EXPIRED', { org: 'UAT' })).toEqual({
      explanationKey: 'errors.orgAuthExpired.named',
      actionKey: 'errors.orgAuthExpired.action',
      vars: { org: 'UAT' },
    });
    expect(
      panelWordingOf('SCRATCH_ORG_EXPIRED', { org: 'UAT', why: '2026-01-31' })?.explanationKey,
    ).toBe('errors.scratchOrgExpired.named');
    expect(bannerHintOf('The scratch org "UAT" expired on …', 'SCRATCH_ORG_EXPIRED')).toBeNull();
    expect(panelWordingOf('ORG_TEMPORARILY_UNREACHABLE')?.actionKey).toBe(
      'errors.orgTemporarilyUnreachable.action',
    );
    expect(panelWordingOf('NO_CLI_ORGS')?.explanationKey).toBe('errors.noCliOrgs.explanation');
    expect(panelWordingOf('CLI_LOGIN_ENDED')?.actionKey).toBe('errors.cliLoginEnded.action');
    expect(panelWordingOf('DUPLICATE_VALUE')).toBeUndefined();
    expect(panelWordingOf(null)).toBeUndefined();
  });

  it('words a run refused for its emails in place of the host, whose words name the command line’s flag', () => {
    expect(panelWordingOf('EMAILS_NOT_ACCEPTED')).toEqual({
      explanationKey: 'errors.emailsNotAccepted.explanation',
      actionKey: 'errors.emailsNotAccepted.action',
    });
    expect(
      bannerHintOf('Add --accept-emails to sync all the same.', 'EMAILS_NOT_ACCEPTED'),
    ).toBeNull();
  });

  it('keeps the host’s words of a rewind refused for its emails, which name who sends, and hints the way past them', () => {
    expect(panelWordingOf('EMAILS_DELIVERED')).toBeUndefined();
    expect(bannerHintOf('DEV-SB delivers every email.', 'EMAILS_DELIVERED')).toMatchObject({
      code: 'EMAILS_DELIVERED',
      explanationKey: 'errors.emailsDelivered.explanation',
      actionKey: 'errors.emailsDelivered.action',
      severity: 'error',
    });
    // A code of SandForge's own: Salesforce Help knows nothing of it.
    expect(
      bannerHintOf('DEV-SB delivers every email.', 'EMAILS_DELIVERED')?.docUrl,
    ).toBeUndefined();
  });

  it("words a Sync run its write gate refused before its first write in place of the host's English", () => {
    expect(panelWordingOf('SYNC_STORAGE_EXCEEDED')).toEqual({
      explanationKey: 'errors.syncStorageExceeded.explanation',
      actionKey: 'errors.syncStorageExceeded.action',
    });
    expect(panelWordingOf('SYNC_EMAILS_EXCEEDED')?.explanationKey).toBe(
      'errors.syncEmailsExceeded.explanation',
    );
    expect(panelWordingOf('SYNC_WRITE_DECLINED')?.actionKey).toBe(
      'errors.syncWriteDeclined.action',
    );
    expect(panelWordingOf('SYNC_CONFIRMATION_UNAVAILABLE')?.explanationKey).toBe(
      'errors.syncConfirmationUnavailable.explanation',
    );
    expect(panelWordingOf('SYNC_EARLIER_UNREAD')?.explanationKey).toBe(
      'errors.syncEarlierUnread.explanation',
    );
    // Shown under the host's message, which names the run's file.
    expect(panelWordingOf('SYNC_EARLIER_RUN_OPEN')).toBeUndefined();
    expect(bannerHintOf('… holds a call …', 'SYNC_EARLIER_RUN_OPEN')).toMatchObject({
      explanationKey: 'errors.syncEarlierRunOpen.explanation',
      actionKey: 'errors.syncEarlierRunOpen.action',
    });
    expect(translateError('', { code: 'SYNC_EARLIER_RUN_OPEN' })?.docUrl).toBeUndefined();
    // Shown under the host's message too, which names the field and the run.
    expect(panelWordingOf('SYNC_KEY_ANONYMIZED')).toBeUndefined();
    expect(bannerHintOf('… no longer hold …', 'SYNC_KEY_ANONYMIZED')).toMatchObject({
      explanationKey: 'errors.syncKeyAnonymized.explanation',
      actionKey: 'errors.syncKeyAnonymized.action',
    });
    // Of a run that anonymizes, the objects whose classification the source
    // did not give, which the host's message names with the org's answer.
    expect(panelWordingOf('CLASSIFICATION_UNREAD')).toBeUndefined();
    expect(bannerHintOf('… did not say how …', 'CLASSIFICATION_UNREAD')).toMatchObject({
      explanationKey: 'errors.classificationUnread.explanation',
      actionKey: 'errors.classificationUnread.action',
    });
    // A run refused while another of its configuration goes on: the host's
    // message names since when, and stays above the hint.
    expect(panelWordingOf('SYNC_ALREADY_RUNNING')).toBeUndefined();
    expect(bannerHintOf('… has not ended …', 'SYNC_ALREADY_RUNNING')).toMatchObject({
      explanationKey: 'errors.syncAlreadyRunning.explanation',
      actionKey: 'errors.syncAlreadyRunning.action',
    });
    expect(translateError('', { code: 'SYNC_ALREADY_RUNNING' })?.docUrl).toBeUndefined();
    // A Frozen load refused for an earlier load's call, the host's message
    // naming the load and the command: said under it, never in its place.
    expect(panelWordingOf('FROZEN_EARLIER_LOAD_OPEN')).toBeUndefined();
    expect(bannerHintOf('… stopped during a call …', 'FROZEN_EARLIER_LOAD_OPEN')).toMatchObject({
      explanationKey: 'errors.frozenEarlierLoadOpen.explanation',
      actionKey: 'errors.frozenEarlierLoadOpen.action',
    });
    expect(translateError('', { code: 'FROZEN_EARLIER_LOAD_OPEN' })?.docUrl).toBeUndefined();
    // Its own codes: no search of Salesforce Help is linked for them.
    expect(translateError('', { code: 'SYNC_STORAGE_EXCEEDED' })?.docUrl).toBeUndefined();
  });

  it('words a run refused for its checkpoint, and a seed nobody could answer for, in the panel', () => {
    expect(panelWordingOf('CHECKPOINT_REFUSED')?.explanationKey).toBe(
      'errors.checkpointRefused.explanation',
    );
    expect(panelWordingOf('SEED_CONFIRMATION_UNAVAILABLE')?.actionKey).toBe(
      'errors.seedConfirmationUnavailable.action',
    );
    expect(translateError('', { code: 'CHECKPOINT_REFUSED' })?.docUrl).toBeUndefined();
    expect(bannerHintOf('Refused.', 'SEED_CONFIRMATION_UNAVAILABLE')).toBeNull();
  });

  it('says no hint under a banner whose message the panel already worded by that code', () => {
    expect(bannerHintOf('The session with this org has expired.', 'ORG_AUTH_EXPIRED')).toBeNull();
    // Forge shows the host's message as it came: the hint says it there.
    expect(
      translateError('ORG_AUTH_EXPIRED: The session with "Dev" has expired', { module: 'forge' })
        ?.explanationKey,
    ).toBe('errors.orgAuthExpired.explanation');
  });

  it('says the hint of any other code under a banner', () => {
    expect(bannerHintOf('ENTITY_IS_LOCKED: entity is locked', 'UNKNOWN')?.code).toBe(
      'ENTITY_IS_LOCKED',
    );
  });
});

describe('the way from a Forge hint to the Forge guide', () => {
  it('links no guide row for a code the table has none for', () => {
    for (const raw of [
      'SOMETHING_NEW: details about the new error',
      'STRING_TOO_LONG: Name: data value too large',
      "INVALID_CROSS_REFERENCE_KEY: Record Type ID: this ID value isn't valid for the user",
      'Object is not createable on target org',
      "Cycle FK 'ParentId' could not be resolved",
    ]) {
      const result = forge(raw);
      expect(result).not.toBeNull();
      expect({ raw, kind: result?.docKind }).not.toEqual({ raw, kind: 'guide' });
    }
  });

  it('links the guide in no module but Forge, whose guide it is', () => {
    expect(translateError('REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.')?.docKind).toBe(
      'search',
    );
  });

  it('names a row by the code, lower case and hyphenated, never by a heading', () => {
    expect(guideAnchorOf('INSUFFICIENT_ACCESS_ON_CROSS_REFERENCE_ENTITY')).toBe(
      'error-insufficient-access-on-cross-reference-entity',
    );
  });
});

describe('cataloguedErrorCodes', () => {
  it('lists every code the catalogue answers, and only those', () => {
    const codes = cataloguedErrorCodes();
    expect(codes.length).toBeGreaterThanOrEqual(45);
    expect(codes.every(isCataloguedErrorCode)).toBe(true);
    expect(new Set(codes).size).toBe(codes.length);
  });
});
