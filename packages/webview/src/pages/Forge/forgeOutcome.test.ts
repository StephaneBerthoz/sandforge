import { describe, it, expect } from 'vitest';
import type { ForgeExecutionError, ForgeExecutionResult, ForgeGraphNode } from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { formatNumber } from '../../utils/formatters';
import {
  currencyRowsOf,
  forgeOutcomeSentence,
  forgeShortfallsOf,
  failedRecordsOf,
  personalFieldsReplaced,
  shortfallCount,
  userLookupsGivenUpOf,
  type ForgeOutcomeSentenceInput,
} from './forgeOutcome';
import { draftsLeftOf, perhapsDraftsOf } from './forgeResultsExport';

const t = i18n.t.bind(i18n);

/** A run that wrote the eight records it read into QASandbox. */
const COPIED: ForgeOutcomeSentenceInput = {
  simulation: false,
  stopped: false,
  written: 8,
  toWrite: 8,
  failed: 0,
  org: 'QASandbox',
};

/** A report of the run, at its insert stage unless said. */
function report(overrides: Partial<ForgeExecutionError>): ForgeExecutionError {
  return {
    objectApiName: 'Contact',
    stage: 'insert',
    failedCount: 0,
    attemptedCount: 0,
    samples: [],
    ...overrides,
  };
}

describe('forgeOutcomeSentence', () => {
  it('says what a run that wrote all it set out to copied, and where', () => {
    expect(forgeOutcomeSentence(t, COPIED)).toBe('Copied 8 records into QASandbox.');
    expect(forgeOutcomeSentence(t, { ...COPIED, written: 1, toWrite: 1 })).toBe(
      'Copied 1 record into QASandbox.',
    );
  });

  it('says of how many, and how many failed, for a run short of some', () => {
    expect(forgeOutcomeSentence(t, { ...COPIED, written: 6, failed: 2 })).toBe(
      'Copied 6 of 8 records into QASandbox. 2 records failed.',
    );
    expect(forgeOutcomeSentence(t, { ...COPIED, written: 7, failed: 1 })).toBe(
      'Copied 7 of 8 records into QASandbox. 1 record failed.',
    );
  });

  it('says how many of those it wrote stayed drafts, none of them failed', () => {
    expect(forgeOutcomeSentence(t, { ...COPIED, drafts: 3 })).toBe(
      'Copied 8 records into QASandbox. 3 records stayed drafts.',
    );
    expect(forgeOutcomeSentence(t, { ...COPIED, written: 7, failed: 1, drafts: 1 })).toBe(
      'Copied 7 of 8 records into QASandbox. 1 record failed. 1 record stayed a draft.',
    );
  });

  it('says nothing was written by a run that wrote nothing, with the records that failed', () => {
    expect(forgeOutcomeSentence(t, { ...COPIED, written: 0, failed: 8 })).toBe(
      'Nothing was written to QASandbox. 8 records failed.',
    );
  });

  it('says how many records a run that wrote nothing found already there', () => {
    expect(forgeOutcomeSentence(t, { ...COPIED, written: 0, toWrite: 0, linked: 4 })).toBe(
      'Nothing was written to QASandbox. 4 records were already there and were linked.',
    );
    expect(
      forgeOutcomeSentence(t, { ...COPIED, written: 0, toWrite: 2, linked: 1, failed: 2 }),
    ).toBe(
      'Nothing was written to QASandbox. 1 record was already there and was linked. 2 records failed.',
    );
    // Said on the Linked count of a run that wrote some.
    expect(forgeOutcomeSentence(t, { ...COPIED, linked: 4 })).toBe(
      'Copied 8 records into QASandbox.',
    );
  });

  it('says what a part that took up a run did for its records, when it wrote no new one', () => {
    const part = { ...COPIED, written: 0, toWrite: 0, takenUp: true };
    expect(forgeOutcomeSentence(t, { ...part, files: 1, completed: 1 })).toBe(
      'No new record was written to QASandbox. 1 file was copied there. ' +
        '1 record written before was given what it lacked.',
    );
    expect(forgeOutcomeSentence(t, { ...part, stopped: true, files: 2, completed: 3 })).toBe(
      'Stopped: no new record was written to QASandbox. 2 files were copied there. ' +
        '3 records written before were given what they lacked.',
    );
    // Its ids in its journal, it does not say what it did for them: never that it did nothing.
    expect(forgeOutcomeSentence(t, part)).toBe('No new record was written to QASandbox.');
    // Files into copies the target held, of a run that wrote no record.
    expect(forgeOutcomeSentence(t, { ...COPIED, written: 0, toWrite: 0, files: 2 })).toBe(
      'No new record was written to QASandbox. 2 files were copied there.',
    );
    expect(forgeOutcomeSentence(t, { ...COPIED, files: 2 })).toBe(
      'Copied 8 records into QASandbox.',
    );
  });

  it('says a run a cancel or an error stopped stopped, after how many', () => {
    expect(forgeOutcomeSentence(t, { ...COPIED, stopped: true, written: 120, toWrite: 400 })).toBe(
      'Stopped after copying 120 records into QASandbox, of the 400 it had read.',
    );
    expect(forgeOutcomeSentence(t, { ...COPIED, stopped: true, written: 1, toWrite: 1 })).toBe(
      'Stopped after copying 1 record into QASandbox.',
    );
    expect(forgeOutcomeSentence(t, { ...COPIED, stopped: true, written: 0 })).toBe(
      'Stopped: nothing was written to QASandbox.',
    );
  });

  it('says that what a call never answered wrote is not known, and not that nothing was written', () => {
    const lost = { ...COPIED, written: 0, failed: 2, unanswered: true };
    expect(forgeOutcomeSentence(t, { ...lost, stopped: true })).toBe(
      'Stopped: a call to QASandbox was never answered, and what it wrote there is not known. ' +
        'No other new record was written. 2 records failed.',
    );
    expect(forgeOutcomeSentence(t, { ...lost, takenUp: true })).toBe(
      'A call to QASandbox was never answered: what it wrote there is not known. ' +
        'No other new record was written. 2 records failed.',
    );
    // Of a run that wrote some, the count says it.
    expect(forgeOutcomeSentence(t, { ...lost, written: 6 })).toBe(
      'Copied 6 of 8 records into QASandbox. 2 records failed.',
    );
  });

  it('says a simulation wrote nothing, and what a real run would copy', () => {
    expect(forgeOutcomeSentence(t, { ...COPIED, simulation: true, written: 3 })).toBe(
      'Simulation: nothing was written. A real run would copy 3 records into QASandbox.',
    );
  });

  it('names the target org in words when the page does not know its name', () => {
    expect(forgeOutcomeSentence(t, { ...COPIED, org: '' })).toBe(
      'Copied 8 records into the target org.',
    );
  });

  it('writes the counts as the panel’s language does', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      expect(forgeOutcomeSentence(t, { ...COPIED, written: 1200, toWrite: 1200 })).toBe(
        `${formatNumber(1200, 'fr')} enregistrements copiés dans QASandbox.`,
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });
});

describe('failedRecordsOf', () => {
  it('counts the records failed as the errors panel totals them, the passes left apart', () => {
    expect(
      failedRecordsOf([
        report({ failedCount: 2 }),
        report({ objectApiName: 'Case', failedCount: 3, skipped: true }),
        report({ objectApiName: '__pass2__', failedCount: 4 }),
        report({ objectApiName: 'Account', stage: 'query', failedCount: 5 }),
      ]),
    ).toBe(10);
  });

  it('leaves out the records written and left drafts, for the target or for what the run excludes', () => {
    const reports = [
      report({ objectApiName: 'Order', failedCount: 401, leftDraft: true }),
      report({ objectApiName: 'Contract', failedCount: 3, leftDraftAsAsked: true }),
      report({ failedCount: 2 }),
    ];
    expect(failedRecordsOf(reports)).toBe(2);
    expect(draftsLeftOf(reports)).toBe(404);
    expect(perhapsDraftsOf(reports)).toBe(0);
  });

  it('counts apart the records written as drafts whose status the org never said', () => {
    const reports = [
      report({ objectApiName: 'Order', failedCount: 5, leftDraft: true, perhapsDraft: 3 }),
      report({ objectApiName: 'Contract', failedCount: 2, leftDraft: true, perhapsDraft: 2 }),
      report({ failedCount: 2 }),
    ];
    expect(draftsLeftOf(reports)).toBe(2);
    expect(perhapsDraftsOf(reports)).toBe(5);
    expect(failedRecordsOf(reports)).toBe(2);
    expect(forgeOutcomeSentence(t, { ...COPIED, drafts: 2, perhapsDrafts: 5 })).toBe(
      'Copied 8 records into QASandbox. 2 records stayed drafts. 5 records may still be drafts: ' +
        'the target org did not say.',
    );
    expect(forgeOutcomeSentence(t, { ...COPIED, perhapsDrafts: 1 })).toBe(
      'Copied 8 records into QASandbox. 1 record may still be a draft: the target org did not say.',
    );
  });
});

describe('forgeShortfallsOf', () => {
  it('counts each thing the run left out that its status does not', () => {
    const result = {
      failedReads: ['Opportunity'],
      truncatedObjects: ['Task', 'Event'],
      cappedObjects: { perObject: 200, objects: ['Case'] },
      fieldsNotWritten: [
        { objectApiName: 'Account', field: 'Rating__c', reason: 'absent', rows: 4 },
      ],
      writtenWithoutFields: [{ objectApiName: 'Contact', rows: 3, fields: [] }],
      encryptedFieldsLeftOut: [{ objectApiName: 'Contact', fields: ['SSN__c', 'Tax__c'] }],
      fileContentFieldsLeftOut: [{ objectApiName: 'Document', fields: ['Body'] }],
      files: { leftOut: [{}, {}] },
      picklistValuesChanged: [
        { objectApiName: 'Account', field: 'Industry', values: ['Retail'], rows: 2 },
        {
          objectApiName: 'Account',
          field: 'Industry',
          values: ['Retail'],
          rows: 7,
          keptInTarget: true,
        },
        {
          objectApiName: 'Account',
          field: 'Type',
          values: ['Partner'],
          rows: 5,
          replacedBy: 'Customer',
        },
      ],
      owners: { userLookups: { kept: 1, leftEmpty: 4 } },
      contactPoints: { neutralized: true, fields: [], values: 0, numbersExhausted: 2 },
      namesInTexts: {
        people: 9,
        companies: 9,
        past: { most: 9, people: true, companies: true },
        unread: [{ objectApiName: 'Lead', code: 'INVALID_FIELD' }],
      },
    } as unknown as ForgeExecutionResult;
    const shortfalls = forgeShortfallsOf(result);
    expect(shortfalls).toEqual({
      failedReads: 1,
      truncated: 2,
      capped: 1,
      fieldsNotWritten: 1,
      writtenWithout: 3,
      encrypted: 2,
      fileContent: 1,
      filesLeftOut: 2,
      picklistLeftOut: 2,
      userLookupsLeftEmpty: 4,
      numbersExhausted: 2,
      namesNotLookedFor: 3,
    });
    expect(shortfallCount(shortfalls)).toBe(24);
  });

  it('counts apart the lookups at a user a run gives up as it gives its records to the user it writes as', () => {
    const owners = (choice: string) =>
      ({
        owners: { choice, userLookups: { kept: 0, leftEmpty: 4 } },
      }) as unknown as ForgeExecutionResult;
    expect(shortfallCount(forgeShortfallsOf(owners('me')))).toBe(0);
    expect(userLookupsGivenUpOf(owners('me'))).toBe(4);
    expect(userLookupsGivenUpOf(owners('same'))).toBe(0);
    expect(userLookupsGivenUpOf(null)).toBe(0);
  });

  it('leaves out the picklist values replaced, which went in, and the rows written without a contact point', () => {
    // The rows written without an email or a phone the target refused in every
    // form are among those written without a field: counted there, once.
    const result = {
      picklistValuesChanged: [
        {
          objectApiName: 'Account',
          field: 'Type',
          values: ['Partner'],
          rows: 5,
          replacedBy: 'Customer',
        },
      ],
      contactPoints: {
        neutralized: true,
        fields: [],
        values: 0,
        refusedForms: [{ objectApiName: 'Contact', field: 'Email', otherForm: 1, withoutField: 3 }],
      },
    } as unknown as ForgeExecutionResult;
    expect(shortfallCount(forgeShortfallsOf(result))).toBe(0);
  });

  it('counts nothing of a result recorded before it said what it left out', () => {
    expect(shortfallCount(forgeShortfallsOf({} as ForgeExecutionResult))).toBe(0);
    expect(shortfallCount(forgeShortfallsOf(null))).toBe(0);
  });
});

describe('currencyRowsOf', () => {
  it('counts the records written in another currency than they were read in, every object together', () => {
    const result = {
      currenciesReplaced: [
        { objectApiName: 'Opportunity', from: 'GBP', to: 'EUR', rows: 3, fields: ['Amount'] },
        { objectApiName: 'Quote', from: 'GBP', to: 'EUR', rows: 1, fields: [], notConverted: true },
      ],
    } as unknown as ForgeExecutionResult;
    expect(currencyRowsOf(result)).toBe(4);
    expect(currencyRowsOf(null)).toBe(0);
  });
});

describe('personalFieldsReplaced', () => {
  const node = (over: Partial<ForgeGraphNode>): ForgeGraphNode =>
    ({
      objectApiName: 'Contact',
      included: true,
      anonymizeFields: ['Email', 'LastName'],
      ...over,
    }) as ForgeGraphNode;

  it('counts the fields of the rows the run wrote, not those the target does not have', () => {
    const result = {
      anonymizedAsWritten: [
        { objectApiName: 'Contact', fields: ['Email'], notInTarget: ['LastName'] },
        { objectApiName: 'Account', fields: ['Name', 'Phone'] },
      ],
    } as unknown as ForgeExecutionResult;

    expect(personalFieldsReplaced(result, [node({})], true)).toBe(3);
  });

  it('counts, for a run that did not keep them, the fields ticked on the objects it took', () => {
    const left = node({ objectApiName: 'Lead', included: false });

    expect(personalFieldsReplaced(null, [node({}), left], true)).toBe(2);
  });

  it('counts none for a run that anonymized nothing, whatever its graph names', () => {
    expect(personalFieldsReplaced(null, [node({})], false)).toBe(0);
  });
});
