import { describe, expect, it } from 'vitest';
import { autopilotLookupsLeft, autopilotWayOnLines } from './autopilotStop.js';

const NONE = { written: 0, linked: 0, failed: 0, refusals: [] };

describe('what an Autopilot run stopped before its end says last', () => {
  it('names each lookup it left empty, then that nothing takes it up and what a second run does of its records', () => {
    const result = {
      totalSuccess: 8,
      objectOutcomes: {
        Order: {
          ...NONE,
          written: 5,
          lookupsLeftEmpty: 3,
          lookupsLeftByField: [
            { field: 'Main__c', records: 3 },
            { field: 'QuoteId', records: 1 },
          ],
        },
        Account: {
          ...NONE,
          written: 3,
          lookupsLeftEmpty: 2,
          lookupsLeftByField: [{ field: 'ParentId', records: 2 }],
        },
        OrderItem: { ...NONE, notSent: 4 },
      },
    };

    expect(autopilotLookupsLeft(result)).toEqual([
      'Order.Main__c on 3 record(s)',
      'Order.QuoteId on 1 record(s)',
      'Account.ParentId on 2 record(s)',
    ]);
    expect(autopilotWayOnLines(result)).toEqual([
      'still to set: Order.Main__c on 3 record(s), Order.QuoteId on 1 record(s), ' +
        'Account.ParentId on 2 record(s)',
      'a stopped run is not taken up: run again, it copies the 8 record(s) it created a second ' +
        'time, unless they are deleted first',
    ]);
  });

  it('says nothing more of a run stopped before it wrote', () => {
    expect(autopilotWayOnLines({ totalSuccess: 0 })).toEqual([]);
  });
});
