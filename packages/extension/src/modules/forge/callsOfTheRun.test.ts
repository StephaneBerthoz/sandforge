import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { toSaveOutcome } from '../../core/common/existingRecordMatch.js';
import { limitSplitting } from '../../core/common/governorLimit.js';
import {
  graphEdge,
  graphNode,
  graphOf,
  idField,
  keptTargetOrg,
  lookupField,
  textField,
  type TargetRules,
} from '../../test/keptTargetOrg.js';
import { requestsOfTheRun, smallerCallsReports } from './callsOfTheRun.js';
import { ForgeExecutor, type ForgeExecutorDeps } from './ForgeExecutor.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const ACCOUNT = '001000000000001AAA';
const RULE = 'No region here';
const REFUSAL = {
  statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
  message: RULE,
  fields: ['Region__c'],
};
const contact = (at: number): string => `003${String(at).padStart(12, '0')}AAA`;

/** A clone of an account and its three contacts, each reporting to the last, into a target of these rules. */
async function clone(rules: TargetRules) {
  const org = keptTargetOrg(
    {
      Account: [idField, textField('Name')],
      Contact: [
        idField,
        textField('LastName'),
        textField('Region__c'),
        lookupField('AccountId', 'Account'),
        lookupField('ReportsToId', 'Contact'),
      ],
    },
    {
      Account: [{ Id: ACCOUNT, Name: 'Acme' }],
      Contact: [1, 2, 3].map((at) => ({
        Id: contact(at),
        LastName: `Contact ${String(at)}`,
        Region__c: 'North',
        AccountId: ACCOUNT,
        ReportsToId: contact(3),
      })),
    },
    rules,
  );
  const deps: ForgeExecutorDeps = {
    ...org.deps,
    // A rule names its fields apart from its message, which the fake org does not.
    insertRecords: async (...args) =>
      (await org.deps.insertRecords(...args)).map((answer) =>
        answer.errors[0] === RULE
          ? toSaveOutcome({ success: false, errors: [REFUSAL] }, args[1])
          : answer,
      ),
  };
  const running = new ForgeExecutor(deps).execute(
    graphOf([graphNode('Account', 0), graphNode('Contact', 1)], [graphEdge('Account', 'Contact')]),
    'src',
    'tgt',
    () => undefined,
    { rootRecordId: ACCOUNT, rootObjectApiName: 'Account' },
  );
  await vi.runAllTimersAsync();
  return { summary: await running, sent: org.sent };
}

describe('the calls a clone says it sent again', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout'] }));
  afterEach(() => void vi.useRealTimers());

  it('are none of a run the target refuses nothing of', async () => {
    const { summary, sent } = await clone({});
    expect(sent).toHaveLength(3);
    expect(summary.callsSentAgain).toBeUndefined();
  });

  it('are those without the field a rule refused, whichever rows they carry', async () => {
    const { summary, sent } = await clone({
      insert: (_object, row) => (row['Region__c'] === undefined ? undefined : RULE),
    });
    expect(summary).toMatchObject({ successCount: 4, failedCount: 0 });
    // Priced at three: two inserts and an update.
    expect(sent).toHaveLength(4);
    expect(summary.callsSentAgain).toEqual([{ why: 'fields', calls: 1 }]);
  });

  it('are those for a record the target could not lock, inserted as updated', async () => {
    const locked = new Set<string>();
    const once = (what: string): string | undefined => {
      if (locked.has(what)) return undefined;
      locked.add(what);
      return 'UNABLE_TO_LOCK_ROW: unable to obtain exclusive access to this record';
    };
    const { summary, sent } = await clone({
      insert: (_object, row) => (row['LastName'] === 'Contact 1' ? once('insert') : undefined),
      update: (_object, _row, held) =>
        held['LastName'] === 'Contact 2' ? once('update') : undefined,
    });
    expect(summary).toMatchObject({ successCount: 4, failedCount: 0, errors: [] });
    expect(sent).toHaveLength(5);
    expect(summary.callsSentAgain).toEqual([{ why: 'lock', calls: 2 }]);
  });
});

describe('the requests of a run', () => {
  it('are what its deps counted since it began, and nothing where they count none', () => {
    const splitting = limitSplitting(0);
    expect(requestsOfTheRun({ requestsBefore: 4, splitting }, 10)).toEqual({ apiCalls: 6 });
    expect(requestsOfTheRun({ splitting }, undefined)).toEqual({});
    splitting.again.count('fields', 2);
    expect(requestsOfTheRun({ splitting }, undefined)).toEqual({
      callsSentAgain: [{ why: 'fields', calls: 2 }],
    });
    expect(smallerCallsReports(splitting)).toEqual([]);
  });
});
