import { describe, expect, it } from 'vitest';
import type { directRelationsFell } from '../../core/common/directRelations.js';
import {
  autopilotRunStatus,
  directRelationsOfRun,
  linkedWithoutOfRun,
  recordsOfRun,
} from './autopilotRunStatus.js';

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

  it("takes a run whose target refused a relation of a contact the source's fields for partial, and one that kept its own for a success", () => {
    const outcome = { written: 0, linked: 2, failed: 0, refusals: [] };
    const of = (directRelations: Parameters<typeof directRelationsFell>[0]) => ({
      ...run,
      objectOutcomes: { AccountContactRelation: { ...outcome, directRelations } },
    });
    const without = { records: 1, fields: ['IsActive'], refusal: 'a direct relation stays active' };

    expect(autopilotRunStatus(of({ records: 2, given: 2, without }))).toBe('partial');
    expect(autopilotRunStatus(of({ records: 2, given: 0, refusal: 'locked' }))).toBe('partial');
    const kept = of({ records: 2, given: 1, kept: { records: 1, fields: ['Roles'] } });
    expect(autopilotRunStatus(kept)).toBe('success');
    // What the page is told of them.
    expect(directRelationsOfRun(kept)).toEqual({
      directRelations: { records: 2, given: 1, kept: { records: 1, fields: ['Roles'] } },
    });
    expect(directRelationsOfRun(run as never)).toEqual({});
  });

  it('takes a run that linked a relation of an event without its invitation for partial, and tells the page of it', () => {
    const linkedWithout = [
      { field: 'IsInvitee', records: 1, why: 'refused' as const, refusal: 'not allowed' },
    ];
    const invited = {
      ...run,
      objectOutcomes: {
        Event: { written: 1, linked: 0, failed: 0, refusals: [] },
        EventRelation: { written: 0, linked: 1, failed: 0, refusals: [], linkedWithout },
      },
    };

    expect(autopilotRunStatus(invited)).toBe('partial');
    expect(linkedWithoutOfRun(invited)).toEqual({
      linkedWithout: [{ objectApiName: 'EventRelation', ...linkedWithout[0] }],
    });
    expect(linkedWithoutOfRun(run as never)).toEqual({});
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

describe('recordsOfRun', () => {
  const run = { totalSuccess: 26, totalFailure: 1, totalSkipped: 2, totalLinked: 3 };

  it('counts what a run that went to its end went through', () => {
    expect(recordsOfRun(run)).toBe(29);
  });

  it('counts the whole plan of a run stopped, or that died: what it linked to and what it never sent', () => {
    expect(recordsOfRun({ ...run, stopped: true, totalNotSent: 9 })).toBe(41);
    expect(recordsOfRun({ ...run, fatalError: 'LIMIT_EXCEEDED', totalNotSent: 9 })).toBe(41);
    // Stopped as its last write went in: nothing was kept from the target.
    expect(recordsOfRun({ ...run, stopped: true })).toBe(32);
  });

  it('counts the whole plan of a run that went to its end, an object of it cut short on its way', () => {
    expect(recordsOfRun({ ...run, totalNotSent: 6 })).toBe(38);
  });
});
