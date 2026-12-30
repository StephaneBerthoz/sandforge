import { describe, expect, it } from 'vitest';
import { bulkJobCost } from '../../core/engine/bulkJobCost.js';
import { loadRequestsEstimate } from './loadRequests.js';

/**
 * What a load reads of its target besides its records, from its gate on:
 * the three reads of its limits, the one of who it writes as.
 */
const RUN_READS = 3 + 1;

describe('the API requests of a Frozen load', () => {
  it('prices each object it inserts as the writer sends it: 200 records a REST call, and a describe and a count of its verification each', () => {
    // 450 contacts: three calls of 200, a describe, three counts of 200 ids.
    // 3 accounts: one call, a describe, one count.
    expect(
      loadRequestsEstimate({
        inserts: [
          { objectApiName: 'Contact', rows: 450 },
          { objectApiName: 'Account', rows: 3 },
        ],
        threshold: 10_000,
      }),
    ).toBe(3 + 1 + 3 + (1 + 1 + 1) + RUN_READS);
  });

  it('counts the read and the update of the relations the target makes with their contact', () => {
    // 450 of them: three calls to insert, a describe and three counts, then
    // three reads of what the target holds and three updates of it, held to
    // the target's clock.
    expect(
      loadRequestsEstimate({
        inserts: [{ objectApiName: 'AccountContactRelation', rows: 450 }],
        threshold: 10_000,
      }),
    ).toBe(3 + 1 + 3 + (3 + 3 + 1) + RUN_READS);
  });

  it('counts the status of the orders it writes as drafts, and the role made with an opportunity, each update after its read', () => {
    const load = (...inserts: Array<{ objectApiName: string; rows: number }>): number =>
      loadRequestsEstimate({ inserts, threshold: 10_000 });

    // 450 orders: the statuses of the target, then three reads and three updates, and the clock.
    expect(load({ objectApiName: 'Order', rows: 450 })).toBe(
      3 + 1 + 3 + (1 + 3 + 3 + 1) + RUN_READS,
    );
    // The roles of 250 opportunities, 300 of them: two reads to find the platform's, two of what
    // they hold by then, two updates, and the clock.
    expect(
      load(
        { objectApiName: 'Opportunity', rows: 250 },
        { objectApiName: 'OpportunityContactRole', rows: 300 },
      ),
    ).toBe((2 + 1 + 2) * 2 + (2 + 2 + 2 + 1) + RUN_READS);
  });

  it('counts, of the relations of emails, the reads that settle them with the target', () => {
    const input = {
      inserts: [{ objectApiName: 'EmailMessageRelation', rows: 450 }],
      threshold: 10_000,
    };
    // Those of the emails, and the addresses of the emails, three reads each.
    const settled = 3 + 1 + 3 + (3 + 3) + RUN_READS;
    expect(loadRequestsEstimate(input)).toBe(settled);
    // And that of whom 201 of them name without an address, by each of the
    // three objects they can be of.
    expect(loadRequestsEstimate({ ...input, relationsWithoutAddress: 201 })).toBe(settled + 2 + 2);
  });

  it('counts the reads and the updates of the tasks the target writes for the emails', () => {
    // 450 tasks of as many emails, and 900 relations: the task each email
    // names and what it holds, three reads each, the emails tied to the people
    // of the tasks and the tasks of these people, three each, the task each of
    // those emails names and which email names the others, five each, and
    // three updates, each after a read of what it updates, and the clock.
    const inserts = [
      { objectApiName: 'Task', rows: 450 },
      { objectApiName: 'EmailMessageRelation', rows: 900 },
    ];
    const emails = { objectApiName: 'EmailMessage', rows: 450 };
    const without = loadRequestsEstimate({ inserts, threshold: 10_000 });

    expect(
      loadRequestsEstimate({ inserts: [...inserts, emails], threshold: 10_000 }) - without,
    ).toBe(3 + 1 + 3 + (3 + 3) + (3 + 3) + (5 + 5) + (3 + 3 + 1));
  });

  it('counts, of emails it looks for by a key, what puts their tasks right once it ties them', () => {
    const inserts = [
      { objectApiName: 'EmailMessage', rows: 250 },
      { objectApiName: 'EmailMessageRelation', rows: 450 },
    ];
    const without = loadRequestsEstimate({ inserts, threshold: 10_000 });

    // Ten calls per 200 emails, seven per 200 of those they are tied to, who the load is and
    // the target's clock.
    expect(loadRequestsEstimate({ inserts, threshold: 10_000, emailsKeyed: true }) - without).toBe(
      10 * 2 + 7 * 3 + 2,
    );
  });

  it('prices an object past the Bulk API threshold as one job, and its rows again where a duplicate rule may refuse them', () => {
    const job = bulkJobCost(600);
    const watched = loadRequestsEstimate({
      inserts: [{ objectApiName: 'Contact', rows: 600 }],
      threshold: 200,
      duplicateRules: new Map([['contact', true]]),
    });
    const unwatched = loadRequestsEstimate({
      inserts: [{ objectApiName: 'Contact', rows: 600 }],
      threshold: 200,
      duplicateRules: new Map([['contact', false]]),
    });

    expect(unwatched).toBe(job + 1 + 3 + RUN_READS);
    // The writer sends what the rule refused in the job again by REST, 200 a call.
    expect(watched).toBe(unwatched + 3);
  });

  it("counts a reload's purge of the loads before it, deletes and the records it sets inactive alike, and nothing it would not take", () => {
    const load = { inserts: [{ objectApiName: 'Account', rows: 10 }], threshold: 10_000 };

    expect(
      loadRequestsEstimate({
        ...load,
        purged: [
          { objectApiName: 'Account', rows: 250, deletes: true },
          { objectApiName: 'BusinessHours', rows: 1, deletes: false },
          { objectApiName: 'Contact', rows: 0, deletes: true },
        ],
      }) - loadRequestsEstimate(load),
      // Two deletes and the update; before each delete, who changed its records; the clock, the user.
    ).toBe(2 + 1 + 2 + 2);
  });

  it("counts the read before a purge's job, by the date of the changes, not by each id", () => {
    const load = {
      inserts: [{ objectApiName: 'Account', rows: 10 }],
      threshold: 10_000,
      duplicateRules: new Map([['Contact', false]]),
    };
    const job = (rows: number, deletes: boolean): number =>
      loadRequestsEstimate({ ...load, purged: [{ objectApiName: 'Contact', rows, deletes }] });

    expect(job(50_000, true) - job(50_000, false)).toBe(1 + 2);
  });

  it('counts the read of the target automation sent just before its gate', () => {
    const load = { inserts: [{ objectApiName: 'Account', rows: 1 }], threshold: 10_000 };

    expect(loadRequestsEstimate({ ...load, automationRead: 5 })).toBe(
      loadRequestsEstimate(load) + 5,
    );
  });

  it('reads nothing of an object the dataset holds no record of', () => {
    expect(
      loadRequestsEstimate({ inserts: [{ objectApiName: 'Case', rows: 0 }], threshold: 10_000 }),
    ).toBe(RUN_READS);
  });
});
