import { describe, expect, it } from 'vitest';
import { autopilotRunStatus } from './autopilotRunStatus.js';

describe('autopilotRunStatus', () => {
  const run = { totalSuccess: 3, totalFailure: 0, failedObjects: [] };
  const refusedLookup = {
    statusCode: 'PARENT_REFUSED',
    fields: ['ParentId'],
    count: 1,
    message: 'the Account record its ParentId names was refused in this run',
  };

  it('takes a run that died, or wrote nothing it was sent, for a failure, and one the target refused part of for partial', () => {
    expect(autopilotRunStatus(run)).toBe('success');
    expect(autopilotRunStatus({ ...run, totalFailure: 1 })).toBe('partial');
    expect(autopilotRunStatus({ ...run, totalSuccess: 0, totalFailure: 2 })).toBe('failure');
    expect(autopilotRunStatus({ ...run, fatalError: 'INVALID_SESSION_ID' })).toBe('failure');
    expect(autopilotRunStatus({ ...run, failedObjects: ['Lead'] })).toBe('partial');
  });

  it('takes a run whose records were all written, one of them left without a lookup, for partial', () => {
    expect(
      autopilotRunStatus({
        ...run,
        lookups: { Account: { filled: 2, refusals: [refusedLookup], leftEmpty: 1 } },
      }),
    ).toBe('partial');
  });

  it('takes a run that left a record a draft, its status refused, for partial, naming no failure', () => {
    const refusedStatus = {
      statusCode: 'FIELD_INTEGRITY_EXCEPTION',
      fields: ['Status'],
      count: 1,
      message: 'An order needs a product',
    };

    expect(
      autopilotRunStatus({
        ...run,
        statuses: { Order: { applied: 2, refusals: [refusedStatus] } },
      }),
    ).toBe('partial');
    expect(autopilotRunStatus({ ...run, statuses: { Order: { applied: 3, refusals: [] } } })).toBe(
      'success',
    );
  });

  it('takes a run that could not read the names of an object it copies for partial, and one past the most it keeps for a success', () => {
    const names = { people: 2, companies: 1 };

    expect(
      autopilotRunStatus({
        ...run,
        namesInTexts: { ...names, unread: [{ objectApiName: 'Contact', code: 'INVALID_FIELD' }] },
      }),
    ).toBe('partial');
    expect(autopilotRunStatus({ ...run, namesInTexts: names })).toBe('success');
    expect(
      autopilotRunStatus({
        ...run,
        namesInTexts: { ...names, past: { most: 500_000, people: true } },
      }),
    ).toBe('success');
  });

  it('counts the records it linked to: a refusal beside them is partial, and a failure without', () => {
    const refused = { ...run, totalSuccess: 0, totalFailure: 1 };

    expect(autopilotRunStatus({ ...refused, totalLinked: 2 })).toBe('partial');
    expect(autopilotRunStatus({ ...refused, totalLinked: 0 })).toBe('failure');
  });

  it('takes a run whose second pass filled every lookup for a success', () => {
    expect(autopilotRunStatus({ ...run, lookups: { Account: { filled: 3, refusals: [] } } })).toBe(
      'success',
    );
  });

  it('never calls a stopped run a success, nothing refused or not', () => {
    expect(autopilotRunStatus({ ...run, stopped: true })).toBe('partial');
    expect(autopilotRunStatus({ ...run, totalSuccess: 0, stopped: true })).toBe('partial');
  });
});
